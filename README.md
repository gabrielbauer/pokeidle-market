# PokeIdle Market Value

Records the PokeIdle market through the game's own WebSocket, builds a local price history
(the game has none for Pokémon) and shows fair values in coins and gems inside the game.

## Install and update
    bash update.sh pokeidle-market.zip     # first install and every later update

- Code goes to `~/.local/share/pokeidle-market/extension` (+ the server script next to it).
- **First install only**: in each profile, `vivaldi://extensions` → Developer mode → **Load unpacked** →
  `~/.local/share/pokeidle-market/extension`.
- **Updates**: run the same command with the new zip. Every profile notices the new version within ~1 min,
  reloads itself and reloads the game tab. Nothing to click.
- **Data is never touched by an update**: shared data is `~/.local/share/pokeidle-market/market.db`
  (server), each profile's cache is pokeidle.io's IndexedDB, settings are pokeidle.io's localStorage.
  None of these live in the extension folder. Schema changes are done as in-place migrations.

## Auto-update from GitHub (recommended)
One-time setup on the machine (after the private repo exists and has the code):
1. Read-only deploy key, so the timer can pull without your password:

       ssh-keygen -t ed25519 -N "" -f ~/.ssh/pokeidle_deploy -C pokeidle-market
       cat ~/.ssh/pokeidle_deploy.pub

   GitHub → the repo → Settings → Deploy keys → Add deploy key → paste it, leave "Allow write access" off.
2. Tell ssh to use it for this repo (append to `~/.ssh/config`):

       Host github-pokeidle
         HostName github.com
         User git
         IdentityFile ~/.ssh/pokeidle_deploy
         IdentitiesOnly yes

3. Install the clone + timer (the folder stays `~/.local/share/pokeidle-market/extension`):

       bash setup-autoupdate.sh git@github-pokeidle:OWNER/pokeidle-market.git

From then on every push reaches all profiles within ~10 min (pull) + ~1 min (self-reload).
Logs: `journalctl --user -u pokeidle-market-update -n 20`.

## Shared database for all browser profiles
Browser profiles can't share storage, so one small local server holds the data for all of them:
`server/pid_server.py` (Python 3, standard library only, SQLite, listens on 127.0.0.1:47321 only).

    bash server/install.sh          # systemd user service, starts at login
    bash server/install.sh --remove # uninstall (keeps the database)

Database file: `~/.local/share/pokeidle-market/market.db`. Backup: copy that file, or open http://127.0.0.1:47321/export.
Run by hand instead: `python3 server/pid_server.py`.

- Install the same extension folder in every profile. Each profile's existing local data is uploaded once.
- **One scanner**: the profile holding the server's scanner lease runs the automatic scans; the others only
  ingest the market pages their player browses and read everything from the server. If the scanning tab
  closes, another profile takes over within ~1 min. The panel header shows who scans.
- Your own bag/team Pokémon stay per profile (not shared).
- Server offline: each profile keeps working on its local cache, queues its changes (outbox) and syncs when
  the server is back. Whether profiles scan on their own meanwhile is a setting (default on).
- The page talks to the server through `bridge.js` (isolated world) and `bg.js` (service worker), so the
  game's CSP can't block it; only localhost URLs are allowed.

## Where it shows up
- **Market cards**: a badge under each card. Green `−23% · fair 30M` (≥ good-deal threshold, card outlined),
  amber `fair price`, red `+40% over fair`, grey `not enough data` / `parked price`.
- **Pokémon detail (bag, team or market "Ver ficha")**: a "💰 Market value" card under the header with
  fair value in 🪙 and 💎, cheapest equal-or-better ask, how many listings are equal or better, inferred
  sales (count, median, min–max, trend). If that Pokémon is listed right now, its price and deal %.
- **Panel** (blue `$` button or **Alt+M**): Deals table, Items (7-day averages, gold-per-gem), Sales log,
  Debug (protocol log, frame catalog, DB export), Settings.

## How it works
- `hook.js` subclasses `WebSocket` at document_start and captures the game's socket. Sends nothing
  until 6 s after the game's `hello`; one request in flight; waits for the game's own market requests;
  our replies are hidden from the game (`stopImmediatePropagation`); late replies are swallowed.
- Every 7 min (configurable): Pokémon/coins, Pokémon/gems (all pages, `pagina` from 0, ~450 ms + jitter),
  then `market.itens` + `market.item` per item × currency. Market replies you trigger yourself are ingested too.
- History (IndexedDB `pid-market` on pokeidle.io): each listing once + events only:
  - `gone` (= probable sale): Pokémon missing for 2 full scans before `expiraEm`; items missing once.
  - `partial`: item `qtd` dropped on the same listing (near-certain sale of the difference).
  - `expired`, `cancelled` (vanished while still buy-locked), `edit` (price or lock change).
  - `relist`: the same `pokemonId` relisted by the same seller ⇒ the earlier `gone` was not a sale
    (`resold` if the seller differs). `reappeared`: a closed listing came back (page drift).
  - item `medias` snapshots are stored whenever they change.

## Real sales (the game's price table)
The 📋 "Tabela de preços" button in the market is a server-side list of every completed sale (buyer, seller,
price, level, shiny, nota, IV, potência, quality). Each scan reads it (`market.historicoGlobal`, Pokémon and
items): newest pages until nothing new, then the older history a chunk per scan. Rows are stored as confirmed
`sale` events (auctions of banned accounts, deposits and withdrawals are skipped) and shared through the server.

## Coins → Gems
For every item: buy at the cheapest coin ask, list for gems one gem under the cheapest gem ask (never above
what it really sold for recently), minus the gem fee (setting, default 15%). Ranked by coins spent per gem;
"vs market" compares with the market-wide rate. Plans use your wallet (read from the market header) or a typed
budget, capped at ~1 day of gem sales. Shown in the panel tab and as a chip on each row of the game's Itens list.

## Valuation (v1.2)
Group = currency + `speciesId` (variants and megas have their own ids) + shiny. Parked asks (> 5× the group's
lower quartile) and absurdly low ones (< 1/200 of the median) are ignored. Levels up to 250 count as equal.
- **Price curve** per group: `ln(price) = a + b·nota + c·ln(level/250)`. `b` and `c` are shared by every species
  of a currency (pooled regression, outliers trimmed, shown in Debug); `a` sits at the **20th percentile** of
  the group's listings, because cheap asks sell and expensive ones sit (setting "Curve quantile").
- **Real sales** (price table): with ≥ 3 comparable ones their median is the base. Inferred sales (listings that vanished) are no longer used for prices while the price table is on: checked against it, only ~55% of them were real sales. Item rows of the table carry only `"846× Water Stone"` (no itemId/qtd), so quantity and name are parsed and matched to the item by name. (Inferred, when the table is off: with ≥ 3 comparable sales (nota ±0.35, similar level, 14 days) their median replaces the curve.
- **Fair = min(base, cheapest equal-or-better listing)**. Gems are whole numbers; a gem deal needs a ≥ 2-gem gap.
- Deals above 60% are flagged "check" and hidden by default.
- **Suggested listing price** = just under fair (−2% coins, −1 gem), never below the cheapest slightly-worse listing.
- Missing currency → converted at the live rate (item 7-day averages) and labelled `conv`. Items: the game's 7-day average.
- `test/valuation.js` checks it on a synthetic overpriced market: median fair ≈ 1.05× the true clearing price,
  ~5% of listings flagged, ~90% of those really at or below clearing.

## Listing dialog
In "Novo anúncio" the suggested coin and gem prices appear under the price field; one click switches the
currency and fills the price. The dialog only shows name + level, so the Pokémon is identified from the
last ficha you opened (exact) or from bag/team frames; open its ficha first for an exact value.

## Files
`core.js` settings/helpers · `db.js` IndexedDB cache · `hook.js` socket, scans, history · `sync.js` shared server ·
`bridge.js` + `bg.js` localhost relay · `server/` shared database ·
`valuation.js` fair values · `panel.js` floating window · `inject.js` badges + detail card ·
`test/profiles.js` two real profiles + server; `test/autoupdate.js` version bump on disk; `test/e2e.js` Playwright test against saved game pages with a mock socket
(`node test/e2e.js <dir with saved html> <out dir> <dir with unzipped *_files>`).
