#!/usr/bin/env python3
"""PokeIdle Market Value - shared local database for every browser profile.

One SQLite file, served on 127.0.0.1 only. Python 3.8+, standard library only.

    python3 pid_server.py [--port 47321] [--db ~/.local/share/pokeidle-market/market.db]

Endpoints (JSON):
  GET  /health                   -> {ok, seq, counts, lease}
  POST /lease   {client, nick, want}  -> {granted, holder, nick, until}
  POST /ingest  {client, listings, events, medias, items, auctions} -> {ok, seq}
  GET  /changes?since=SEQ&limit=N -> {seq, more, listings, events, medias, items, auctions}
  GET  /export                   -> everything (backup)

Every row carries a global, increasing `seq`; clients pull what changed since the last seq they saw.
Exactly one client at a time holds the scanner lease (60 s, renewed by the holder).
"""
import argparse
import json
import os
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

LEASE_SECONDS = 60
TABLES = {
    # table: (key columns, extra indexed columns)
    "listings": ("id INTEGER PRIMARY KEY", "status TEXT, last_seen INTEGER, closed_at INTEGER"),
    "events": ("uk TEXT PRIMARY KEY", "ts INTEGER, type TEXT"),
    "medias": ("k TEXT PRIMARY KEY", "item_id INTEGER, ts INTEGER"),
    "items": ("item_id INTEGER PRIMARY KEY", ""),
    "auctions": ("id INTEGER PRIMARY KEY", ""),
}
CLOSED = ("gone", "expired", "cancelled")


class Store:
    def __init__(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.lock = threading.Lock()
        for t, (key, extra) in TABLES.items():
            cols = f"{key}, seq INTEGER NOT NULL, {extra + ', ' if extra else ''}data TEXT NOT NULL"
            self.db.execute(f"CREATE TABLE IF NOT EXISTS {t} ({cols})")
            self.db.execute(f"CREATE INDEX IF NOT EXISTS {t}_seq ON {t}(seq)")
        self.db.execute("CREATE INDEX IF NOT EXISTS events_ts ON events(ts)")
        self.db.execute("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)")
        row = self.db.execute("SELECT v FROM meta WHERE k='seq'").fetchone()
        self.seq = int(row[0]) if row else 0
        self.lease = {"client": None, "nick": None, "until": 0}
        self.nicks = {}  # client id -> game nick of every profile that talks to the server (your own accounts)

    def next_seq(self):
        self.seq += 1
        return self.seq

    # ---------------------------------------------------------------- writes
    def ingest(self, body):
        with self.lock:
            cur = self.db.cursor()
            cur.execute("BEGIN")
            try:
                for r in body.get("listings") or []:
                    self._listing(cur, r)
                for e in body.get("events") or []:
                    self._event(cur, e)
                for m in body.get("medias") or []:
                    k = f"{m.get('itemId')}|{m.get('ts')}"
                    if not cur.execute("SELECT 1 FROM medias WHERE k=?", (k,)).fetchone():
                        cur.execute("INSERT INTO medias (k, seq, item_id, ts, data) VALUES (?,?,?,?,?)",
                                    (k, self.next_seq(), m.get("itemId"), m.get("ts"), json.dumps(m)))
                for i in body.get("items") or []:
                    cur.execute("INSERT OR REPLACE INTO items (item_id, seq, data) VALUES (?,?,?)",
                                (i.get("itemId"), self.next_seq(), json.dumps(i)))
                for a in body.get("auctions") or []:
                    cur.execute("INSERT OR REPLACE INTO auctions (id, seq, data) VALUES (?,?,?)",
                                (a.get("id"), self.next_seq(), json.dumps(a)))
                cur.execute("INSERT OR REPLACE INTO meta (k, v) VALUES ('seq', ?)", (str(self.seq),))
                cur.execute("COMMIT")
            except Exception:
                cur.execute("ROLLBACK")
                raise
            return self.seq

    def _listing(self, cur, r):
        lid = r.get("id")
        if lid is None:
            return
        old = cur.execute("SELECT status, last_seen, closed_at, data FROM listings WHERE id=?", (lid,)).fetchone()
        st, ls, ca = r.get("status") or "open", r.get("lastSeen") or 0, r.get("closedAt")
        if old:
            ost, ols, oca, _ = old
            if st == "open" and ost != "open":
                # a closed listing only reopens with a sighting newer than its close
                if ls <= (oca or 0):
                    return
            elif st == "open" and ls < (ols or 0):
                return  # stale update
            elif st != "open" and ost != "open" and old[3] == json.dumps(r):
                return
        cur.execute("INSERT OR REPLACE INTO listings (id, seq, status, last_seen, closed_at, data) VALUES (?,?,?,?,?,?)",
                    (lid, self.next_seq(), st, ls, ca, json.dumps(r)))

    def _event(self, cur, e):
        uk = e.get("uk")
        if not uk:
            return
        old = cur.execute("SELECT data FROM events WHERE uk=?", (uk,)).fetchone()
        if old:
            if not e.get("upd"):
                return  # the same event seen by another profile
            merged = {**json.loads(old[0]), **e}
            e = merged
        cur.execute("INSERT OR REPLACE INTO events (uk, seq, ts, type, data) VALUES (?,?,?,?,?)",
                    (uk, self.next_seq(), e.get("ts"), e.get("type"), json.dumps(e)))

    # ---------------------------------------------------------------- reads
    def changes(self, since, limit):
        out, truncated = {}, []
        with self.lock:
            for t in TABLES:
                rows = self.db.execute(f"SELECT seq, data FROM {t} WHERE seq>? ORDER BY seq LIMIT ?", (since, limit)).fetchall()
                out[t] = rows
                if len(rows) == limit:
                    truncated.append(rows[-1][0])
            seq = min(truncated) if truncated else self.seq
        res = {t: [json.loads(d) for s, d in rows if s <= seq] for t, rows in out.items()}
        res.update(seq=seq, more=bool(truncated))
        return res

    def counts(self):
        with self.lock:
            return {t: self.db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in TABLES}

    # ---------------------------------------------------------------- lease
    def take_lease(self, client, nick, want):
        now = time.time()
        with self.lock:
            if client and nick and nick != client:
                self.nicks[client] = nick
            L = self.lease
            free = L["client"] is None or L["until"] < now
            if want and (free or L["client"] == client):
                L.update(client=client, nick=nick, until=now + LEASE_SECONDS)
            elif not want and L["client"] == client:
                L.update(client=None, nick=None, until=0)
            return {"granted": L["client"] == client and L["until"] >= now,
                    "holder": L["client"], "nick": L["nick"], "until": int(L["until"] * 1000),
                    "nicks": sorted(set(self.nicks.values()))}


def make_handler(store):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def _send(self, code, obj):
            data = json.dumps(obj, separators=(",", ":")).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(data)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _body(self):
            n = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(n) or b"{}")

        def do_GET(self):
            u = urlparse(self.path)
            q = parse_qs(u.query)
            try:
                if u.path == "/health":
                    return self._send(200, {"ok": True, "seq": store.seq, "counts": store.counts(), "lease": store.take_lease(None, None, False)})
                if u.path == "/changes":
                    since = int(q.get("since", ["0"])[0])
                    limit = max(100, min(20000, int(q.get("limit", ["5000"])[0])))
                    return self._send(200, store.changes(since, limit))
                if u.path == "/export":
                    return self._send(200, store.changes(0, 10 ** 9))
                self._send(404, {"error": "not found"})
            except Exception as e:  # noqa: BLE001
                self._send(500, {"error": str(e)})

        def do_POST(self):
            u = urlparse(self.path)
            try:
                b = self._body()
                if u.path == "/ingest":
                    return self._send(200, {"ok": True, "seq": store.ingest(b)})
                if u.path == "/lease":
                    return self._send(200, store.take_lease(b.get("client"), b.get("nick"), bool(b.get("want"))))
                self._send(404, {"error": "not found"})
            except Exception as e:  # noqa: BLE001
                self._send(500, {"error": str(e)})

    return H


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=47321)
    ap.add_argument("--db", default=os.path.expanduser("~/.local/share/pokeidle-market/market.db"))
    a = ap.parse_args()
    store = Store(a.db)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), make_handler(store))
    print(f"pokeidle-market: {a.db} on http://127.0.0.1:{a.port}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
