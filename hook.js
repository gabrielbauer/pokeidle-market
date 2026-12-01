// Reuses the game's own WebSocket: observes every frame, sends our market requests on it and hides
// our replies from the game. Keeps the live market in memory, persists history to IndexedDB and
// infers sales from listings that disappear.
(function () {
  'use strict';
  const PID = globalThis[Symbol.for('pid')];
  const U = PID.util;
  const NativeWS = globalThis.WebSocket;
  const DAY = 86400000;

  let lastScan = {};
  try { lastScan = JSON.parse(localStorage.getItem('pid.lastScan') || '{}'); } catch { /* ignore */ }
  const S = (PID.state = {
    loaded: false,
    backlog: [],               // market frames received before IndexedDB finished loading
    sock: null,                // { ws, rawSend }
    helloAt: 0,
    inflight: null,            // our single pending request
    late: [],                  // timed-out requests whose reply may still arrive
    gamePending: null,         // a market request the game itself is waiting on
    lastOut: null,
    open: new Map(),           // listing id -> record (open listings only)
    closedById: new Map(),     // recently closed listing id -> event (to undo if it reappears)
    goneByPid: new Map(),      // pokemonId -> recent 'gone' event (to detect relists)
    events: [],                // recent events (valuation window), newest last
    items: new Map(),          // itemId -> {itemId, nome, icone, categoria}
    resumo: {},                // latest market.itens resumo
    medias: new Map(),         // itemId -> latest medias snapshot
    auctions: new Map(),
    mine: new Map(),           // pokemonId -> features, from bag/team frames
    scan: { running: false, progress: '', lastStart: 0, lastEnd: 0, lastError: null, lastResult: null, ...lastScan, seq: 0 },
    abort: false,
    log: [],                   // protocol log (ring)
    catalog: new Map(),        // frame type -> {count, lastAt, samples}
    dirty: new Set(),
    newEvents: [],
    dirtyEvents: new Set(),
    evByUk: new Map(),         // event key -> event (dedupe with the shared server)
    outQ: { medias: [], items: [], auctions: [] }, // waiting to be pushed to the server
    stats: { dbOk: null, storedListings: 0, storedEvents: 0 },
  });

  // ------------------------------------------------------------------ records
  function features(row) {
    const f = row.ficha || {};
    if (row.tipo === 'item' || (row.itemId != null && row.pokemonId == null)) {
      return { itemId: U.num(row.itemId), nome: f.nome ?? null, cat: f.categoria ?? null, rar: f.casaRaridade ?? null };
    }
    const sp = U.num(f.speciesId);
    return {
      sp, nome: f.nome ?? null, nota: U.num(f.nota), lv: U.num(f.level), pot: U.num(f.potencia), q: U.num(f.quality),
      shiny: f.shiny === true, mega: (sp ?? 0) >= 3000 || (U.num(f.looktype) ?? 0) >= 80000,
      ivt: U.num(f.ivTotal), refino: U.num(f.refinoTotal) ?? 0, pid: U.num(row.pokemonId ?? f.id), lt: U.num(f.looktype),
      desm: !!f.desmoralizado,
    };
  }
  const groupKey = (kind, moeda, f) => (kind === 'item' ? `i|${moeda}|${f.itemId}|${f.rar ?? ''}` : `p|${moeda}|${f.sp}|${f.shiny ? 1 : 0}`);
  PID.groupKey = groupKey;
  const compact = (r) => (r.kind === 'item'
    ? { itemId: r.f.itemId, nome: r.f.nome, rar: r.f.rar }
    : { sp: r.f.sp, nome: r.f.nome, nota: r.f.nota, lv: r.f.lv, pot: r.f.pot, q: r.f.q, shiny: r.f.shiny, mega: r.f.mega, ivt: r.f.ivt, pid: r.f.pid });

  function addEvent(type, r, extra = {}) {
    const ev = { ts: Date.now(), type, id: r.id, kind: r.kind, moeda: r.moeda, gk: r.gk, price: r.price, qty: r.qtd, f: compact(r), sellerId: r.sellerId, seller: r.seller, listedMs: Date.now() - (r.criadoEm || r.firstSeen), ...extra };
    ev.uk = PID.eventKey(ev);
    const dup = S.evByUk.get(ev.uk);
    if (dup) return dup; // already known (e.g. pulled from another profile)
    S.evByUk.set(ev.uk, ev);
    S.events.push(ev);
    S.newEvents.push(ev);
    return ev;
  }
  const touchEvent = (ev) => { ev.upd = true; S.dirtyEvents.add(ev); };
  // local cache + queue for the shared server
  const persist = (store, arr) => { if (!arr.length) return; PID.db.putMany(store, arr).catch(() => {}); S.outQ[store].push(...arr); };

  function ingestRows(rows, scanId, fallbackMoeda) {
    const now = Date.now();
    for (const row of rows || []) {
      if (row?.id == null) continue;
      const moeda = row.moeda || fallbackMoeda;
      if (moeda !== 'gold' && moeda !== 'orb') continue;
      const kind = row.tipo === 'item' || (row.itemId != null && row.pokemonId == null) ? 'item' : 'pokemon';
      const f = features(row);
      if (kind === 'item' && f.itemId != null && row.ficha?.nome) {
        const prevInfo = S.items.get(f.itemId);
        if (!prevInfo || prevInfo.nome !== row.ficha.nome) {
          const info = { itemId: f.itemId, nome: row.ficha.nome, icone: row.ficha.icone ?? null, categoria: row.ficha.categoria ?? null };
          S.items.set(f.itemId, info);
          persist('items', [info]);
        }
      }
      const price = U.num(row.preco), qtd = U.num(row.qtd) ?? 1;
      const compravelEm = U.num(row.compravelEm), expiraEm = U.num(row.expiraEm);
      let r = S.open.get(row.id);
      if (r) {
        if (moeda !== r.moeda || kind !== r.kind) {
          // Seller switched currency on edit (same listing id): move it to the right group.
          addEvent('edit', r, { old: r.price, oldMoeda: r.moeda, price, newMoeda: moeda, currencySwitch: true });
          Object.assign(r, { moeda, kind, gk: groupKey(kind, moeda, f) });
          S.dirty.add(r);
        } else if (price !== r.price) addEvent('edit', r, { old: r.price, price });
        else if (compravelEm && r.compravelEm && compravelEm !== r.compravelEm) addEvent('edit', r, { old: r.price, price, lockReset: true });
        if (kind === 'item' && qtd < r.qtd) addEvent('partial', r, { qty: r.qtd - qtd, price: r.price, left: qtd });
        if (price !== r.price || qtd !== r.qtd || compravelEm !== r.compravelEm || r.misses) S.dirty.add(r);
        Object.assign(r, { price, qtd, compravelEm, expiraEm, row, f, lastSeen: now, misses: 0 });
        if (now - (r._saved || 0) > 3 * 3600000) S.dirty.add(r); // refresh lastSeen in the cache now and then, not every scan
      } else {
        // Reappeared after being closed (page drift): undo the close.
        const closed = S.closedById.get(row.id);
        if (closed) { closed.type = 'reappeared'; touchEvent(closed); S.closedById.delete(row.id); }
        r = {
          id: row.id, kind, moeda, gk: groupKey(kind, moeda, f), f, price, qtd,
          seller: row.vendedor ?? null, sellerId: U.num(row.vendedorId),
          criadoEm: U.num(row.criadoEm), compravelEm, expiraEm,
          firstSeen: now, lastSeen: now, misses: 0, status: 'open', row,
        };
        S.open.set(r.id, r);
        S.dirty.add(r);
        // Same Pokémon listed again: by the same seller it was a cancel + relist, otherwise it was sold.
        if (kind === 'pokemon' && f.pid != null) {
          const g = S.goneByPid.get(f.pid);
          if (g && g.id !== r.id) {
            if (g.sellerId === r.sellerId) g.type = 'relist'; else g.resold = true;
            touchEvent(g);
            S.goneByPid.delete(f.pid);
          }
        }
      }
      if (scanId != null) r.seen = scanId;
    }
    PID.bump();
  }

  function close(r, now) {
    let type = 'gone';
    if (r.expiraEm && now >= r.expiraEm - 90000) type = 'expired';
    else if (r.compravelEm && r.lastSeen < r.compravelEm) type = 'cancelled'; // vanished during its buy lock
    r.status = type; r.closedAt = now;
    S.open.delete(r.id);
    S.dirty.add(r);
    // a whole multi-unit item stack vanishing at once is almost always the seller pulling it, not a sale
    const ev = addEvent(type, r, { lastSeen: r.lastSeen, ...(r.kind === 'item' && (r.qtd || 1) > 1 ? { stack: true } : {}) });
    S.closedById.set(r.id, ev);
    if (type === 'gone' && r.kind === 'pokemon' && r.f.pid != null) {
      // The same Pokémon may already be listed again (relisted before this one hit its 2nd miss).
      let again = null;
      for (const o of S.open.values()) if (o.kind === 'pokemon' && o.f.pid === r.f.pid) { again = o; break; }
      if (again) { if (again.sellerId === r.sellerId) ev.type = 'relist'; else ev.resold = true; }
      else S.goneByPid.set(r.f.pid, ev);
    }
  }

  function sweep(pred, scanId, need) {
    const now = Date.now();
    for (const r of [...S.open.values()]) {
      if (!pred(r) || r.seen === scanId) continue;
      r.misses++;
      S.dirty.add(r);
      if (r.misses >= need) close(r, now);
    }
    PID.bump();
  }

  function ingestItens(msg) {
    S.resumo = msg.resumo || {};
    const now = Date.now(), snaps = [];
    for (const [id, m] of Object.entries(msg.medias || {})) {
      const itemId = Number(id), prev = S.medias.get(itemId);
      const snap = { itemId, ts: now, gold: m.gold ?? null, orb: m.orb ?? null, resumo: S.resumo[id] ?? null };
      const same = prev && JSON.stringify([prev.gold, prev.orb]) === JSON.stringify([snap.gold, snap.orb]);
      if (!same) snaps.push(snap);
      S.medias.set(itemId, same ? { ...prev, resumo: snap.resumo, checkedAt: now } : snap);
    }
    persist('medias', snaps);
    PID.bump();
  }

  function ingestLeilao(msg) {
    const now = Date.now(), put = [];
    for (const a of msg.linhas || []) {
      if (a?.id == null) continue;
      const prev = S.auctions.get(a.id);
      const rec = { id: a.id, firstSeen: prev?.firstSeen ?? now, lastSeen: now, lanceAtual: a.lanceAtual, minimo: a.minimo, lances: a.lances, fechaEm: a.fechaEm, estado: a.estado, souLider: a.souLider, f: features({ ...a, tipo: 'pokemon' }), row: a };
      S.auctions.set(a.id, rec);
      put.push(rec);
    }
    persist('auctions', put);
    PID.bump();
  }

  // ------------------------------------------------------------------ global price table (real sales)
  // market.historicoGlobal: every completed sale of the market, with buyer, seller, price and the
  // Pokémon's level / shiny / nota / IV / potência / quality. Stored as confirmed 'sale' events.
  const hash = (str) => { let h = 2166136261; for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619); return (h >>> 0).toString(36); };
  const itemIdByName = (nome) => {
    if (!nome) return null;
    const n = String(nome).toLowerCase();
    for (const i of S.items.values()) if (String(i.nome).toLowerCase() === n) return i.itemId;
    for (const r of S.open.values()) if (r.kind === 'item' && String(r.f.nome).toLowerCase() === n) return r.f.itemId;
    return null;
  };
  PID.itemIdByName = itemIdByName;
  function saleFromRow(l) {
    if (!l || l.leilao === true || l.contaBanida === true || l.ficha?.leilao === true) return null; // banned-account auctions
    const tipo = l.tipo;
    if (tipo !== 'pokemon' && tipo !== 'item') return null; // deposits, withdrawals, diamonds
    const moeda = l.moeda;
    if (moeda !== 'gold' && moeda !== 'orb') return null;
    // item rows have no itemId / qtd: only "846× Water Stone" in descricao (and ficha: null)
    const dm = /^\s*(\d+)\s*[×x]\s*(.+)$/.exec(String(l.descricao ?? ''));
    const qty = U.num(l.qtd) || (dm ? Number(dm[1]) : 1), total = U.num(l.bruto ?? l.preco ?? l.valor);
    if (!(total > 0)) return null;
    const ts = U.num(l.em) ?? Date.parse(l.em);
    const fi = l.ficha || {};
    const kind = tipo === 'item' ? 'item' : 'pokemon';
    const f = kind === 'item'
      ? (() => { const nome = fi.nome ?? (dm ? dm[2].trim() : l.descricao) ?? null; return { itemId: U.num(l.itemId ?? fi.itemId) ?? itemIdByName(nome), nome, rar: fi.casaRaridade ?? null }; })()
      : { sp: U.num(fi.speciesId ?? fi.especieId), nome: fi.nome ?? l.descricao ?? null, nota: U.num(fi.nota), lv: U.num(fi.level ?? fi.nivel), pot: U.num(fi.potencia), q: U.num(fi.quality ?? fi.qualidade), shiny: fi.shiny === true, mega: (U.num(fi.speciesId) ?? 0) >= 3000, ivt: U.num(fi.ivTotal), pid: U.num(l.pokemonId ?? fi.id) };
    if (kind === 'pokemon' && f.sp == null) return null;
    if (kind === 'item' && f.itemId == null && !f.nome) return null; // unknown names are kept and matched later
    const key = l.id != null ? String(l.id) : hash([ts, l.vendedor, l.comprador, total, l.pokemonId, l.itemId, qty].join('|'));
    return { uk: 'sale|' + key, ts, type: 'sale', id: l.id ?? null, kind, moeda, gk: groupKey(kind, moeda, f), price: total / qty, qty, f, seller: l.vendedor ?? null, buyer: l.comprador ?? null };
  }
  // returns how many rows were new
  function ingestHistory(msg) {
    if (!S.loaded) { S.backlog.push([msg, null, null]); return 0; }
    let fresh = 0;
    for (const l of msg.linhas || []) {
      const ev = saleFromRow(l);
      if (!ev || S.evByUk.has(ev.uk)) continue;
      fresh++;
      S.evByUk.set(ev.uk, ev);
      S.events.push(ev);
      S.newEvents.push(ev);
      if (ev.kind === 'pokemon' && ev.f.pid != null) { // a confirmed sale: the inferred 'gone' for it is a sale too
        const g = S.goneByPid.get(ev.f.pid);
        if (g) { g.confirmed = true; touchEvent(g); }
      }
    }
    if (fresh) { S.events.sort((a, b) => a.ts - b.ts); S.stats.lastHistory = Date.now(); PID.bump(); }
    return fresh;
  }

  function ingestMarket(msg, scanId, fallbackMoeda) {
    if (!S.loaded) { S.backlog.push([msg, scanId, fallbackMoeda]); return; }
    if (msg.aba === 'vitrine' || msg.aba === 'item') ingestRows(msg.linhas, scanId, msg.moeda || fallbackMoeda);
    else if (msg.aba === 'itens') ingestItens(msg);
    else if (msg.aba === 'leilao') ingestLeilao(msg);
    else if (msg.aba === 'historicoGlobal') ingestHistory(msg);
  }

  // ------------------------------------------------------------------ protocol log
  const typeOf = (text) => { const m = /"t"\s*:\s*"([^"]+)"/.exec(text.slice(0, 300)); return m ? m[1] : '?'; };
  const abaOf = (text) => { const m = /"aba"\s*:\s*"([^"]+)"/.exec(text.slice(0, 300)); return m ? m[1] : null; };
  function logFrame(dir, text, extra = {}) {
    const t = typeOf(text), aba = abaOf(text);
    const key = `${dir}:${t}${aba ? '/' + aba : ''}`;
    const isMarket = t.startsWith('market');
    if (!isMarket && (!PID.settings.logAll || PID.settings.ignoreTypes.includes(t))) {
      const c = S.catalog.get(key); if (c) c.count++; else S.catalog.set(key, { key, count: 1, lastAt: Date.now(), samples: [] });
      return;
    }
    const cut = text.length > 4000 ? text.slice(0, 4000) + `…(+${text.length - 4000} chars)` : text;
    const c = S.catalog.get(key) || { key, count: 0, samples: [] };
    c.count++; c.lastAt = Date.now();
    if (c.samples.length < 3) c.samples.push(cut); else c.samples[2] = cut; // first two + latest
    S.catalog.set(key, c);
    if (isMarket) {
      S.log.push({ ts: Date.now(), dir, t, aba, len: text.length, text: cut, ...extra });
      if (S.log.length > 400) S.log.splice(0, S.log.length - 400);
    }
  }

  // ------------------------------------------------------------------ socket hook
  function attach(ws) {
    const rawSend = ws.send.bind(ws);
    const rec = { ws, rawSend };
    S.sock = rec; S.helloAt = 0;
    failInflight(new Error('socket replaced'));
    ws.send = function (data) {
      try { if (typeof data === 'string') onOutgoing(data); } catch (e) { /* never break the game */ }
      return rawSend(data);
    };
    // Registered before the game's handlers, so stopImmediatePropagation hides our replies.
    ws.addEventListener('message', (ev) => { try { onIncoming(ev); } catch (e) { console.warn('[pid]', e); } });
    ws.addEventListener('close', () => {
      if (S.sock !== rec) return;
      S.sock = null; S.helloAt = 0;
      failInflight(new Error('socket closed'));
      PID.bump();
    });
    PID.bump();
  }

  function failInflight(err) {
    const f = S.inflight; S.inflight = null;
    if (f && !f.done) { f.done = true; err.fatal = true; f.reject(err); }
  }

  function onOutgoing(text) {
    const t = typeOf(text);
    if (t === 'hello') { S.helloAt = Date.now(); try { S.nick = JSON.parse(text).nick || S.nick; } catch { /* ignore */ } PID.bump(); }
    if (t.startsWith('market')) {
      S.gamePending = { t, at: Date.now() };
      S.lastOut = { t, at: Date.now(), text: text.slice(0, 600) };
    }
    logFrame('out', text, { ours: false });
  }

  function onIncoming(ev) {
    const d = ev.data;
    if (typeof d !== 'string') return;
    const t = typeOf(d);
    if (t !== 'market') {
      logFrame('in', d);
      if (d.includes('"speciesId"') && d.includes('"nota"') && !PID.settings.ignoreTypes.includes(t)) collectMine(d);
      return;
    }
    let msg;
    try { msg = JSON.parse(d); } catch { return; }
    const now = Date.now();
    const f = S.inflight;
    let ours = false, scanId = null, moeda = null;
    if (f && !f.done && f.match(msg)) {
      ours = true; scanId = f.scanId; moeda = f.moeda;
      f.done = true; S.inflight = null;
      ev.stopImmediatePropagation();
      f.resolve(msg);
    } else {
      S.late = S.late.filter((l) => l.until > now);
      const i = S.late.findIndex((l) => l.match(msg));
      if (i >= 0) { ours = true; scanId = S.late[i].scanId; moeda = S.late[i].moeda; S.late.splice(i, 1); ev.stopImmediatePropagation(); }
      else S.gamePending = null; // the game's own reply
    }
    const extra = { ours };
    if (msg.aba === 'leilao') extra.prevOut = S.lastOut && now - S.lastOut.at < 5000 ? S.lastOut : null;
    logFrame('in', d, extra);
    ingestMarket(msg, scanId, moeda);
  }

  // Pokémon objects in non-market frames (bag, team, boxes): remembered so the listing dialog,
  // which only shows name + level, can find the exact Pokémon.
  function collectMine(text) {
    let o;
    try { o = JSON.parse(text); } catch { return; }
    let n = 0;
    const walk = (v, depth) => {
      if (!v || typeof v !== 'object' || depth > 7 || n > 5000) return;
      if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
      if (v.speciesId != null && v.id != null && 'nota' in v && v.ivs) {
        n++;
        S.mine.set(v.id, { ...features({ ficha: v, pokemonId: v.id, tipo: 'pokemon' }), seenAt: Date.now() });
        return;
      }
      for (const k in v) walk(v[k], depth + 1);
    };
    walk(o, 0);
    if (S.mine.size > 20000) for (const k of [...S.mine.keys()].slice(0, S.mine.size - 20000)) S.mine.delete(k);
  }

  // ------------------------------------------------------------------ requests
  const canSend = () => !!S.sock && S.sock.ws.readyState === 1 && S.helloAt > 0 && Date.now() - S.helloAt > 6000;

  async function once(payload, match, scanId) {
    const rec = S.sock;
    if (!rec || rec.ws.readyState !== 1) { const e = new Error('socket not open'); e.fatal = true; throw e; }
    const t0 = Date.now();
    while (S.gamePending && Date.now() - S.gamePending.at < 8000 && Date.now() - t0 < 10000) await U.sleep(150);
    S.gamePending = null;
    return new Promise((resolve, reject) => {
      const f = { match, scanId, moeda: payload.moeda, resolve, reject, done: false };
      S.inflight = f;
      try { rec.rawSend(JSON.stringify(payload)); } catch (e) { f.done = true; S.inflight = null; return reject(e); }
      logFrame('out', JSON.stringify(payload), { ours: true });
      U.sleep(PID.settings.timeoutMs).then(() => {
        if (f.done) return;
        f.done = true;
        if (S.inflight === f) S.inflight = null;
        S.late.push({ match, scanId, moeda: payload.moeda, until: Date.now() + 20000 });
        reject(new Error(`timeout ${payload.t}`));
      });
    });
  }

  async function request(payload, match, scanId) {
    for (let attempt = 0; ; attempt++) {
      try { return await once(payload, match, scanId); } catch (e) {
        if (attempt >= PID.settings.retries || e.fatal || S.abort) throw e;
        await U.sleep(1000 * 2 ** (attempt + 1));
      }
    }
  }
  const pause = () => U.sleep(PID.settings.delayMs + Math.random() * PID.settings.jitterMs);

  function listarPayload(moeda, pagina) {
    return {
      t: 'market.listar', tipo: 'pokemon', moeda, busca: '', ordem: 'baratos', criterios: [], elementos: [], tiposUnidos: true, categoria: '',
      soShiny: false, soP5: false, soMega: false, soLendario: false, soTmElemental: false, soTmAoe: false, semOutland: false,
      nivelMin: '', nivelMax: '', potenciaMin: '', potenciaMax: '', qualidadeMin: '', qualidadeMax: '', notaMin: '', notaMax: '',
      bstMin: '', bstMax: '', precoMin: '', precoMax: '',
      ivHpMin: '', ivHpMax: '', ivAtkMin: '', ivAtkMax: '', ivDefMin: '', ivDefMax: '',
      ivSpAtkMin: '', ivSpAtkMax: '', ivSpDefMin: '', ivSpDefMax: '', ivSpdMin: '', ivSpdMax: '',
      pagina, especieId: 0,
    };
  }

  async function scanPokemon(moeda) {
    const scanId = ++S.scan.seq;
    let page = 0, pages = 1;
    while (page < pages && page < PID.settings.maxPages) {
      if (S.abort) return false;
      const p = page;
      const msg = await request(listarPayload(moeda, p), (m) => m.aba === 'vitrine' && m.pagina === p && m.ordem === 'baratos', scanId);
      const per = U.num(msg.porPagina) || msg.linhas?.length || 24;
      pages = Math.max(1, Math.ceil((U.num(msg.total) || 0) / per)); // re-read every page: the market drifts
      S.scan.progress = `pokémon/${moeda} ${p + 1}/${pages}`;
      PID.bump();
      if (!msg.linhas?.length) break;
      page++;
      if (page < pages) await pause();
    }
    sweep((r) => r.kind === 'pokemon' && r.moeda === moeda, scanId, 2);
    return true;
  }

  async function scanItems() {
    S.scan.progress = 'items: summary';
    PID.bump();
    const sum = await request({ t: 'market.itens', elementos: [], categoria: '' }, (m) => m.aba === 'itens');
    const ids = new Set(Object.keys(sum.resumo || {}));
    for (const r of S.open.values()) if (r.kind === 'item') ids.add(String(r.f.itemId));
    let i = 0;
    for (const id of ids) {
      i++;
      for (const moeda of ['gold', 'orb']) {
        if (S.abort) return false;
        const rs = sum.resumo?.[id];
        const has = rs && (U.num(moeda === 'gold' ? rs.minGold : rs.minOrb) ?? 0) > 0;
        const scanId = ++S.scan.seq;
        if (has) {
          S.scan.progress = `items ${i}/${ids.size} (${moeda})`;
          PID.bump();
          await pause();
          await request({ t: 'market.item', itemId: Number(id), moeda }, (m) => m.aba === 'item' && String(m.itemId) === id && m.moeda === moeda, scanId);
        }
        // Item replies are complete (no paging), so one miss is enough.
        sweep((r) => r.kind === 'item' && r.moeda === moeda && String(r.f.itemId) === id, scanId, 1);
      }
    }
    return true;
  }

  let histSeq = 900000000 + Math.floor(Math.random() * 1e6); // far from the game's own seq numbers
  async function scanHistory() {
    let total = 0;
    const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, String(v)); } catch { /* ignore */ } return null; };
    // walk pages [from, from+max); stopAfterKnown: stop after N consecutive pages with nothing new
    const walk = async (tipo, from, max, stopAfterKnown) => {
      let known = 0, p = from;
      for (; p < from + max; p++) {
        if (S.abort) return { p, end: false, aborted: true };
        const seq = ++histSeq;
        S.scan.progress = `sales table (${tipo}) page ${p + 1}`;
        PID.bump();
        const msg = await request({ t: 'market.historicoGlobal', pagina: p, seq, tipo }, (m) => m.aba === 'historicoGlobal' && (m.seq === seq || m.seq == null));
        const added = ingestHistory(msg);
        total += added;
        if (!msg.linhas?.length || msg.temMais === false) return { p: p + 1, end: true };
        known = added ? 0 : known + 1;
        if (stopAfterKnown && known >= stopAfterKnown) return { p: p + 1, end: false };
        await pause();
      }
      return { p, end: false };
    };
    for (const tipo of ['pokemon', 'item']) {
      // 1) newest sales first, until two pages are already known
      const head = await walk(tipo, 0, PID.settings.historyPagesIncremental, 2);
      if (head.aborted) return false;
      // 2) backfill older history a chunk per scan, from where the last one stopped
      const k = tipo === 'item' ? '2.' + tipo : tipo; // v2: item sales were not parsed before 3.2.7
      if (ls('pid.histDone.' + k) !== '1' && !head.end) {
        const from = Math.max(head.p, Number(ls('pid.histPage.' + k)) || 0);
        const r = await walk(tipo, from, PID.settings.historyPagesBackfill, 0);
        if (r.aborted) return false;
        ls('pid.histPage.' + k, r.p);
        if (r.end) ls('pid.histDone.' + k, '1');
      }
    }
    S.scan.lastHistoryNew = total;
    return true;
  }

  // Read only the price table, now (Debug button).
  async function runHistory() {
    if (S.scan.running) return 'a scan is running: the price table is its first step';
    if (!canSend()) return 'game socket not ready yet';
    S.abort = false;
    Object.assign(S.scan, { running: true, progress: 'sales table', lastError: null });
    PID.bump();
    try { await scanHistory(); return `ok: ${S.scan.lastHistoryNew ?? 0} new sales`; } catch (e) { S.scan.lastError = 'sales table: ' + e.message; return 'error: ' + e.message; } finally {
      Object.assign(S.scan, { running: false, progress: '' });
      flush();
      PID.bump();
    }
  }

  async function runScan() {
    if (S.scan.running) return false;
    if (!canSend()) { S.scan.lastError = 'game socket not ready yet'; PID.bump(); return false; }
    S.abort = false;
    Object.assign(S.scan, { running: true, lastStart: Date.now(), lastError: null, progress: 'starting' });
    const result = {};
    PID.bump();
    const step = async (name, fn) => {
      if (S.abort) return;
      try { result[name] = (await fn()) ? 'ok' : 'stopped'; } catch (e) { result[name] = e.message; S.scan.lastError = `${name}: ${e.message}`; }
      await pause();
    };
    try {
      // real sales first: short when up to date, and the most valuable data
      if (PID.settings.scanHistory) await step('sales table', scanHistory);
      for (const moeda of PID.settings.pokemonMoedas) await step(`pokemon/${moeda}`, () => scanPokemon(moeda));
      if (PID.settings.scanItems) await step('items', scanItems);
    } finally {
      Object.assign(S.scan, { running: false, lastEnd: Date.now(), progress: '', lastResult: result });
      try { localStorage.setItem('pid.lastScan', JSON.stringify({ lastStart: S.scan.lastStart, lastEnd: S.scan.lastEnd, lastResult: result, lastError: S.scan.lastError })); } catch { /* ignore */ }
      flush();
      PID.bump();
    }
    return true;
  }

  PID.every(5000, () => {
    const s = PID.settings;
    if (!S.loaded || !s.autoScan || S.scan.running || !canSend()) return;
    if (PID.sync && !PID.sync.mayScan()) return; // another profile holds the scanner lease
    if (Date.now() - S.scan.lastEnd < s.intervalMin * 60000) return;
    runScan();
  });

  // ------------------------------------------------------------------ persistence
  // Saved / synced copy of a listing: without the raw game record (`row`, most of the size). Cloning it for
  // IndexedDB and the server cost seconds of main thread; it is only shown in the panel's raw view, which
  // reads the in-memory copy.
  const strip = (r) => { const { seen, _saved, row, ...o } = r; return o; };
  let flushing = null;
  async function flush() {
    if (!S.loaded) return;
    while (flushing) await flushing;
    flushing = doFlush();
    try { await flushing; } finally { flushing = null; }
  }
  async function doFlush() {
    try {
      const recs = [...S.dirty]; S.dirty.clear();
      const now = Date.now();
      for (const r of recs) r._saved = now;
      const evs = [...S.newEvents.splice(0), ...S.dirtyEvents]; S.dirtyEvents.clear();
      const listings = recs.map(strip), events = [...new Set(evs)].map((e) => ({ ...e }));
      await PID.db.putMany('listings', listings);
      await PID.db.putMany('events', events.map(({ upd, ...e }) => e));
      const q = S.outQ; S.outQ = { medias: [], items: [], auctions: [] };
      if (PID.sync) PID.sync.push({ listings, events, medias: q.medias, items: q.items, auctions: q.auctions });
    } catch (e) { console.warn('[pid] flush failed', e); }
    // trim the in-memory window
    const keep = Date.now() - 30 * DAY;
    if (S.events.length && S.events[0].ts < keep) { S.events = S.events.filter((e) => e.ts >= keep); for (const [k, e] of S.evByUk) if (e.ts < keep) S.evByUk.delete(k); }
    for (const [k, e] of S.closedById) if (Date.now() - e.ts > DAY) S.closedById.delete(k);
    for (const [k, e] of S.goneByPid) if (Date.now() - e.ts > 14 * DAY) S.goneByPid.delete(k);
  }
  PID.every(10000, flush);
  addEventListener('pagehide', () => { flush(); });

  async function load() {
    try {
      S.stats.dbOk = await PID.db.available();
      const [open, events, items, medias, auctions] = await Promise.all([
        PID.db.getAll('listings', 'status', 'open'),
        PID.db.since('events', 'ts', Date.now() - 30 * DAY),
        PID.db.getAll('items'),
        PID.db.getAll('medias'),
        PID.db.getAll('auctions'),
      ]);
      const now = Date.now();
      for (const r of open) {
        r._saved = now;
        // repair records stored before currency switches were handled
        const m = r.row?.moeda;
        if ((m === 'gold' || m === 'orb') && m !== r.moeda) { r.moeda = m; r.price = U.num(r.row.preco); S.dirty.add(r); }
        r.gk = groupKey(r.kind, r.moeda, r.f);
        if (!S.open.has(r.id)) S.open.set(r.id, r);
      }
      S.events = events.sort((a, b) => a.ts - b.ts);
      for (const e of S.events) S.evByUk.set(e.uk, e);
      for (const e of S.events) {
        if (now - e.ts < DAY && ['gone', 'expired', 'cancelled'].includes(e.type)) S.closedById.set(e.id, e);
        if (e.type === 'gone' && e.kind === 'pokemon' && e.f?.pid != null && now - e.ts < 14 * DAY) S.goneByPid.set(e.f.pid, e);
      }
      for (const i of items) S.items.set(i.itemId, i);
      for (const m of medias) { const p = S.medias.get(m.itemId); if (!p || m.ts > p.ts) S.medias.set(m.itemId, m); }
      for (const a of auctions) S.auctions.set(a.id, a);
    } catch (e) { console.warn('[pid] load failed', e); }
    S.loaded = true;
    for (const args of S.backlog.splice(0)) ingestMarket(...args);
    PID.bump();
    refreshCounts();
  }
  async function refreshCounts() {
    try { S.stats.storedListings = await PID.db.count('listings'); S.stats.storedEvents = await PID.db.count('events'); } catch { /* ignore */ }
    PID.bump();
  }
  PID.every(60000, refreshCounts);
  load();

  // ------------------------------------------------------------------ merge from the shared server
  function mergeRemote(ch) {
    const now = Date.now();
    const cacheL = [], cacheE = [];
    for (const r of ch.listings || []) {
      const local = S.open.get(r.id);
      if (r.status === 'open') {
        if (local && (local.lastSeen || 0) > (r.lastSeen || 0)) continue; // ours is newer
        if (local) Object.assign(local, r, { seen: local.seen, misses: Math.min(local.misses || 0, r.misses || 0) });
        else S.open.set(r.id, { ...r, _saved: now });
      } else if (local) {
        if ((local.lastSeen || 0) > (r.closedAt || 0)) continue; // we saw it after it was closed
        S.open.delete(r.id);
      }
      cacheL.push(r);
    }
    let added = false;
    for (const e of ch.events || []) {
      const local = S.evByUk.get(e.uk);
      if (local) { Object.assign(local, e); delete local.upd; }
      else if (now - e.ts < 30 * DAY) {
        const ev = { ...e }; delete ev.upd;
        S.evByUk.set(ev.uk, ev); S.events.push(ev); added = true;
        if (['gone', 'expired', 'cancelled'].includes(ev.type) && now - ev.ts < DAY) S.closedById.set(ev.id, ev);
        if (ev.type === 'gone' && ev.kind === 'pokemon' && ev.f?.pid != null && now - ev.ts < 14 * DAY) S.goneByPid.set(ev.f.pid, ev);
      }
      cacheE.push(e);
    }
    if (added) S.events.sort((a, b) => a.ts - b.ts);
    for (const i of ch.items || []) S.items.set(i.itemId, i);
    for (const m of ch.medias || []) { const p = S.medias.get(m.itemId); if (!p || m.ts >= p.ts) S.medias.set(m.itemId, m); }
    for (const a of ch.auctions || []) S.auctions.set(a.id, a);
    // keep the local cache in step, so a start without the server still has the shared data
    PID.db.putMany('listings', cacheL).catch(() => {});
    PID.db.putMany('events', cacheE.map(({ upd, ...e }) => e)).catch(() => {});
    PID.db.putMany('items', ch.items || []).catch(() => {});
    PID.db.putMany('medias', ch.medias || []).catch(() => {});
    PID.db.putMany('auctions', ch.auctions || []).catch(() => {});
    PID.bump();
  }

  // ------------------------------------------------------------------ export / API
  async function exportAll() {
    await flush();
    const [listings, events, medias, items, auctions] = await Promise.all(['listings', 'events', 'medias', 'items', 'auctions'].map((s) => PID.db.getAll(s)));
    return { exportedAt: Date.now(), listings, events, medias, items, auctions };
  }

  PID.market = {
    runScan, runHistory, scanHistory, ingestHistory, stop() { S.abort = true; }, canSend, flush, exportAll, mergeRemote,
    async wipe() { for (const s of ['listings', 'events', 'medias', 'items', 'auctions']) await PID.db.clear(s); S.open.clear(); S.events = []; S.medias.clear(); S.auctions.clear(); S.closedById.clear(); S.goneByPid.clear(); S.evByUk.clear(); refreshCounts(); PID.bump(); },
    _ingestForTest: ingestMarket, _sweepForTest: sweep,
  };

  class HookedWS extends NativeWS {
    constructor(url, protocols) {
      if (protocols === undefined) super(url); else super(url, protocols);
      try {
        const host = new URL(String(url), location.href).hostname;
        if (host === 'pokeidle.io' || host.endsWith('.pokeidle.io') || globalThis.__pidTestHost === host) attach(this);
      } catch (e) { /* never break the game */ }
    }
  }
  Object.defineProperty(HookedWS, 'name', { value: 'WebSocket' });
  globalThis.WebSocket = HookedWS;
})();
