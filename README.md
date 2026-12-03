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
- **🧭 Raciocínio do valor** (beside any Pokémon's detail screen): how its value was reached, in Coins / Gems tabs:
  1. classification (commodity floor or above it, and why); 2. the evidence, with the market floor's recent sales,
  or the table of comparable real sales (paid price, price adjusted to this Pokémon's nota/level, weight, when),
  or the model's numbers, with skipped steps greyed out; 3. the cap by the cheapest equal-or-better listing;
  4. result: fair value, range, confidence and why, suggested listing price and how fast things sell near fair.
  × closes it for every Pokémon (reopen with 🧭 Raciocínio in the market value card), – minimizes it; both remembered. Moves to the left or shrinks when there is no room on the right.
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

## Pedras (stones): price to list at, in coins
Panel tab **Pedras** (one row per stone) and the game's "Novo anúncio" dialog for a stone (one click fills it).
- **Intruders**: cheap listings under 80% of the sales price (almost always a few units, bought at once) and
  sales far below/above the unit-weighted price. They say nothing about where the market is and are ignored.
- **Sales price**: real sales (price table) weighted by **units** (a 500-unit lot counts 500×, a 2-unit lot 2×),
  recent sales weigh more (6 h half-life), intruders removed.
- **Wall**: where the real stock starts in the order book, after skipping intruders (≥ 2% of the listed
  units, min. 30). Your own listings (all your accounts: nicks reported to the shared server + Settings →
  Meus nicks) are left out: they are not competition.
- **Fair** = min(sales price, wall). **List at**: 1 coin under the wall when the wall is where things sell;
  in thin markets (wall far above the trades, e.g. Rock Stone 375k vs 58k) the sales price.
- Checked on 15.5 h of real stone sales (76 checkpoints, predicting the unit price of the next 3 h):
  count median ×1.10, unit-weighted ×1.08, + intruders out + recency ×1.07, wall ×1.06,
  **min(sales, wall) ×1.07 with no bias** (62% within 10%).
- Exact numbers (41.126, not 41k): stones compete coin by coin. Click a stone for its order book (intruders,
  wall, your listings marked) and recent sales.

## Coins → Gems
For every item: buy at the cheapest coin ask, list for gems one gem under the cheapest gem ask (never above
what it really sold for recently), minus the gem fee (setting, default 15%). Ranked by coins spent per gem;
"vs market" compares with the market-wide rate. Plans use your wallet (read from the market header) or a typed
budget, capped at ~1 day of gem sales. Shown in the panel tab and as a chip on each row of the game's Itens list.

## Valuation (v2.1, fitted on real sales)
Group = currency + `speciesId` (variants and megas have their own ids) + shiny. Levels up to 250 count as equal.
Base value, best evidence first:
1. **Commodity tier** (nota < 3.7, level ≤ 250, not shiny): the **market-wide floor**, the median of commodity
   real sales of the last 3 h in that currency, whatever the species (common species all trade at one price).
2. **Adjusted comparable real sales** (≥ 3): same species/variant + shiny + currency, nota ±0.6, level within 2×;
   each price moved to this Pokémon's nota/level with the measured slopes; recent sales weigh more (4 h half-life).
3. **Model fitted on real sales**: `ln(price) = A_species + b·nota + c·ln(level/250)` per currency and shiny,
   species intercept recency-weighted (6 h) and shrunk toward the market-wide one.
4. **Asks curve**, then the p25 of similar asks.

**Fair = min(base, cheapest equal-or-better listing).** A p25–p75 range is shown where available.

Evidence (15.5 h, 3.8k real Pokémon sales; `test/pricing-online.js` prices each half hour from earlier sales only):
- Prices drift within a day (commodity coins 20–25M at midday → 28–30M at night), so recency matters:
  v2's 14-day medians were 14% low; v2.1 has no bias. Coverage 86% → 94%.
- Typical error ×1.25 overall: coins commodity ×1.07 (78% within 25%), coins high-nota ×1.27, coins
  level>250 ×1.40, gems commodity ×1.25 (integer prices), gems premium ×1.6–1.8, shiny ×1.7 (few sales, low confidence).
- The p25–p75 range contains 49% of actual sales (calibrated).
- Listings 3–16% above fair: ~54% sell within 12 h (most within 1 h); more than 49% above: ~5%.
  Over half of all listings are in that last group.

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
