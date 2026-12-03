// Floating window (closed shadow DOM). Alt+M toggles. Tabs: Deals, Items, Sales, Debug, Settings.
(function () {
  'use strict';
  const PID = globalThis[Symbol.for('pid')];
  const U = PID.util, S = PID.state, esc = U.esc;

  const UI = Object.assign({
    open: false, tab: 'deals', sort: 'discount', moeda: '', minDeal: '', maxPrice: '', minNota: '', search: '',
    shiny: false, buyable: false, hideParked: true, showSuspect: false, x: null, y: null, w: 1280, h: 820, lastOpenAt: 0, v: 2,
  }, (() => { try { const o = JSON.parse(localStorage.getItem('pid.ui') || '{}'); if (o.v !== 2) { delete o.w; delete o.h; delete o.x; delete o.y; } return o; } catch { return {}; } })());
  UI.v = 2;
  const saveUI = () => { try { localStorage.setItem('pid.ui', JSON.stringify(UI)); } catch { /* ignore */ } };
  const expanded = new Set();
  let view = [];

  // Palette taken from the game's market modal (maroon panels, cream titles, purple buttons).
  const CSS = `
  :host{all:initial}
  *{box-sizing:border-box;font:13px/1.4 system-ui,"Segoe UI",sans-serif}
  .fab{position:fixed;right:14px;bottom:14px;width:48px;height:48px;border-radius:12px;background:linear-gradient(#a274ea,#6a3fb8);color:#fff;border:2px solid #d2b0ff;box-shadow:0 0 0 2px #3a1f2a,0 6px 16px #000a;cursor:pointer;font-size:22px;font-weight:800;z-index:2147483646;display:flex;align-items:center;justify-content:center}
  .fab .b{position:absolute;top:-8px;right:-8px;background:#3fbf5f;border:2px solid #1d3b25;border-radius:10px;min-width:20px;padding:0 5px;text-align:center;font-size:11px;font-weight:800;color:#0b1f10}
  .win{position:fixed;background:linear-gradient(#4a2a35,#3a2029);color:#f3e3d3;border:2px solid #7b4b52;border-radius:12px;z-index:2147483647;display:none;flex-direction:column;box-shadow:0 0 0 2px #24121a,0 14px 40px #000c;resize:both;overflow:hidden;min-width:640px;min-height:320px}
  .win.open{display:flex}
  header{display:flex;gap:10px;align-items:center;padding:10px 14px;border-bottom:2px solid #5c3540;cursor:move;user-select:none;background:linear-gradient(#55303c,#47283282)}
  header b{font-size:16px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase;color:#f6e7d7}
  header .logo{width:22px;height:22px;image-rendering:pixelated}
  .st{color:#c8a9a6;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12px}
  nav{display:flex;gap:6px;padding:8px 12px;border-bottom:2px solid #5c3540;background:#331c24}
  nav button{background:#2a1820;border:2px solid #5c3a45;border-radius:8px;padding:6px 14px;color:#c8a9a6;font-weight:700}
  nav button.on{color:#f6e7d7;border-color:#a77be8;background:#3d2547;box-shadow:inset 0 0 0 1px #2a1530}
  .pane{display:none;flex:1;flex-direction:column;min-height:0}.pane.on{display:flex}
  .bar{display:flex;flex-wrap:wrap;gap:8px 14px;padding:10px 12px;border-bottom:2px solid #5c3540;align-items:center;background:#3a2029}
  label{color:#c8a9a6;display:flex;gap:5px;align-items:center;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.4px}
  input,select,textarea{background:#1f1218;color:#f3e3d3;border:2px solid #5c3a45;border-radius:7px;padding:4px 7px}
  input:focus,select:focus{outline:none;border-color:#a77be8}
  input[type=checkbox]{accent-color:#a77be8;width:15px;height:15px}
  input[type=number],input[type=text]{width:74px} input.wide{width:140px}
  button{background:#2a1820;color:#f3e3d3;border:2px solid #6b4350;border-radius:8px;padding:5px 12px;cursor:pointer;font-weight:700}
  button:hover{filter:brightness(1.15)}
  button.pri{background:linear-gradient(#9b6be0,#6a3fb8);border-color:#c9a3ff;color:#fff}
  .tw{overflow:auto;flex:1;background:#2b1820}
  table{border-collapse:separate;border-spacing:0;width:100%}
  th{position:sticky;top:0;background:#4a2a35;text-align:right;padding:7px 9px;color:#e0c6b8;font-weight:800;font-size:11px;text-transform:uppercase;letter-spacing:.6px;z-index:1;border-bottom:2px solid #6b4350}
  td{padding:6px 9px;text-align:right;border-bottom:1px solid #43262f;white-space:nowrap}
  th.l,td.l{text-align:left}
  tr.r{cursor:pointer} tr.r:hover td{background:#3d2430}
  td.name{font-weight:700;color:#f6e7d7}
  .g1{color:#5fe07d;font-weight:800}.g2{color:#f2c14e;font-weight:800}.bad{color:#ff7b72;font-weight:700}.dim{color:#b39490}
  .pill{display:inline-block;padding:2px 8px;border-radius:6px;font-weight:800;font-size:12px}
  .pill.g1{background:#1f5a2e;color:#b6f5c4}.pill.g2{background:#6b5011;color:#ffe6a6}.pill.bad{background:#6e1f22;color:#ffc9c4}
  .list{color:#d9c4ff;font-weight:800}
  .chip{display:inline-block;padding:1px 6px;border-radius:5px;background:#5c3a45;margin-right:3px;font-size:11px;font-weight:700}
  .c-high{background:#2e7d3f}.c-ok{background:#5a3fa0}.c-low{background:#8a6514}.c-none{background:#5c3a45}
  .det td{white-space:normal;text-align:left;background:#24141b;padding:10px 14px;line-height:1.6}
  pre{margin:8px 0 0;max-height:200px;overflow:auto;background:#170c11;border:1px solid #43262f;padding:8px;border-radius:7px;font:11px/1.35 ui-monospace,monospace;white-space:pre-wrap;word-break:break-all}
  .pad{padding:14px;overflow:auto;flex:1}
  .row{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin:8px 0}
  .empty{padding:24px;text-align:center;color:#b39490}
  .kv{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;background:#2b1820;border:2px solid #5c3a45;border-radius:10px;padding:10px 12px}
  textarea{width:100%;height:60px;font:11px ui-monospace,monospace}
  ::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-thumb{background:#6b4350;border-radius:6px}::-webkit-scrollbar-track{background:#24141b}`;

  function mount() {
    const host = document.createElement('div');
    host.id = 'pid-panel-host';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${CSS}</style>
    <button class="fab" id="fab" title="Market value (Alt+M)">$<span class="b" id="badge" hidden></span></button>
    <div class="win" id="win">
      <header id="drag"><img class="logo" src="${U.ICON.gold}" alt=""><b>Valor de mercado</b><span class="st" id="status"></span>
        <button id="scan" class="pri">Scan now</button><button id="x" title="Close (Alt+M)">✕</button></header>
      <nav id="tabs"><button data-tab="deals">Deals</button><button data-tab="items">Items</button><button data-tab="stones">Pedras</button><button data-tab="swap">Coins → Gems</button><button data-tab="sales">Sales log</button><button data-tab="debug">Debug</button><button data-tab="settings">Settings</button></nav>

      <div class="pane" id="p-deals">
        <div class="bar">
          <label>Currency <select id="moeda"><option value="">both</option><option value="gold">coins</option><option value="orb">gemas</option></select></label>
          <label>Min deal % <input type="number" id="minDeal" placeholder="${PID.settings.minDeal}"></label>
          <label>Max price <input type="text" id="maxPrice"></label>
          <label>Min nota <input type="number" step="0.1" id="minNota"></label>
          <label>Name <input class="wide" type="text" id="search"></label>
          <label><input type="checkbox" id="shiny">shiny</label>
          <label><input type="checkbox" id="buyable">buyable now</label>
          <label title="hide asks above ${PID.settings.parkedFactor}x the group's lower quartile"><input type="checkbox" id="hideParked">hide parked</label>
          <label title="deals above the max-deal setting are usually a valuation gap, not a bargain"><input type="checkbox" id="showSuspect">show 'check' deals</label>
          <label>Sort <select id="sort"><option value="discount">best deal</option><option value="price">cheapest</option><option value="nota">best nota</option><option value="new">newest</option></select></label>
          <button id="csv">CSV</button>
        </div>
        <div class="tw"><table><thead><tr>
          <th class="l">Pokémon</th><th>Nota</th><th>Lv</th><th>P</th><th>Price</th>
          <th title="fair value: lowest of (median of inferred sales, cheapest equal-or-better ask, median of similar asks)">Fair</th><th>Deal</th>
          <th title="fair value in the other currency (converted at the live rate when that market has no data)">Fair other</th>
          <th title="other realistic listings of the same species/variant (+shiny) in this currency">Comps</th>
          <th title="inferred sales with a similar nota/level">Sales</th><th class="l">Conf</th><th>Buy in</th></tr></thead>
          <tbody id="rows"></tbody></table><div class="empty" id="empty" hidden></div>
          <div style="text-align:center;padding:8px"><button id="more" hidden>Show more</button></div></div>
      </div>

      <div class="pane" id="p-items"><div class="tw"><table><thead><tr>
        <th class="l">Item</th><th>Min ${U.icon('gold')}</th><th>7d avg ${U.icon('gold')}</th><th>sold 7d</th><th>Min ${U.icon('orb')}</th><th>7d avg ${U.icon('orb')}</th><th>sold 7d</th>
        <th title="7d avg gold / 7d avg gems">${U.icon('gold')} per ${U.icon('orb')}</th><th title="best current ask vs 7d average">Best deal</th><th>Listings</th></tr></thead>
        <tbody id="itemRows"></tbody></table><div class="empty" id="itemEmpty" hidden></div></div></div>

      <div class="pane" id="p-swap">
        <div class="bar"><span id="swapInfo" class="dim"></span>
          <label>Budget <input type="text" id="swapBudget" placeholder="wallet" style="width:120px"></label>
          <span class="dim">gem fee ${PID.settings.gemFeePct}% (Settings)</span></div>
        <div class="tw"><table><thead><tr>
          <th class="l">Item</th><th title="cheapest coin ask">Buy at</th><th title="just under the cheapest gem ask, capped by what it really sells for">Sell at</th>
          <th title="gems you receive per unit after the fee">Net</th><th title="coins spent per gem received: lower is better">Coins / gem</th>
          <th title="vs the market's average coins-per-gem">vs market</th><th title="gem sales in the last 7 days (liquidity)">Gem sales 7d</th>
          <th title="units to buy now within your budget (max ~1 day of gem sales)">Plan</th><th>You get</th></tr></thead>
          <tbody id="swapRows"></tbody></table><div class="empty" id="swapEmpty" hidden></div>
          <p class="dim" style="padding:8px 12px">Buy the item with coins (cheapest asks), list it for gems one gem under the cheapest gem ask (never above the price it really sells for), receive it minus the fee. Plans are capped at about one day of gem sales so your listings actually sell. Prices move: check the item before buying.</p></div>
      </div>

      <div class="pane" id="p-stones">
        <div class="bar"><span class="dim" id="stoneInfo"></span></div>
        <div class="tw"><table><thead><tr>
          <th class="l">Pedra</th><th title="units sold in coins in the last 24 h (lots)">Vendidas 24h</th>
          <th title="unit price of real sales: weighted by units, recent sales weigh more, intruder sales removed">Preço de venda</th>
          <th title="where the real stock starts in the order book, after skipping cheap intruders">Muro</th>
          <th title="cheap listings under 80% of the sales price: bought at once, ignored">Intrusos</th>
          <th title="fair value = min(sales price, wall)">Justo</th>
          <th title="price per unit to list at">Anunciar por</th><th title="after the market fee">Você recebe</th>
          <th>Listados</th><th class="l">Conf</th></tr></thead>
          <tbody id="stoneRows"></tbody></table><div class="empty" id="stoneEmpty" hidden></div>
          <p class="dim" style="padding:8px 12px">Clique numa pedra para ver o livro de ofertas e as vendas. Intrusos = anúncios baratos (abaixo de 80% do preço de venda, quase sempre poucas unidades) e vendas muito abaixo/acima da média: são comprados ou acontecem na hora e não dizem onde o mercado está. O muro é onde o estoque de verdade começa (≥ 2% das unidades anunciadas, mín. 30). Justo = o menor entre o preço de venda e o muro (testado: ±7% do preço das 3 h seguintes, sem viés).</p></div>
      </div>

      <div class="pane" id="p-sales"><div class="bar">
        <label>Show <select id="evFilter"><option value="sale">real sales (price table)</option><option value="inferred">inferred (gone / partial)</option><option value="">everything</option></select></label>
        <label>Name <input class="wide" type="text" id="evSearch"></label>
        <span class="dim" id="salesInfo"></span><button id="evcsv">Events CSV</button></div>
        <div class="tw"><table><thead><tr><th class="l">When</th><th class="l">Event</th><th class="l">What</th><th>Nota</th><th>Lv</th><th>Price</th><th class="l">Seller → buyer</th><th>Listed for</th></tr></thead>
        <tbody id="salesRows"></tbody></table></div></div>

      <div class="pane" id="p-debug"><div class="pad">
        <div class="kv" id="dbg"></div>
        <div class="row"><button id="dl">Download protocol log</button><button id="copy">Copy sample listing</button><button id="exp">Export database (JSON)</button><button id="hist" class="pri">Read price table now</button></div>
        <div class="dim">Frame types seen (click one for samples). Market frames are logged in full; other types keep 3 samples each so we can find the bag/team frames.</div>
        <div id="catBox" hidden style="margin:8px 0;border:2px solid #a77be8;border-radius:10px;padding:8px 10px;background:#24141b">
          <div class="row" style="margin:0 0 4px"><b id="catTitle"></b><button id="catCopy">Copy</button><button id="catClose">Close</button></div>
          <pre id="catSample" style="max-height:320px"></pre></div>
        <div class="tw" style="max-height:none"><table><thead><tr><th class="l">Type (click for samples)</th><th>Count</th><th>Last</th></tr></thead><tbody id="cat"></tbody></table></div>
      </div></div>

      <div class="pane" id="p-settings"><div class="pad">
        <div class="row"><label><input type="checkbox" id="autoScan">auto-scan</label>
          <label>every <input type="number" id="intervalMin" min="2"> min</label>
          <label>delay <input type="number" id="delayMs" min="300"> ms (+ jitter)</label>
          <label><input type="checkbox" id="sGold">pokémon / coins</label><label><input type="checkbox" id="sOrb">pokémon / gems</label>
          <label><input type="checkbox" id="scanItems">items</label></div>
        <div class="row"><label>Good deal ≥ <input type="number" id="sMinDeal"> %</label>
          <label>Check above <input type="number" id="maxDeal"> %</label>
          <label title="fee when selling for gems (the game uses bands by value)">Gem fee <input type="number" id="gemFeePct"> %</label>
          <label><input type="checkbox" id="scanHistory">read the game's price table (real sales)</label>
          <label title="nicks of all your accounts, comma separated: your listings are not counted as competition (profiles that use the shared server are added automatically)">Meus nicks <input class="wide" type="text" id="myNicks" style="width:220px"></label>
          <label>Min comps <input type="number" id="minComps"></label>
          <label>Min sales <input type="number" id="minSales"></label>
          <label>Sales window <input type="number" id="salesWindowDays"> days</label>
          <label>Nota window ± <input type="number" step="0.05" id="notaWindow"></label>
          <label>Parked ×<input type="number" id="parkedFactor"></label>
          <label title="where the species price curve sits among its listings: 0.2 = cheaper 20% define value">Curve quantile <input type="number" step="0.05" id="fairQuantile"></label></div>
        <div class="row"><label><input type="checkbox" id="logAll">catalog all frame types</label>
          <label>ignore <input class="wide" type="text" id="ignoreTypes"></label></div>
        <div class="row"><label><input type="checkbox" id="useServer">shared database server</label>
          <label>URL <input class="wide" type="text" id="serverUrl" style="width:200px"></label>
          <label><input type="checkbox" id="scanWhenServerDown">scan on its own when the server is offline</label>
          <button id="reup" title="send this profile's local history to the server again">Re-upload local data</button></div>
        <div class="row"><button id="save" class="pri">Save</button><button id="wipe">Delete all stored data…</button></div>
        <p class="dim">Shared data lives in the local server's SQLite file (one for all profiles). Each profile also keeps a local cache (IndexedDB "pid-market") so it works while the server is offline; "Delete" only clears this profile's cache.</p>
      </div></div>
    </div>`;
    document.documentElement.appendChild(host);
    const $ = (id) => root.getElementById(id);
    const win = $('win');

    // ---------- geometry
    const place = () => {
      const w = Math.min(UI.w, innerWidth - 24), h = Math.min(UI.h, innerHeight - 24);
      const x = UI.x == null ? Math.round((innerWidth - w) / 2) : Math.min(Math.max(0, UI.x), innerWidth - 80);
      const y = UI.y == null ? Math.round((innerHeight - h) / 2) : Math.min(Math.max(0, UI.y), innerHeight - 40);
      Object.assign(win.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    };
    place();
    $('drag').addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const r = win.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = (ev) => { UI.x = ev.clientX - dx; UI.y = ev.clientY - dy; place(); };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); saveUI(); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
    new ResizeObserver(() => { if (!win.classList.contains('open')) return; const r = win.getBoundingClientRect(); UI.w = Math.round(r.width); UI.h = Math.round(r.height); saveUI(); }).observe(win);
    addEventListener('resize', place);

    const setOpen = (o) => { UI.open = o; if (o) UI.lastOpenAt = Date.now(); saveUI(); win.classList.toggle('open', o); if (o) { place(); renderAll(); } else updateBadge(); };
    PID.panel = { open: (tab) => { if (tab) setTab(tab); setOpen(true); } };
    $('fab').addEventListener('click', () => setOpen(!UI.open));
    $('x').addEventListener('click', () => setOpen(false));
    addEventListener('keydown', (e) => { if (e.altKey && e.code === 'KeyM') { e.preventDefault(); setOpen(!UI.open); } }, true);
    $('scan').addEventListener('click', () => { if (S.scan.running) PID.market.stop(); else PID.market.runScan(); });

    const setTab = (t) => { UI.tab = t; saveUI(); for (const b of root.querySelectorAll('nav button')) b.classList.toggle('on', b.dataset.tab === t); for (const p of root.querySelectorAll('.pane')) p.classList.toggle('on', p.id === 'p-' + t); renderAll(); };
    $('tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) setTab(b.dataset.tab); });

    for (const k of ['minDeal', 'maxPrice', 'minNota', 'search']) { $(k).value = UI[k]; $(k).addEventListener('input', () => { UI[k] = $(k).value; saveUI(); renderDeals(); }); }
    for (const k of ['shiny', 'buyable', 'hideParked', 'showSuspect']) { $(k).checked = UI[k]; $(k).addEventListener('change', () => { UI[k] = $(k).checked; saveUI(); renderDeals(); }); }
    for (const k of ['sort', 'moeda']) { $(k).value = UI[k]; $(k).addEventListener('change', () => { UI[k] = $(k).value; saveUI(); renderDeals(); }); }

    // ---------- settings
    function fillSettings() {
      const s = PID.settings;
      $('autoScan').checked = s.autoScan; $('intervalMin').value = s.intervalMin; $('delayMs').value = s.delayMs;
      $('sGold').checked = s.pokemonMoedas.includes('gold'); $('sOrb').checked = s.pokemonMoedas.includes('orb'); $('scanItems').checked = s.scanItems;
      $('sMinDeal').value = s.minDeal; $('scanHistory').checked = s.scanHistory; $('myNicks').value = s.myNicks || '';
      for (const k of ['gemFeePct', 'fairQuantile', 'maxDeal', 'minComps', 'minSales', 'salesWindowDays', 'notaWindow', 'parkedFactor']) $(k).value = s[k];
      $('useServer').checked = s.useServer; $('serverUrl').value = s.serverUrl; $('scanWhenServerDown').checked = s.scanWhenServerDown;
      $('logAll').checked = s.logAll; $('ignoreTypes').value = s.ignoreTypes.join(',');
    }
    fillSettings();
    $('save').addEventListener('click', () => {
      const n = (id, min, def) => Math.max(min, Number($(id).value) || def);
      PID.saveSettings({
        autoScan: $('autoScan').checked, intervalMin: n('intervalMin', 2, 7), delayMs: n('delayMs', 300, 450),
        pokemonMoedas: [$('sGold').checked && 'gold', $('sOrb').checked && 'orb'].filter(Boolean), scanItems: $('scanItems').checked,
        minDeal: n('sMinDeal', 0, 15), gemFeePct: $('gemFeePct').value === '' ? 15 : Math.max(0, Number($('gemFeePct').value)), scanHistory: $('scanHistory').checked, myNicks: $('myNicks').value, fairQuantile: Math.min(0.5, Math.max(0.05, Number($('fairQuantile').value) || 0.2)), maxDeal: n('maxDeal', 20, 60), minComps: n('minComps', 1, 5), minSales: n('minSales', 1, 3), salesWindowDays: n('salesWindowDays', 1, 14),
        notaWindow: n('notaWindow', 0, 0.35), parkedFactor: n('parkedFactor', 1.5, 5),
        useServer: $('useServer').checked, serverUrl: ($('serverUrl').value.trim() || PID.DEFAULTS.serverUrl), scanWhenServerDown: $('scanWhenServerDown').checked,
        logAll: $('logAll').checked, ignoreTypes: $('ignoreTypes').value.split(',').map((x) => x.trim()).filter(Boolean),
      });
      $('status').textContent = 'settings saved';
    });
    $('reup').addEventListener('click', async () => { $('status').textContent = 're-uploading…'; await PID.sync.resetAndReupload(); });
    $('wipe').addEventListener('click', async () => { if (confirm('Delete every stored listing, sale and snapshot?')) { await PID.market.wipe(); $('status').textContent = 'all data deleted'; } });

    // ---------- debug actions
    $('catClose').addEventListener('click', () => { $('catBox').hidden = true; });
    $('catCopy').addEventListener('click', async () => { const t = $('catSample').textContent; try { await navigator.clipboard.writeText(t); $('status').textContent = 'sample copied'; } catch { prompt('Copy this:', t); } });
    $('hist').addEventListener('click', async () => { $('status').textContent = 'reading the price table…'; $('status').textContent = 'price table: ' + await PID.market.runHistory(); });
    $('dl').addEventListener('click', () => U.download('pokeidle-protocol-log.json', JSON.stringify({ at: Date.now(), log: S.log, catalog: [...S.catalog.values()] }, null, 1)));
    $('exp').addEventListener('click', async () => U.download('pokeidle-market-db.json', JSON.stringify(await PID.market.exportAll())));
    $('copy').addEventListener('click', async () => {
      const r = [...S.open.values()].find((x) => x.kind === 'pokemon');
      const text = JSON.stringify(r?.row ?? null, null, 2);
      try { await navigator.clipboard.writeText(text); $('status').textContent = 'sample copied'; } catch { prompt('Copy this:', text); }
    });
    $('evcsv').addEventListener('click', async () => {
      await PID.market.flush();
      const evs = await PID.db.getAll('events');
      const head = ['ts', 'type', 'listing_id', 'kind', 'moeda', 'price', 'qty', 'old_price', 'speciesId', 'itemId', 'name', 'nota', 'level', 'potencia', 'quality', 'shiny', 'ivTotal', 'pokemonId', 'seller', 'listed_hours', 'resold'];
      const rows = evs.map((e) => [new Date(e.ts).toISOString(), e.type, e.id, e.kind, e.moeda, e.price, e.qty, e.old ?? '', e.f?.sp ?? '', e.f?.itemId ?? '', e.f?.nome ?? '', e.f?.nota ?? '', e.f?.lv ?? '', e.f?.pot ?? '', e.f?.q ?? '', e.f?.shiny ?? '', e.f?.ivt ?? '', e.f?.pid ?? '', e.seller ?? '', e.listedMs ? (e.listedMs / 3600000).toFixed(1) : '', e.resold ? 1 : '']);
      U.download('pokeidle-events.csv', [head, ...rows].map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
    });
    $('csv').addEventListener('click', () => {
      const head = ['id', 'name', 'speciesId', 'shiny', 'nota', 'level', 'potencia', 'quality', 'moeda', 'price', 'fair', 'basis', 'deal_pct', 'cheapest_better_id', 'comps', 'sales_n', 'sales_median', 'confidence', 'seller'];
      const rows = view.map(({ r, v, discount }) => [r.id, r.f.nome, r.f.sp, r.f.shiny, r.f.nota, r.f.lv, r.f.pot, r.f.q, r.moeda, r.price, v.fair ?? '', v.basis ?? '', discount != null ? Math.round(discount * 100) : '', v.askId ?? '', v.groupN, v.sales?.n ?? 0, v.sales?.median ?? '', v.conf, r.seller]);
      U.download('pokeidle-deals.csv', [head, ...rows].map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
    });

    root.addEventListener('click', (e) => {
      const st = e.target.closest('tr[data-stone]');
      if (st) { const id = Number(st.dataset.stone); stoneOpen.has(id) ? stoneOpen.delete(id) : stoneOpen.add(id); renderStones(); return; }
      const tr = e.target.closest('tr.r');
      if (tr) { const id = tr.dataset.id; expanded.has(id) ? expanded.delete(id) : expanded.add(id); renderDeals(); return; }
      const c = e.target.closest('tr[data-cat]');
      if (c) {
        const it = S.catalog.get(c.dataset.cat);
        $('catBox').hidden = false;
        $('catTitle').textContent = c.dataset.cat + (it?.samples?.length ? ` · ${it.samples.length} sample(s)` : '');
        $('catSample').textContent = it?.samples?.length ? it.samples.join('\n\n────────\n\n') : '(only counted: this type is in Settings → ignore)';
        $('catBox').scrollIntoView({ block: 'nearest' });
      }
      if (c) { const it = S.catalog.get(c.dataset.cat); const pre = $('catSample'); pre.hidden = false; pre.textContent = it?.samples?.length ? it.samples.join('\n\n────────\n\n') : '(no samples kept for this type; untick it in "ignore")'; }
    });

    // ---------- deals
    const minDeal = () => (UI.minDeal === '' ? PID.settings.minDeal : Number(UI.minDeal));
    function pass(d) {
      const { r, v } = d;
      if (UI.moeda && r.moeda !== UI.moeda) return false;
      if (UI.hideParked && d.parked) return false;
      if (!UI.showSuspect && d.suspect) return false;
      if (d.discount == null || d.discount * 100 < minDeal()) return false;
      if (UI.maxPrice !== '' && r.price > Number(String(UI.maxPrice).replace(/[,._\s]/g, '').replace(/k$/i, '000').replace(/m$/i, '000000'))) return false;
      if (UI.minNota !== '' && (r.f.nota ?? 0) < Number(UI.minNota)) return false;
      if (UI.shiny && !r.f.shiny) return false;
      if (UI.buyable && r.compravelEm && r.compravelEm > Date.now()) return false;
      if (UI.search && !String(r.f.nome || '').toLowerCase().includes(UI.search.toLowerCase())) return false;
      return v != null;
    }
    const by = (f, desc = true) => (a, b) => { const x = f(a), y = f(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return desc ? y - x : x - y; };
    const SORTS = { discount: by((d) => d.discount), price: by((d) => d.r.price, false), nota: by((d) => d.r.f.nota), new: by((d) => d.r.firstSeen) };
    const eta = (t) => { if (!t) return '–'; const s = Math.ceil((t - Date.now()) / 1000); return s <= 0 ? 'now' : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

    function otherFair(r, d) {
      if (d && d._other !== undefined) return d._other; // deal objects are rebuilt when their group changes
      const om = r.moeda === 'gold' ? 'orb' : 'gold';
      const vb = PID.val.valueBoth(r.f, r.id)[om];
      const out = vb.fair != null ? U.money(vb.fair, om) : vb.conv != null ? '≈' + U.money(vb.conv, om) : '–';
      if (d) d._other = out;
      return out;
    }
    function detail({ r, v }) {
      const sales = v.sales;
      const ref = S.open.get(v.askId);
      return `<tr class="det"><td colspan="12">
        <div><b>#${esc(r.id)}</b> · ${esc(r.f.nome)} (species ${esc(r.f.sp)}) · Lv ${r.f.lv ?? '?'} · P${r.f.pot ?? '?'} · Q ${r.f.q ?? '?'} · IV ${r.f.ivt ?? '?'}/192 · nota ${r.f.nota ?? '?'} · seller ${esc(r.seller)} · listed ${U.ago(r.criadoEm || r.firstSeen)}</div>
        <div>Fair <b>${U.money(v.fair, r.moeda)}</b> (${esc(v.basis || 'n/a')})${v.near ? ` · similar asks ${U.money(v.near.p25, r.moeda)}–${U.money(v.near.p75, r.moeda)}` : ''} · to sell one like it, list at <span class="list">${U.money(v.list, r.moeda)}</span>.
          ${ref ? `Cheapest equal-or-better: <b>#${esc(ref.id)}</b> ${esc(ref.f.nome)} nota ${ref.f.nota} Lv ${ref.f.lv} at ${U.money(ref.price, r.moeda)}.` : 'Nothing equal or better listed at a realistic price.'}
          ${v.similarFrom != null ? ` Slightly worse ones from ${U.money(v.similarFrom, r.moeda)}.` : ''}</div>
        <div>${sales ? `Inferred sales (nota ±${PID.settings.notaWindow}, ${PID.settings.salesWindowDays}d): ${sales.n} · median ${U.money(sales.median, r.moeda)} · ${U.money(sales.min, r.moeda)}–${U.money(sales.max, r.moeda)}${sales.trend != null ? ` · trend ${sales.trend >= 0 ? '+' : ''}${Math.round(sales.trend * 100)}%` : ''}` : 'No inferred sales yet for this group.'}
          · ${v.groupN} other listings, ${v.nBetter} equal or better · parked above ${U.money(v.parkedCap, r.moeda)}</div>
        <pre>${esc(JSON.stringify(r.row, null, 1))}</pre></td></tr>`;
    }

    // The "Fair other" column needs a second valuation per row: fill it after the table is drawn, in
    // ~15 ms slices, so a render never blocks (cached on the deal object afterwards).
    let otherJob = 0;
    function fillOther(rows) {
      const job = ++otherJob;
      const todo = rows.filter((d) => d._other === undefined);
      let i = 0;
      const step = () => {
        if (job !== otherJob || !UI.open || UI.tab !== 'deals') return;
        const t0 = performance.now();
        while (i < todo.length && performance.now() - t0 < 15) {
          const d = todo[i++];
          const cell = root.querySelector(`td[data-other="${d.r.id}"]`);
          const html = otherFair(d.r, d);
          if (cell) cell.innerHTML = html;
        }
        if (i < todo.length) setTimeout(step, 0);
      };
      if (todo.length) setTimeout(step, 0);
    }
    let dealRows = 100; // the list is sorted best-first; drawing hundreds of rows costs tens of ms per render
    function renderDeals() {
      if (!UI.open || UI.tab !== 'deals') return;
      const all = PID.val.deals();
      view = all.filter(pass).sort(SORTS[UI.sort] || SORTS.discount);
      const shown = view.slice(0, dealRows);
      $('rows').innerHTML = shown.map((d) => {
        const { r, v, discount } = d, key = String(r.id);
        const cls = discount >= 0.3 ? 'g1' : discount >= minDeal() / 100 ? 'g2' : discount < 0 ? 'bad' : '';
        return `<tr class="r" data-id="${esc(key)}">
          <td class="l name">${esc(r.f.nome)}${r.f.shiny ? ' ✨' : ''}${d.parked ? ' <span class="chip">parked</span>' : ''}</td>
          <td>${r.f.nota ?? '–'}</td><td class="dim">${r.f.lv ?? '–'}</td><td class="dim">${r.f.pot ?? '–'}</td>
          <td><b>${U.money(r.price, r.moeda)}</b></td><td>${U.money(v.fair, r.moeda)}</td>
          <td>${d.suspect ? '<span class="chip" title="discount too large to trust: check it">check</span>' : ''}<span class="pill ${d.suspect ? '' : cls}">${discount == null ? '–' : (discount >= 0 ? '−' : '+') + Math.abs(Math.round(discount * 100)) + '%'}</span></td>
          <td class="dim" data-other="${esc(key)}">${d._other !== undefined ? d._other : '…'}</td>
          <td class="dim">${v.groupN}</td><td class="dim">${v.sales?.n ?? 0}</td>
          <td class="l"><span class="chip c-${v.conf}">${v.conf}</span></td><td>${eta(r.compravelEm)}</td></tr>` + (expanded.has(key) ? detail(d) : '');
      }).join('');
      fillOther(shown);
      $('more').hidden = view.length <= dealRows;
      $('more').textContent = `Show more (${dealRows} of ${view.length})`;
      const empty = $('empty');
      empty.hidden = view.length > 0;
      empty.textContent = S.open.size === 0
        ? 'No listings yet. The first scan starts ~6 s after the game connects (or open the market in the game).'
        : `${all.length} Pokémon listings valued, none ≥ ${minDeal()}% below fair with these filters.`;
    }

    // ---------- items
    function renderItems() {
      if (!UI.open || UI.tab !== 'items') return;
      const ids = new Set([...S.medias.keys(), ...Object.keys(S.resumo).map(Number)]);
      const rows = [...ids].map((id) => {
        const g = PID.val.itemValue(id, 'gold'), o = PID.val.itemValue(id, 'orb');
        const it = PID.val.index().itemsOpen.get(id);
        const best = (it ? [...it.gold, ...it.orb] : []).map((r) => PID.val.itemDeal(r)).filter((d) => d.discount != null).sort((a, b) => b.discount - a.discount)[0];
        return { id, name: S.items.get(id)?.nome ?? '#' + id, g, o, best };
      }).sort((a, b) => (b.g.soldUnits7d ?? 0) - (a.g.soldUnits7d ?? 0));
      $('itemRows').innerHTML = rows.map(({ id, name, g, o, best }) => `<tr>
        <td class="l">${esc(name)} <span class="dim">#${id}</span></td>
        <td>${U.money(g.minAsk, 'gold')}</td><td>${U.money(g.fair, 'gold')}</td><td class="dim">${g.soldUnits7d ?? '–'}</td>
        <td>${U.money(o.minAsk, 'orb')}</td><td>${U.money(o.fair, 'orb')}</td><td class="dim">${o.soldUnits7d ?? '–'}</td>
        <td class="dim">${g.fair && o.fair ? U.short(g.fair / o.fair) : '–'}</td>
        <td class="${best && best.discount * 100 >= PID.settings.minDeal ? 'g1' : best && best.discount < 0 ? 'dim' : ''}">${best ? (best.discount >= 0 ? '-' : '+') + Math.abs(Math.round(best.discount * 100)) + '% ' + U.icon(best.r.moeda) : '–'}</td>
        <td class="dim">${g.listings + o.listings}</td></tr>`).join('');
      $('itemEmpty').hidden = rows.length > 0;
      $('itemEmpty').textContent = 'No item data yet (waits for the first scan or for you to open the Itens tab).';
    }

    // ---------- stones
    const stoneOpen = new Set();
    function stoneDetail(q) {
      const mine = PID.myNicks();
      const book = (PID.val.index().itemsOpen.get(q.itemId)?.gold || []).slice(0, 25);
      let cum = 0;
      const bookRows = book.map((r) => {
        const own = mine.has(String(r.seller ?? '').toLowerCase());
        if (!own) cum += r.qtd || 1;
        const intr = !own && q.ref != null && r.price < 0.8 * q.ref, wall = r.id === q.wallId;
        return `<tr><td class="l">${own ? '<span class="chip c-ok">você</span>' : intr ? '<span class="chip c-low">intruso</span>' : wall ? '<span class="chip c-high">muro</span>' : ''}</td><td>${U.exact(r.price, 'gold')}</td><td>${r.qtd}</td><td class="dim">${cum}</td><td class="l dim">${esc(r.seller ?? '')}</td></tr>`;
      }).join('');
      const m0 = q.ref;
      const saleRows = (q.recent || []).map((e) => {
        const intr = q.saleIntruders?.includes(e);
        return `<tr><td class="l">${intr ? '<span class="chip c-low">intruso</span>' : ''}</td><td>${U.exact(e.price, 'gold')}</td><td>${e.qty}</td><td class="dim">${U.ago(e.ts)}</td><td class="l dim">${esc(e.seller ?? '')} → ${esc(e.buyer ?? '')}</td></tr>`;
      }).join('');
      void m0;
      return `<tr class="det"><td colspan="10"><div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
        <div><b>Livro de ofertas (coins, mais barato primeiro)</b><table><thead><tr><th class="l"></th><th>Preço/un</th><th>Qtd</th><th>Acumulado</th><th class="l">Vendedor</th></tr></thead><tbody>${bookRows || '<tr><td colspan="5" class="dim">sem anúncios</td></tr>'}</tbody></table></div>
        <div><b>Vendas reais recentes</b><table><thead><tr><th class="l"></th><th>Preço/un</th><th>Qtd</th><th>Quando</th><th class="l">Vendedor → comprador</th></tr></thead><tbody>${saleRows || '<tr><td colspan="5" class="dim">sem vendas</td></tr>'}</tbody></table></div></div>
        <p>${q.mode === 'wall' ? `Anunciar <b>1 coin abaixo do muro</b> (${U.exact(q.wall, 'gold')}): você fica na frente da fila de quem vende de verdade.` : q.mode === 'sales' ? `O muro (${q.wall != null ? U.exact(q.wall, 'gold') : 'nenhum'}) está muito acima das vendas: anunciar <b>no preço de venda</b> (${U.exact(q.ref, 'gold')}), porque os anúncios caros não vendem.` : 'Sem dados suficientes.'}
        ${q.units24h ? ` O mercado absorveu <b>${q.units24h}</b> unidades em 24h: lotes muito maiores que isso podem demorar.` : ''}</p></td></tr>`;
    }
    function renderStones() {
      if (!UI.open || UI.tab !== 'stones') return;
      const qs = PID.val.stoneQuotes();
      $('stoneInfo').textContent = `${qs.length} pedras · taxa do mercado ${PID.settings.goldFeePct}% · preços por unidade, em coins`;
      $('stoneRows').innerHTML = qs.map((q) => `<tr class="r" data-stone="${q.itemId}">
        <td class="l name">${esc(q.name)}</td>
        <td>${q.units24h ?? 0} <span class="dim">(${q.lots24h ?? 0})</span></td>
        <td>${U.exact(q.ref, 'gold')}</td><td>${U.exact(q.wall, 'gold')}</td>
        <td class="dim">${q.bookIntruders?.length ? `${q.bookIntruders.length} · ${q.intruderUnits} un` : '–'}</td>
        <td>${U.exact(q.fair, 'gold')}</td>
        <td><span class="list">${q.list != null ? U.exact(q.list, 'gold') : '–'}</span> <span class="dim">${q.mode === 'wall' ? 'muro−1' : q.mode === 'sales' ? 'venda' : ''}</span></td>
        <td>${U.exact(q.receive, 'gold')}</td><td class="dim">${q.bookUnits} un</td>
        <td class="l"><span class="chip c-${q.conf}">${q.conf}</span></td></tr>` + (stoneOpen.has(q.itemId) ? stoneDetail(q) : '')).join('');
      $('stoneEmpty').hidden = qs.length > 0;
      $('stoneEmpty').textContent = 'Sem dados de pedras ainda: aparecem depois do primeiro scan de itens.';
    }

    // ---------- coins -> gems
    $('swapBudget').addEventListener('input', () => renderSwap());
    $('more').addEventListener('click', () => { dealRows += 100; renderDeals(); });
    function renderSwap() {
      if (!UI.open || UI.tab !== 'swap') return;
      const bal = PID.balance();
      const typed = String($('swapBudget').value || '').toLowerCase().replace(/[\s.,_]/g, '').replace(/k$/, '000').replace(/m$/, '000000').replace(/b$/, '000000000');
      const budget = typed ? Number(typed) : bal?.gold ?? null;
      const { rate, options } = PID.val.swapOptions(budget);
      const tot = options.slice(0, 3).reduce((a, o) => a + o.gems, 0);
      $('swapInfo').innerHTML = `Wallet ${bal ? U.money(bal.gold, 'gold') + (bal.live ? '' : ` <span class="dim">(${U.ago(bal.at)})</span>`) : '<span class="dim">open the market to read it</span>'} · market rate ${U.money(rate, 'gold')} per ${U.icon('orb')}`;
      $('swapRows').innerHTML = options.slice(0, 40).map((o, i) => `<tr>
        <td class="l name">${i < 3 && o.vsRate < 0 ? '⭐ ' : ''}${esc(o.name)}</td>
        <td>${U.money(o.buy, 'gold')}</td><td>${U.money(o.sell, 'orb')}</td><td>${U.money(o.net, 'orb')}</td>
        <td><b>${U.money(o.coinsPerGem, 'gold')}</b></td>
        <td><span class="pill ${o.vsRate <= -0.1 ? 'g1' : o.vsRate <= 0 ? 'g2' : 'bad'}">${o.vsRate <= 0 ? '−' : '+'}${Math.abs(Math.round(o.vsRate * 100))}%</span></td>
        <td class="dim">${o.gemSold7d ?? '–'}</td>
        <td>${o.units ? `${o.units}× · ${U.money(o.spent, 'gold')}` : '<span class="dim">over budget</span>'}</td>
        <td>${o.units ? U.money(o.gems, 'orb') : '–'}</td></tr>`).join('');
      $('swapEmpty').hidden = options.length > 0;
      $('swapEmpty').textContent = 'No item data yet: it fills after the first scan (items need coin listings and gem sales).';
      void tot;
    }

    // ---------- sales log
    const EV = { sale: 'sold (real)', gone: 'sold?', partial: 'partial sale', expired: 'expired', cancelled: 'cancelled', relist: 'relisted', reappeared: 'reappeared', edit: 'price edit' };
    $('evFilter').addEventListener('change', () => renderSales());
    $('evSearch').addEventListener('input', () => renderSales());
    const dateFmt = new Intl.DateTimeFormat(undefined, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const fmtDate = (ts) => dateFmt.format(ts);
    function renderSales() {
      if (!UI.open || UI.tab !== 'sales') return;
      const fl = $('evFilter').value, q = $('evSearch').value.trim().toLowerCase();
      const evs = [];
      for (let i = S.events.length - 1; i >= 0 && evs.length < 200; i--) {
        const e = S.events[i];
        if (fl === 'sale' && e.type !== 'sale') continue;
        if (fl === 'inferred' && e.type !== 'gone' && e.type !== 'partial') continue;
        if (q && !String(e.f?.nome ?? S.items.get(e.f?.itemId)?.nome ?? '').toLowerCase().includes(q)) continue;
        evs.push(e);
      }
      const c = {}; for (const e of S.events) c[e.type] = (c[e.type] || 0) + 1;
      $('salesInfo').textContent = `last 30 days in memory: ${Object.entries(c).map(([k, n]) => `${EV[k] || k} ${n}`).join(' · ') || 'nothing yet'} · stored: ${S.stats.storedEvents} events, ${S.stats.storedListings} listings`;
      $('salesRows').innerHTML = evs.map((e) => `<tr>
        <td class="l dim">${fmtDate(e.ts)}</td>
        <td class="l ${e.type === 'gone' || e.type === 'partial' ? 'g2' : 'dim'}">${EV[e.type] || e.type}${e.resold ? ' (resold)' : ''}</td>
        <td class="l">${esc(e.f?.nome ?? (S.items.get(e.f?.itemId)?.nome || '#' + e.f?.itemId))}${e.f?.shiny ? ' ✨' : ''}</td>
        <td>${e.f?.nota ?? '–'}</td><td class="dim">${e.f?.lv ?? '–'}</td>
        <td>${e.type === 'edit' ? U.short(e.old) + ' → ' + U.money(e.price, e.moeda) : U.money(e.price, e.moeda) + (e.qty > 1 ? ' ×' + e.qty : '')}</td>
        <td class="l dim">${esc(e.seller ?? '')}${e.buyer ? ' → ' + esc(e.buyer) : ''}</td><td class="dim">${e.listedMs ? (e.listedMs / 3600000).toFixed(1) + ' h' : '–'}</td></tr>`).join('');
    }

    // ---------- debug
    function renderDebug() {
      if (!UI.open || UI.tab !== 'debug') return;
      const r = PID.val.rate(), s = S.scan;
      $('dbg').innerHTML = [
        ['Socket', !S.sock ? 'waiting for the game' : S.helloAt ? `open, hello ${U.ago(S.helloAt)}` : 'open, no hello yet'],
        ['Shared DB', (() => { const y = PID.syncState; return !PID.settings.useServer ? 'disabled' : y.connected ? `connected ${PID.settings.serverUrl} · seq ${y.seq}${y.counts ? ` · ${y.counts.listings} listings, ${y.counts.events} events` : ''}` : `offline (${y.lastError || 'not contacted yet'}) · ${y.outbox} batches queued`; })()],
        ['Scanner lease', (() => { const y = PID.syncState; return y.lease.granted ? 'this profile scans' : y.lease.nick ? `held by ${y.lease.nick}` : 'free'; })() + ` · profile id ${PID.syncState.client}${S.nick ? ' (' + S.nick + ')' : ''}`],
        ['Local cache', S.stats.dbOk === false ? 'IndexedDB unavailable: memory only' : `${S.stats.storedListings} listings, ${S.stats.storedEvents} events stored`],
        ['Open listings', `${S.open.size} (${[...S.open.values()].filter((x) => x.kind === 'item').length} items)`],
        ['Price curve', (() => { const m = PID.val.model(); const f = (k) => m.slope[k] ? `×${Math.exp(m.slope[k].b * 0.1).toFixed(2)} per +0.1 nota, ×${Math.exp(m.slope[k].c * Math.log(2)).toFixed(2)} per 2× level (${m.slope[k].n} pts)` : '–'; return `coins ${f('gold')} · gems ${f('orb')} · ${m.a.size} species fitted`; })()],
        ['Gold per gem', `${U.short(r.value)} ${r.live ? `(live, ${r.n} items, range ${U.short(r.min)}–${U.short(r.max)})` : '(fallback, no item averages yet)'}`],
        ['Last scan', s.running ? 'running: ' + s.progress : `${U.ago(s.lastEnd)}${s.lastEnd ? ` · took ${Math.round((s.lastEnd - s.lastStart) / 1000)} s` : ''}`],
        ['Result', s.lastResult ? Object.entries(s.lastResult).map(([k, v]) => `${k}: ${v}`).join(' · ') : '–'],
        ['Last error', s.lastError || '–'],
        ['Auctions seen', String(S.auctions.size)],
        ['Real sales (price table)', `${S.events.filter((e) => e.type === 'sale').length} in the last 30 days${S.stats.lastHistory ? ' · last new ' + U.ago(S.stats.lastHistory) : ''}`],
      ].map(([k, v]) => `<span class="dim">${k}</span><span>${esc(v)}</span>`).join('');
      $('cat').innerHTML = [...S.catalog.values()].sort((a, b) => b.count - a.count).map((c) => `<tr data-cat="${esc(c.key)}" style="cursor:pointer"><td class="l">${esc(c.key)}${c.samples.length ? '' : ' <span class="dim">(count only)</span>'}</td><td>${c.count}</td><td class="dim">${U.ago(c.lastAt)}</td></tr>`).join('');
    }

    // Counted once per finished deals list (the list object changes only when a refresh finishes).
    let badgeList = null, badgeN = 0, badgeOpenAt = 0;
    function updateBadge() {
      const list = PID.val.deals();
      if (list !== badgeList || badgeOpenAt !== UI.lastOpenAt) {
        const min = PID.settings.minDeal / 100;
        badgeN = 0;
        for (const d of list) if (d.discount != null && d.discount >= min && !d.parked && !d.suspect && d.r.firstSeen > UI.lastOpenAt) badgeN++;
        badgeList = list; badgeOpenAt = UI.lastOpenAt;
      }
      const b = $('badge'), hide = !badgeN || UI.open, txt = badgeN > 99 ? '99+' : String(badgeN);
      if (b.hidden !== hide) b.hidden = hide;
      if (b.textContent !== txt) b.textContent = txt;
    }

    function renderStatus() {
      const s = S.scan;
      const sock = !S.sock ? 'socket: waiting' : S.helloAt ? 'socket ✓' : 'socket: no hello';
      const y = PID.syncState;
      const db = !PID.settings.useServer ? 'local DB only' : !y.connected ? '⚠ shared DB offline' + (y.outbox ? ` (${y.outbox} queued)` : '') : y.uploading ? 'uploading ' + y.uploading : y.lease.granted ? 'shared DB ✓ · scanner: this profile' : `shared DB ✓ · scanner: ${y.lease.nick || 'none'}`;
      $('status').textContent = [sock, db, s.running ? 'scanning ' + s.progress : 'last scan ' + U.ago(s.lastEnd), `${S.open.size} listings`, s.lastError ? '⚠ ' + s.lastError : ''].filter(Boolean).join(' · ');
      $('scan').textContent = s.running ? 'Stop' : 'Scan now';
    }
    function renderAll() { renderStatus(); renderDeals(); renderItems(); renderStones(); renderSwap(); renderSales(); renderDebug(); }
    // UI listener: skipped while the tab is hidden. With the panel closed it only refreshes the $ badge,
    // which reads the last finished deals (never blocks; the refresh runs in the background).
    PID.subscribe(() => { if (UI.open) renderAll(); else updateBadge(); }, { label: () => (UI.open ? `panel: ${UI.tab} tab` : 'panel: $ badge'), ui: true });
    setInterval(() => { if (UI.open && !document.hidden) { renderStatus(); renderDebug(); } }, 2000);
    setTab(UI.tab);
    if (UI.open) setOpen(true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true }); else mount();
})();
