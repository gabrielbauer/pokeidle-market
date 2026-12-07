// Puts the valuation inside the game's own UI:
//  - Pokémon detail (#ficha): a value chip under the nota and a "Valor de mercado" card with big
//    fair-value / suggested-price tiles in coins and gems;
//  - "Novo anúncio" dialog (#cm-preco): suggested price in coins and gems, one click fills the form;
//  - market cards (.cm-card, listing id in [data-fav]): deal badge.
(function () {
  'use strict';
  const PID = globalThis[Symbol.for('pid')];
  const U = PID.util, S = PID.state, esc = U.esc;
  const ico = (m, px = 16) => U.icon(m, px);
  const money = (n, m, px) => U.money(n, m, px);
  const FEE_GOLD = 0.15;

  const CSS = `
  .pid-why{position:fixed;z-index:2147483000;pointer-events:auto;width:380px;box-sizing:border-box;max-height:86vh;display:flex;flex-direction:column;border-radius:12px;border:2px solid #a77be8;background:linear-gradient(#3d2547,#2a1820);color:#f3e3d3;box-shadow:0 0 0 2px #24121a,0 12px 32px #000c;font:13px/1.45 system-ui,"Segoe UI",sans-serif}
  .pid-why.min{max-height:none;width:auto}
  .pid-why .wh{display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:2px solid #5c3540;cursor:default}
  .pid-why .wh b{flex:1;font-size:13px;font-weight:900;letter-spacing:1px;text-transform:uppercase;color:#f6e7d7}
  .pid-why .wh button{background:#2a1820;color:#f3e3d3;border:2px solid #6b4350;border-radius:7px;padding:2px 8px;cursor:pointer;font:700 12px inherit}
  .pid-why .wh button.on{border-color:#a77be8;background:#3d2547}
  .pid-why .wb{overflow:auto;padding:10px 12px 12px}
  .pid-why.min .wb{display:none}
  .pid-why h5{margin:12px 0 4px;font-size:11px;font-weight:900;letter-spacing:.8px;text-transform:uppercase;color:#d9c4ff}
  .pid-why h5:first-child{margin-top:0}
  .pid-why p{margin:3px 0}
  .pid-why .big{font-size:22px;font-weight:900;color:#fff}
  .pid-why .muted{opacity:.7}
  .pid-why .ok{color:#5fe07d;font-weight:800}.pid-why .warn{color:#f2c14e;font-weight:800}.pid-why .bad{color:#ff7b72;font-weight:800}
  .pid-why table{width:100%;border-collapse:collapse;font-size:12px;margin-top:4px}
  .pid-why th{font-size:10px;text-transform:uppercase;letter-spacing:.5px;opacity:.7;text-align:right;padding:2px 4px;font-weight:800}
  .pid-why td{text-align:right;padding:3px 4px;border-top:1px solid #ffffff14;white-space:nowrap}
  .pid-why th:first-child,.pid-why td:first-child{text-align:left}
  .pid-why .bar{display:inline-block;height:6px;border-radius:3px;background:#a77be8;vertical-align:middle}
  .pid-why .step{display:flex;gap:8px;align-items:flex-start;margin:4px 0}
  .pid-why .step i{flex:none;width:20px;height:20px;border-radius:50%;background:#5a3fa0;color:#fff;font:900 11px/20px inherit;text-align:center;font-style:normal}
  .pid-why .step.used i{background:#2e7d3f}.pid-why .step.skip{opacity:.55}
  .pid-why img{width:13px!important;height:13px!important;vertical-align:-2px}
  .pid-why-open{margin-left:10px;padding:2px 9px;border-radius:7px;border:2px solid #a77be8;background:#3d2547;color:#fff;font:800 11px inherit;cursor:pointer;vertical-align:1px}
  .pid-why-open:hover{filter:brightness(1.2)}
  .pid-why .box{margin:6px 0;padding:7px 9px;border-radius:8px;background:#00000030;border:1px solid #ffffff14}
  .pidv{font-family:inherit}
  .pidv .pv-tiles{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:8px 0 10px}
  .pidv .pv-tile{border-radius:10px;padding:10px 12px;background:linear-gradient(#3b2230,#2a1820);border:2px solid #6b4350;box-shadow:inset 0 1px 0 #ffffff14}
  .pidv .pv-tile.gold{border-color:#c79a2b}.pidv .pv-tile.orb{border-color:#d0569b}
  .pidv .pv-lbl{font-size:11px;font-weight:800;letter-spacing:1px;text-transform:uppercase;opacity:.75}
  .pidv .pv-big{font-size:28px;font-weight:900;line-height:1.15;margin:2px 0;color:#fff;text-shadow:0 2px 0 #0007}
  .pidv .pv-big img{width:24px!important;height:24px!important;vertical-align:-3px!important}
  .pidv .pv-sub{font-size:12px;opacity:.85}
  .pidv .pv-list{margin-top:6px;padding:5px 8px;border-radius:7px;background:#5a3fa033;border:1px solid #a77be8;font-weight:800;font-size:14px}
  .pidv .pv-list small{font-weight:600;opacity:.8;font-size:11px}
  .pidv details{margin-top:6px}
  .pidv summary{cursor:pointer;font-weight:700;opacity:.85;font-size:12px}
  .pidv table{width:100%;border-collapse:collapse;margin-top:4px;font-size:12px}
  .pidv th,.pidv td{padding:4px 6px;text-align:right;border-bottom:1px solid rgba(255,255,255,.08);white-space:nowrap}
  .pidv th:first-child,.pidv td:first-child{text-align:left;opacity:.8;font-weight:600}
  .pidv .tag,.pid-chip .tag{display:inline-block;padding:0 6px;border-radius:5px;font-size:10px;font-weight:800;vertical-align:3px;margin-left:5px;color:#fff;text-transform:uppercase}
  .tag.t-high{background:#2e7d3f}.tag.t-ok{background:#5a3fa0}.tag.t-low{background:#8a6514}.tag.t-none{background:#5c3a45}.tag.t-conv{background:#8250df}
  .pidv .good{color:#5fe07d;font-weight:800}.pidv .bad{color:#ff7b72;font-weight:800}
  .pidv .note{margin:6px 0 0;opacity:.65;font-size:11px}
  .pidv .listed{margin:6px 0;padding:7px 10px;border-radius:8px;background:#1f5a2e44;border:1px solid #3fbf5f;font-weight:700}
  .pid-chip{margin-top:6px;display:flex;gap:6px;justify-content:center;flex-wrap:wrap}
  .pid-chip span.v{padding:3px 9px;border-radius:8px;background:#1d1016cc;border:2px solid #a77be8;font-weight:900;font-size:15px;color:#fff}
  .pid-badge{display:block;margin:5px 0 0;padding:3px 6px;border-radius:7px;font:800 12px/1.35 inherit;text-align:center;color:#fff;background:#5c3a45;border:1px solid #ffffff22}
  .pid-badge.good{background:linear-gradient(#2f9e4b,#1f6f34);border-color:#7cf09a}.pid-badge.fair{background:#7a5a12}.pid-badge.bad{background:#8a2a2a}
  .pid-badge small{display:block;font-weight:600;font-size:11px;opacity:.95}
  .pid-badge img{width:13px!important;height:13px!important}
  .cm-card.pid-deal{outline:3px solid #3fbf5f;outline-offset:-3px;box-shadow:0 0 14px #3fbf5f66}
  .pid-swap{display:flex;align-items:center;justify-content:flex-end;gap:6px;margin-top:5px;padding:3px 8px;border-radius:8px;font-weight:800;font-size:12px;line-height:1.2;white-space:nowrap;color:#fff;background:#3b2230;border:2px solid #6b4350}
  .pid-swap b{font-size:14px;font-weight:900}
  .pid-swap .rk{padding:0 6px;border-radius:5px;background:#00000055;font-size:11px}
  .pid-swap .vs{padding:0 6px;border-radius:5px;font-size:11px}
  .pid-swap.good{background:linear-gradient(#2f9e4b,#1f6f34);border-color:#7cf09a}
  .pid-swap.mid{border-color:#c79a2b}.pid-swap.mid .vs{background:#7a5a12}
  .pid-swap.bad .vs{background:#8a2a2a}.pid-swap.good .vs{background:#00000040}
  .pid-swap img{width:15px!important;height:15px!important;vertical-align:-3px;margin:0 1px}
  .pid-swapcard{margin:0 0 10px;padding:12px 14px;border-radius:12px;border:2px solid #a77be8;background:linear-gradient(#3d2547,#2a1830);color:#f3e3d3;font-size:13px}
  .pid-swapcard h4{margin:0 0 4px;font-size:14px;font-weight:900;letter-spacing:1px;text-transform:uppercase;color:#f6e7d7}
  .pid-swapcard .sub{opacity:.8;font-size:12px;margin-bottom:8px}
  .pid-swapcard table{width:100%;border-collapse:collapse}
  .pid-swapcard th{font-size:10px;text-transform:uppercase;letter-spacing:.6px;opacity:.75;text-align:right;padding:3px 6px;font-weight:800}
  .pid-swapcard td{text-align:right;padding:5px 5px;border-top:1px solid #ffffff14;white-space:nowrap}
  .pid-swapcard td:first-child{white-space:normal}
  .pid-swapcard th:first-child,.pid-swapcard td:first-child{text-align:left}
  .pid-swapcard td.big{font-size:16px;font-weight:900;color:#fff}
  .pid-swapcard .g{color:#5fe07d;font-weight:800}.pid-swapcard .y{color:#f2c14e;font-weight:800}.pid-swapcard .r{color:#ff7b72;font-weight:800}
  .pid-swapcard img{width:15px!important;height:15px!important;vertical-align:-3px}
  .pid-swapcard .plan{font-size:11px;font-weight:600;opacity:.75;margin-top:1px}
  .pid-swapcard td{vertical-align:middle}
  .pid-swapcard .foot{margin-top:6px;font-size:11px;opacity:.65}
  .cmi-linha.pid-best{box-shadow:inset 0 0 0 2px #3fbf5f}
  .pid-sug{margin:8px 0;padding:8px 10px;border-radius:10px;border:2px solid #a77be8;background:#2a1830}
  .pid-sug .t{font-weight:800;font-size:12px;letter-spacing:.6px;text-transform:uppercase;opacity:.85;margin-bottom:6px}
  .pid-sug .bts{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .pid-sug button{cursor:pointer;border-radius:8px;border:2px solid #6b4350;background:#3b2230;color:#fff;padding:6px 8px;text-align:left;font:inherit}
  .pid-sug button:hover{border-color:#c9a3ff}
  .pid-sug button b{display:block;font-size:18px;font-weight:900}
  .pid-sug button small{display:block;opacity:.8;font-size:11px}
  .pid-sug .n{font-size:11px;opacity:.7;margin-top:6px}`;

  // ---------------------------------------------------------------- ficha parse
  const digits = (s) => { const m = String(s ?? '').replace(/[.\s]/g, '').match(/\d+/); return m ? Number(m[0]) : null; };
  function parseFicha(modal) {
    const out = { title: modal.querySelector('#ficha-titulo')?.textContent.trim() || null };
    for (const p of modal.querySelectorAll('.fi-placa')) {
      const v = p.querySelector('b')?.textContent.trim() || '';
      let m;
      if ((m = /^#(\d+)$/.exec(v))) out.pid = Number(m[1]);
      else if ((m = /^#([\d.,\s]+)\s+(\D.*)$/.exec(v))) { out.sp = digits(m[1]); out.nome = m[2].trim(); }
    }
    const nota = modal.querySelector('.fi-nota-num[data-nota]');
    out.nota = nota ? U.num(nota.dataset.nota) : null;
    out.lv = digits(modal.querySelector('.fi-nivel-chip')?.textContent);
    out.pot = digits(modal.querySelector('.fi-placa.pk-selo-pot b, .pk-selo-pot b')?.textContent);
    const q = modal.querySelector('.fi-placa.pk-selo-q b')?.textContent;
    out.q = q ? U.num(q.replace(/\./g, '').replace(',', '.')) : null;
    out.ivt = digits(modal.querySelector('.fi-placa.pk-selo-iv b')?.textContent);
    const lt = digits(modal.querySelector('[data-sprite]')?.dataset.sprite?.split(':')[0]);
    out.lt = lt;
    out.shiny = lt != null ? (lt >= 70000 && lt < 80000) || lt >= 85000 : /shiny/i.test(out.title || '');
    out.mega = (out.sp ?? 0) >= 3000 || (lt ?? 0) >= 80000;
    if (out.sp == null && out.nome) out.sp = spByName(out.nome);
    return out;
  }
  function spByName(nome) {
    for (const r of S.open.values()) if (r.kind === 'pokemon' && r.f.nome === nome) return r.f.sp;
    for (const m of S.mine.values()) if (m.nome === nome) return m.sp;
    return null;
  }

  // ---------------------------------------------------------------- shared value view
  const tag = (conf) => `<span class="tag t-${conf}">${conf}</span>`;
  const receive = (v, m) => (m === 'gold' && v != null ? `recebe ~${money(Math.floor(v * (1 - FEE_GOLD)), 'gold', 13)}` : m === 'orb' ? 'taxa em faixas (veja o recibo)' : '');
  function tile(v, m) {
    const fair = v.fair ?? v.conv ?? null;
    const head = v.fair != null ? `${money(v.fair, m, 24)}${tag(v.conf)}`
      : v.conv != null ? `≈ ${money(v.conv, m, 24)}<span class="tag t-conv">conv</span>`
        : v.similarFrom != null ? `≥ ${money(v.similarFrom, m, 24)}${tag('low')}` : '<span style="font-size:15px;opacity:.7">sem dados</span>';
    const sub = v.fair != null ? esc(v.basis) : v.conv != null ? 'convertido da outra moeda' : v.similarFrom != null ? 'melhor do mercado: piores pedem isso' : 'nenhum anúncio comparável';
    return `<div class="pv-tile ${m}">
      <div class="pv-lbl">${ico(m, 14)} Valor justo · ${m === 'gold' ? 'Coins' : 'Gemas'}</div>
      <div class="pv-big">${head}</div>
      <div class="pv-sub">${sub}</div>
      ${v.fair != null && v.range && v.range[0] != null ? `<div class="pv-sub">metade das vendas entre ${money(v.range[0], m, 12)} e ${money(v.range[1], m, 12)}</div>` : ''}
      ${fair != null && v.list != null ? `<div class="pv-list">Anunciar por ${money(v.list, m, 16)}<br><small>${receive(v.list, m)}</small></div>` : ''}
    </div>`;
  }

  function renderCard(f, vb0, listing0) {
    if (f.sp == null) return `<h3 class="fi-cartao-tit"><span>💰 Valor de mercado</span></h3><p class="note">Não consegui ler a espécie deste pokemon.</p>`;
    const listing = listing0;
    const vb = vb0;
    let listed = '';
    if (listing) {
      const d = PID.val.dealById(listing.id), disc = d?.discount;
      listed = `<div class="listed">No mercado agora por ${money(listing.price, listing.moeda, 16)} (${esc(listing.seller)})${disc != null ? ` · <span class="${disc >= PID.settings.minDeal / 100 ? 'good' : disc < 0 ? 'bad' : ''}">${disc >= 0 ? Math.round(disc * 100) + '% abaixo' : Math.round(-disc * 100) + '% acima'} do justo</span>` : ''}</div>`;
    }
    const row = (k, fn) => `<tr><td>${k}</td><td>${fn(vb.gold, 'gold')}</td><td>${fn(vb.orb, 'orb')}</td></tr>`;
    return `<h3 class="fi-cartao-tit"><span>💰 Valor de mercado</span>${WHY.closed ? '<button type="button" class="pid-why-open" title="mostrar o raciocínio do valor">🧭 Raciocínio</button>' : ''}<em>${esc(f.nome || f.title || '')} · nota ${f.nota ?? '?'} · Nv ${f.lv ?? '?'}${f.shiny ? ' · shiny' : ''}</em></h3>
      ${listed}
      <div class="pv-tiles">${tile(vb.gold, 'gold')}${tile(vb.orb, 'orb')}</div>
      <details><summary>Detalhes (anúncios e vendas)</summary>
      <table><thead><tr><th></th><th>${ico('gold')} Coins</th><th>${ico('orb')} Gemas</th></tr></thead><tbody>
      ${row('Mais barato igual ou melhor', (v, m) => (v.ask != null ? `${money(v.ask, m)} <span style="opacity:.6">#${esc(v.askId)}</span>` : '–'))}
      ${row('Similares (p25–p75)', (v, m) => (v.near ? `${money(v.near.p25, m)} – ${money(v.near.p75, m)} <span style="opacity:.6">(${v.near.n})</span>` : '–'))}
      ${row('Iguais ou melhores / anunciados', (v) => `${v.nBetter} / ${v.groupN}`)}
      ${row('Mais barato da espécie', (v, m) => money(v.cheapest, m))}
      ${row(`Vendas (${PID.settings.salesWindowDays}d, nota ±${PID.settings.notaWindow})`, (v, m) => (v.sales ? `${v.sales.n} · med ${money(v.sales.median, m)}` : '0'))}
      ${row('Vendas mín – máx', (v, m) => (v.sales ? `${money(v.sales.min, m)} – ${money(v.sales.max, m)}` : '–'))}
      ${row('Tendência (3d vs antes)', (v) => (v.sales?.trend != null ? `<span class="${v.sales.trend >= 0 ? 'good' : 'bad'}">${v.sales.trend >= 0 ? '▲ +' : '▼ '}${Math.round(v.sales.trend * 100)}%</span>` : '–'))}
      </tbody></table></details>
      <p class="note">Mesma espécie #${esc(f.sp)}${f.shiny ? ' (shiny)' : ''}; níveis até ${PID.settings.freeLevel} contam como iguais.
        Justo = piso do mercado (comuns) ou vendas reais comparáveis, limitado ao anúncio igual ou melhor mais barato. Veja o 🧭 Raciocínio do valor ao lado.
        1 ${ico('orb', 12)} ≈ ${money(vb.rate.value, 'gold', 12)}${vb.rate.live ? '' : ' (padrão)'} · ${S.open.size} anúncios · último scan ${U.ago(S.scan.lastEnd)}.</p>`;
  }

  function chipHtml(f, vb0) {
    if (f.sp == null) return '';
    const vb = vb0;
    const one = (v, m) => { const x = v.fair ?? v.conv; return x != null ? `<span class="v">${v.fair == null ? '≈' : ''}${money(x, m, 16)}</span>` : ''; };
    const inner = one(vb.gold, 'gold') + one(vb.orb, 'orb');
    return inner ? `<div class="pid-chip" title="Valor justo (extensão)">${inner}</div>` : '';
  }

  let lastKey = '';
  // Is the detail modal really on screen? The game may hide it without a 'hidden' class (e.g. a style), and
  // reading layout (getBoundingClientRect, getComputedStyle) on the game's heavy page forces a reflow, so
  // an IntersectionObserver reports visibility and a ResizeObserver repositions the panel, both after the
  // browser's own layout.
  let watched = null, modalVisible = false, boxRect = null;
  const io = new IntersectionObserver((es) => {
    for (const e of es) { modalVisible = e.isIntersecting && e.boundingClientRect.width > 0; boxRect = e.boundingClientRect; }
    if (!modalVisible) { if (whyEl) whyEl.hidden = true; } else { if (whyEl && !whyEl.hidden) placeWhy(); schedule(); }
  });
  // ResizeObserver callbacks run right after layout, so reading the rect there costs nothing extra
  const ro = new ResizeObserver(() => { if (watched) boxRect = watched.getBoundingClientRect(); if (whyEl && !whyEl.hidden) placeWhy(); });
  function watch(modal) {
    const box = modal?.querySelector('.modal-caixa') || modal;
    if (box === watched) return;
    if (watched) { io.unobserve(watched); ro.unobserve(watched); }
    watched = box; modalVisible = false;
    if (box) { io.observe(box); ro.observe(box); }
  }
  const shown = (el) => !!el && el.isConnected && !el.classList.contains('hidden') && !el.hidden && modalVisible;
  let lastF = '', lastRenderAt = 0;
  function updateFicha() {
    const modal = document.getElementById('ficha');
    watch(modal);
    if (!shown(modal) || !modal.querySelector('.fi-corpo')) { lastKey = ''; lastF = ''; updateWhy(null); return; }
    const f = parseFicha(modal);
    PID.lastFicha = { ...f, at: Date.now() };
    const body = modal.querySelector('.fi-corpo');
    let card = body.querySelector(':scope > .pidv');
    const fKey = JSON.stringify(f);
    const changed = fKey !== lastF || !card || !lastKey;
    // same Pokémon: redraw at most every 5 s (new sales trickle in constantly; the values barely move)
    if (!changed && ('v' + PID.viewVersion === lastKey || Date.now() - lastRenderAt < 5000)) return;
    lastF = fKey; lastKey = 'v' + PID.viewVersion; lastRenderAt = Date.now();
    if (!card) {
      card = document.createElement('section');
      card.className = 'fi-cartao pidv';
      const hero = body.querySelector(':scope > .fi-heroi');
      if (hero) hero.after(card); else body.prepend(card);
    }
    // one valuation (with the reasoning) shared by the card, the chip and the panel
    const listing = f.pid != null ? PID.val.listingByPid(f.pid) : null;
    const vb = f.sp != null ? PID.val.valueBoth(f, listing?.id, !WHY.closed && WHY.open) : null;
    card.innerHTML = renderCard(f, vb, listing);
    card.querySelector('.pid-why-open')?.addEventListener('click', () => { WHY.closed = false; WHY.open = true; saveWhy(); lastKey = ''; whyKey = ''; updateFicha(); });
    const placa = modal.querySelector('.fi-palco-placa');
    if (placa) {
      let chip = placa.querySelector('.pid-chip-host');
      if (!chip) { chip = document.createElement('div'); chip.className = 'pid-chip-host'; placa.appendChild(chip); }
      chip.innerHTML = vb ? chipHtml(f, vb) : '';
    }
    updateWhy(modal, f, vb);
  }

  // ---------------------------------------------------------------- "Raciocínio do valor" panel
  // A popup beside the Pokémon's detail modal that walks through how its value was reached.
  // open: expanded or minimized; closed: hidden for every Pokémon until reopened from the market value card
  const WHY = Object.assign({ open: true, closed: false, moeda: 'gold' }, (() => { try { return JSON.parse(localStorage.getItem('pid.why') || '{}'); } catch { return {}; } })());
  const saveWhy = () => { try { localStorage.setItem('pid.why', JSON.stringify(WHY)); } catch { /* ignore */ } };
  let whyEl = null, whyKey = '', whyF = null;
  const agoPt = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 90 ? `há ${s} s` : s < 5400 ? `há ${Math.round(s / 60)} min` : s < 172800 ? `há ${Math.round(s / 3600)} h` : `há ${Math.round(s / 86400)} d`; };
  const factor = (x) => `×${x.toFixed(2)}`;

  function whyHtml(f, vb, m) {
    const v = vb[m], o = vb[m === 'gold' ? 'orb' : 'gold'], w = v.why || {};
    const M = (x, px = 13) => money(x, m, px);
    const st = PID.settings;
    const parts = [];
    // 1. classification
    const notaTxt = f.nota != null ? f.nota : '?';
    if (v.commodity) {
      parts.push(`<h5>1 · Classificação</h5><p><b>Pokémon comum.</b> Nota ${notaTxt} &lt; ${st.commodityNota}, nível ${f.lv ?? '?'} ≤ ${st.freeLevel} e não shiny.</p>
        <p class="muted">Nas vendas reais, pokemon comuns são negociados a um <b>piso único do mercado</b>, qualquer que seja a espécie (≈ mesmo preço para todas). Por isso o valor vem do piso, não das vendas desta espécie.</p>`);
    } else {
      const why = f.shiny ? 'é shiny (mercado próprio)' : (U.num(f.lv) ?? 100) > st.freeLevel ? `nível ${f.lv} &gt; ${st.freeLevel}` : `nota ${notaTxt} ≥ ${st.commodityNota}`;
      parts.push(`<h5>1 · Classificação</h5><p><b>Acima do piso comum</b>: ${why}. O valor vem das vendas reais da espécie (#${esc(f.sp)}${f.shiny ? ', shiny' : ''}) em ${m === 'gold' ? 'coins' : 'gemas'}.</p>
        <p class="muted">Níveis até ${st.freeLevel} contam como iguais (é barato treinar até lá).</p>`);
    }
    // 2. evidence, in order: floor -> comparables -> model -> asks curve
    const used = v.basis || '';
    const step = (n, label, isUsed, body) => `<div class="step ${isUsed ? 'used' : 'skip'}"><i>${n}</i><div><b>${label}</b>${isUsed ? ' <span class="ok">← usado</span>' : ''}<div>${body}</div></div></div>`;
    const ev = [];
    if (v.commodity && w.speciesFloor) {
      const sf = w.speciesFloor;
      ev.push(step('a', 'Vendas comuns desta espécie', true, `Mediana ponderada de <b>${sf.n}</b> vendas reais comuns desta espécie nas últimas <b>24h</b> (recentes pesam mais): <b>${M(sf.value)}</b>. Metade entre ${M(sf.p25)} e ${M(sf.p75)}.
        <p class="muted">Com pelo menos ${st.speciesFloorMin} vendas comuns da espécie em 24h, elas valem mais que o piso geral (em gemas, algumas espécies comuns vendem bem acima de 5).</p>`));
      if (w.floor) ev.push(step('b', 'Piso do mercado', false, `Mediana de ${w.floor.n} vendas comuns (qualquer espécie), ${w.floor.hours}h: ${M(w.floor.value)}.`));
    } else if (v.commodity && w.floor) {
      ev.push(step('a', 'Piso do mercado', true, `Mediana de <b>${w.floor.n}</b> vendas reais de pokemon comuns nas últimas <b>${w.floor.hours}h</b>: <b>${M(w.floor.value)}</b>. Metade foi vendida entre ${M(w.floor.p25)} e ${M(w.floor.p75)}.`));
    } else {
      const comps = (v.comps || []).slice().sort((a, b) => b.w - a.w);
      if (comps.length) {
        const b = w.fit?.b ?? 0, c = w.fit?.c ?? 0, wmax = comps[0].w || 1, tot = comps.reduce((a, x) => a + x.w, 0) || 1;
        const rows = comps.slice(0, 10).map((x) => `<tr><td>${agoPt(x.ts)}</td><td>${x.nota ?? '–'}</td><td>${x.lv ?? '–'}</td><td>${M(x.price)}</td><td><b>${M(x.adj)}</b></td>
          <td><span class="bar" style="width:${Math.max(3, Math.round(30 * x.w / wmax))}px"></span> ${Math.round(100 * x.w / tot)}%</td></tr>`).join('');
        ev.push(step('a', `${comps.length} vendas reais comparáveis`, used.includes('comparáveis'),
          `Mesma espécie, nota ±0,6 e nível até 2× deste. Cada preço é <b>ajustado</b> para a nota e o nível deste pokemon
           (+0,1 de nota ≈ ${factor(Math.exp(b * (w.notaAdjust ?? 1) * 0.1))}; 2× de nível acima de ${st.freeLevel} ≈ ${factor(Math.exp(c * Math.log(2)))}),
           e vendas recentes pesam mais (o peso cai pela metade a cada ${w.halfLife}h).
           <table><thead><tr><th>Quando</th><th>Nota</th><th>Nível</th><th>Pago</th><th>Ajustado</th><th>Peso</th></tr></thead><tbody>${rows}</tbody></table>
           ${comps.length > 10 ? `<p class="muted">+ ${comps.length - 10} vendas com peso menor.</p>` : ''}
           <p>Mediana ponderada dos preços ajustados: <b>${M(v.sales?.median)}</b>${v.sales ? ` · metade entre ${M(v.sales.p25)} e ${M(v.sales.p75)}` : ''}.</p>
           ${comps.length < w.minSales ? `<p class="warn">Menos de ${w.minSales} vendas: insuficiente sozinho.</p>` : ''}`));
      } else {
        ev.push(step('a', 'Vendas reais comparáveis', false, '<span class="muted">Nenhuma venda comparável desta espécie ainda.</span>'));
      }
      if (w.modelA && w.modelFit && v.model) {
        const fit = w.modelFit;
        ev.push(step('b', 'Modelo das vendas reais', used.startsWith('modelo'),
          `Preço típico da espécie ajustado por nota e nível: base da espécie de <b>${w.modelA.n}</b> vendas (puxada para a média do mercado quando há poucas),
           +0,1 de nota ≈ ${factor(Math.exp(fit.b * 0.1))}, 2× de nível ≈ ${factor(Math.exp(fit.c * Math.log(2)))} → <b>${M(v.model.value)}</b>.`));
      }
      if (v.curve != null && used.startsWith('curva')) ev.push(step('c', 'Curva dos anúncios', true, `Sem vendas suficientes: posição no quinto mais barato dos anúncios da espécie, ajustada por nota e nível → <b>${M(v.curve)}</b>.`));
      if (v.near && used.startsWith('p25')) ev.push(step('c', 'Anúncios parecidos', true, `Quartil mais barato de ${v.near.n} anúncios parecidos → <b>${M(v.near.p25)}</b>.`));
    }
    parts.push(`<h5>2 · Evidência</h5>${ev.join('')}`);
    // 3. cap
    if (v.ask != null) {
      parts.push(`<h5>3 · Teto: anúncio igual ou melhor</h5>` + (w.capped
        ? `<p class="warn">Há um anúncio <b>igual ou melhor</b> (nota ≥ ${notaTxt}, nível ≥) por ${M(v.ask)} (#${esc(v.askId)}), abaixo da evidência (${M(w.cands?.find((c) => c.label !== 'mais barato igual ou melhor')?.value)}). Ninguém pagaria mais que isso: o valor fica limitado a ${M(v.ask)}.</p>`
        : `<p>O anúncio igual ou melhor mais barato custa ${M(v.ask)} (#${esc(v.askId)}): acima da evidência, então não limita. <span class="muted">${v.nBetter} de ${v.groupN} anúncios da espécie são iguais ou melhores.</span></p>`));
    } else parts.push(`<h5>3 · Teto: anúncio igual ou melhor</h5><p class="muted">Nenhum anúncio igual ou melhor à venda agora: nada limita o valor.</p>`);
    // 4. result
    const confTxt = { high: ['alta', 'ok', 'muitas vendas reais recentes'], ok: ['média', 'warn', 'poucas vendas, ou estimativa por modelo'], low: ['baixa', 'bad', f.shiny ? 'shiny tem poucas vendas e preços muito variados' : 'poucos dados desta espécie'], none: ['sem dados', 'bad', 'nenhuma venda nem anúncio comparável'] }[v.conf || 'none'];
    const fairShown = v.fair ?? v.conv;
    parts.push(`<h5>4 · Resultado</h5>
      <div class="box"><span class="big">${fairShown != null ? (v.fair == null ? '≈ ' : '') + M(fairShown, 20) : '—'}</span>
        ${v.range && v.range[0] != null && v.fair != null ? `<div>metade das vendas entre ${M(v.range[0])} e ${M(v.range[1])}</div>` : ''}
        <div>confiança <span class="${confTxt[1]}">${confTxt[0]}</span> <span class="muted">(${confTxt[2]})</span></div>
        ${v.fair == null && v.conv != null ? `<div class="muted">Sem dados nesta moeda: convertido de ${money(o.fair, m === 'gold' ? 'orb' : 'gold', 13)} na outra moeda, a ${U.short(vb.rate.value)} coins por gema.</div>` : ''}
        ${m === 'orb' && v.fair != null ? '<div class="muted">Gemas são números inteiros: arredondado.</div>' : ''}</div>
      ${v.list != null ? `<p><b>Para vender: anuncie por ${M(v.list)}</b> <span class="muted">(${m === 'gold' ? '2% abaixo do justo' : '1 gema abaixo do justo'}${v.similarFrom != null && v.list > undercut0(fairShown, m) ? ', sem ficar abaixo do anúncio um pouco pior mais barato' : ''})</span>.</p>
        <p class="muted">Nas vendas observadas: anúncios até ~16% acima do justo venderam ~54% em 12h (a maioria na 1ª hora); mais de 49% acima, só ~5%.</p>` : ''}`);
    parts.push(`<p class="muted" style="margin-top:10px">Dados: ${PID.val.realSaleCount()} vendas reais (30 dias) · venda mais recente ${(() => { const t = PID.val.newestSaleTs(); return t ? agoPt(t) : '—'; })()}.</p>`);
    return parts.join('');
  }
  const undercut0 = (x, m) => (x == null ? null : PID.val.undercut(x, m));

  // Positions the panel from the detail box's last known rect (reported by the observers after the
  // browser's own layout): never reads layout itself, which would force a reflow of the game page.
  function placeWhy() {
    const r = boxRect;
    if (!r || !whyEl) return;
    const gap = 10, edge = 8, bottom = 72; // keep clear of the $ button
    const right = innerWidth - r.right - gap - edge, leftRoom = r.left - gap - edge;
    let W = 380, left, top = Math.max(edge, r.top);
    if (right >= 280) { W = Math.min(380, right); left = r.right + gap; }
    else if (leftRoom >= 280) { W = Math.min(380, leftRoom); left = r.left - gap - W; }
    else { W = Math.min(380, innerWidth - 2 * edge); left = innerWidth - W - edge; top = Math.max(edge, innerHeight * 0.35); } // no room: overlap the modal's lower right
    whyEl.style.width = W + 'px'; whyEl.style.left = left + 'px'; whyEl.style.top = top + 'px';
    whyEl.style.maxHeight = Math.max(180, innerHeight - top - bottom) + 'px';
  }

  function updateWhy(modal, f, vbShared) {
    if (!modal || !f || f.sp == null || WHY.closed) { if (whyEl) whyEl.hidden = true; whyKey = ''; return; }
    if (!whyEl) {
      whyEl = document.createElement('div');
      whyEl.className = 'pid-why';
      // Outside <body>: while a game modal is open the game makes the rest of <body> non-interactive
      // (the panel's buttons did nothing). The main $ panel lives here too.
      document.documentElement.appendChild(whyEl);
      whyEl.addEventListener('click', (ev) => {
        const b = ev.target.closest('button[data-a]');
        if (!b) return;
        if (b.dataset.a === 'toggle') WHY.open = !WHY.open;
        else if (b.dataset.a === 'close') { WHY.closed = true; lastKey = ''; } // the card then shows the reopen button
        else WHY.moeda = b.dataset.a;
        saveWhy(); whyKey = ''; lastKey = ''; updateFicha();
      });
    }
    whyF = f;
    const wasHidden = whyEl.hidden;
    whyEl.hidden = false;
    if (wasHidden || !whyEl.style.left) placeWhy(); // from the observers' rect; they keep it in place afterwards
    const key = JSON.stringify(f) + '|' + lastRenderAt + '|' + WHY.open + WHY.moeda;
    if (key === whyKey) return;
    whyKey = key;
    whyEl.classList.toggle('min', !WHY.open);
    const head = `<div class="wh"><b>🧭 Raciocínio do valor</b>
      ${WHY.open ? `<button data-a="gold" class="${WHY.moeda === 'gold' ? 'on' : ''}">${ico('gold', 13)} Coins</button><button data-a="orb" class="${WHY.moeda === 'orb' ? 'on' : ''}">${ico('orb', 13)} Gemas</button>` : ''}
      <button data-a="toggle" title="${WHY.open ? 'minimizar' : 'mostrar'}">${WHY.open ? '–' : 'mostrar'}</button>
      <button data-a="close" title="fechar (reabra pelo botão 🧭 no card Valor de mercado)">×</button></div>`;
    if (!WHY.open) { whyEl.innerHTML = head; return; }
    const vb = vbShared?.gold?.why ? vbShared : PID.val.valueBoth(f, f.pid != null ? PID.val.listingByPid(f.pid)?.id : undefined, true);
    whyEl.innerHTML = head + `<div class="wb">${whyHtml(f, vb, WHY.moeda)}</div>`;
  }
  addEventListener('resize', () => { if (whyEl && !whyEl.hidden) requestAnimationFrame(() => { if (watched) boxRect = watched.getBoundingClientRect(); placeWhy(); }); });

  // ---------------------------------------------------------------- "Novo anúncio" helper
  // The dialog only shows name + level, so find the Pokémon: last opened ficha, else bag/team frames.
  function identifyListingTarget(form) {
    const dlg = form.closest('.modal-caixa, .folha, [class*="caixa"]') || document;
    const nome = dlg.querySelector('.dlg-ator-nome')?.textContent.trim().replace(/\s*✨\s*/g, '') || '';
    const lv = digits(dlg.querySelector('.dlg-ator-sub')?.textContent);
    if (!nome) return null;
    const shinyDom = !!dlg.querySelector('.dlg-ator [class*="shiny"]');
    const lf = PID.lastFicha;
    if (lf && (lf.nome === nome || lf.title === nome) && (lv == null || lf.lv === lv) && Date.now() - lf.at < 3600000) return { f: lf, how: 'ficha aberta' };
    const mine = [...S.mine.values()].filter((m) => m.nome === nome && (lv == null || m.lv === lv) && (!shinyDom || m.shiny));
    if (mine.length === 1) return { f: mine[0], how: 'sua mochila' };
    if (mine.length > 1) { mine.sort((a, b) => (a.nota ?? 0) - (b.nota ?? 0)); return { f: mine[mine.length >> 1], how: `${mine.length} iguais na mochila (nota mediana)`, rough: true }; }
    const sp = spByName(nome);
    if (sp == null) return null;
    return { f: { sp, nome, lv, nota: null, shiny: shinyDom }, how: 'nota desconhecida: abra a ficha antes para um valor exato', rough: true };
  }

  // Stones: the dialog's artwork carries the item id (data-dlg-item), whatever the UI language.
  function stoneSuggestion(form, inp, itemId) {
    let box = form.querySelector('.pid-sug');
    const key = 'stone|' + itemId + '|' + PID.viewVersion;
    if (box && box.dataset.key === key) return;
    if (!box) {
      box = document.createElement('div');
      box.className = 'pid-sug';
      (inp.closest('label') || inp).after(box);
      box.addEventListener('click', (ev) => {
        const b = ev.target.closest('button[data-m]');
        if (!b) return;
        ev.preventDefault();
        const btn = form.querySelector(`.cm-moeda[data-moeda="${b.dataset.m}"]`);
        if (btn && !btn.classList.contains('on') && !btn.disabled) btn.click();
        inp.value = b.dataset.v;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    box.dataset.key = key;
    const q = PID.val.stoneQuote(itemId);
    const fee = PID.settings.goldFeePct / 100;
    const bt = (v, title, sub) => (v == null ? `<button type="button" disabled><small>${title}</small><b>–</b><small>sem dados</small></button>`
      : `<button type="button" data-m="gold" data-v="${Math.round(v)}"><small>${ico('gold')} ${title}</small><b>${U.exact(v, 'gold', 18)}</b><small>${sub} · recebe ${U.exact(Math.floor(v * (1 - fee)), 'gold', 12)}/un</small></button>`);
    const fast = q.mode === 'wall' ? q.list : null;
    box.innerHTML = `<div class="t">🪨 ${esc(q.name)}: preço por unidade (clique para usar)</div>
      <div class="bts">${bt(fast ?? q.list, fast != null ? 'Vender rápido' : 'Anunciar por', fast != null ? '1 coin abaixo do muro' : 'preço das vendas reais')}${bt(q.ref, 'Preço de venda', 'vendas reais, sem intrusos')}</div>
      <div class="n">Justo ${U.exact(q.fair, 'gold', 12)} · muro ${U.exact(q.wall, 'gold', 12)}${q.bookIntruders?.length ? ` (ignorados ${q.bookIntruders.length} anúncios intrusos, ${q.intruderUnits} un)` : ''} · ${q.units24h ?? 0} un vendidas em 24h. Detalhes na aba Pedras do painel ($).</div>`;
  }

  function updateListingDialog() {
    const inp = document.getElementById('cm-preco');
    if (!inp) return;
    const form = inp.closest('.cm-form');
    if (!form) return;
    const dlg = form.closest('.modal-caixa, .folha, [class*="caixa"]') || document;
    const itemId = Number(dlg.querySelector('[data-dlg-item]')?.dataset.dlgItem) || null;
    if (itemId && PID.val.isStone(itemId)) { stoneSuggestion(form, inp, itemId); return; }
    const t = identifyListingTarget(form);
    let box = form.querySelector('.pid-sug');
    if (!t) { box?.remove(); return; }
    const key = JSON.stringify(t.f) + '|' + PID.viewVersion;
    if (box && box.dataset.key === key) return;
    if (!box) {
      box = document.createElement('div');
      box.className = 'pid-sug';
      (inp.closest('label') || inp).after(box);
      box.addEventListener('click', (ev) => {
        const b = ev.target.closest('button[data-m]');
        if (!b) return;
        ev.preventDefault();
        const btn = form.querySelector(`.cm-moeda[data-moeda="${b.dataset.m}"]`);
        if (btn && !btn.classList.contains('on') && !btn.disabled) btn.click(); // game switches currency + minimum
        inp.value = b.dataset.v;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    box.dataset.key = key;
    const vb = PID.val.valueBoth(t.f);
    const bt = (m) => {
      const v = vb[m];
      if (v.list == null) return `<button type="button" disabled><small>${ico(m)} ${m === 'gold' ? 'Coins' : 'Gemas'}</small><b>–</b><small>sem dados</small></button>`;
      return `<button type="button" data-m="${m}" data-v="${Math.round(v.list)}" title="clique para usar este preço">
        <small>${ico(m)} ${m === 'gold' ? 'Coins' : 'Gemas'}${v.listConv ? ' (convertido)' : ''}</small>
        <b>${money(v.list, m, 18)}</b>
        <small>justo ${money(v.fair ?? v.conv, m, 12)} · ${receive(v.list, m)}</small></button>`;
    };
    box.innerHTML = `<div class="t">💰 Preço sugerido (clique para usar)</div><div class="bts">${bt('gold')}${bt('orb')}</div>
      <div class="n">${esc(t.f.nome)} · nota ${t.f.nota ?? '?'} · Nv ${t.f.lv ?? '?'} · fonte: ${esc(t.how)}. Um pouco abaixo do mais barato comparável, para vender logo.</div>`;
  }

  // ---------------------------------------------------------------- market cards
  function updateCards() {
    const min = PID.settings.minDeal / 100;
    for (const card of document.querySelectorAll('.cm-card')) {
      const id = Number(card.querySelector('[data-fav]')?.dataset.fav);
      if (!id) continue;
      const key = id + '|' + PID.viewVersion;
      if (card.dataset.pid === key && card.querySelector('.pid-badge')) continue;
      card.dataset.pid = key;
      const d = PID.val.dealById(id);
      let b = card.querySelector('.pid-badge');
      if (!d) { b?.remove(); card.classList.remove('pid-deal'); continue; }
      if (!b) {
        b = document.createElement('div');
        b.className = 'pid-badge';
        (card.querySelector('.cm-info') || card).appendChild(b);
      }
      const fair = d.v.fair, moeda = d.r.moeda;
      // fair in both currencies (pokémon only)
      let both = '';
      if (d.r.kind === 'pokemon') {
        if (d._both === undefined) d._both = PID.val.valueBoth(d.r.f, d.r.id); // cached on the deal: rebuilt only when its group changes
        const vb = d._both;
        const x = (m) => { const v = vb[m].fair ?? vb[m].conv; return v != null ? money(v, m, 12) : '–'; };
        both = `<small>justo ${x('gold')} · ${x('orb')}</small>`;
      }
      let cls = '', text;
      if (d.parked) text = 'preço estacionado';
      else if (d.suspect) { text = `verificar: −${Math.round((d.discount ?? 1) * 100)}%?${both}`; }
      else if (d.discount == null) text = fair != null ? `poucos dados${both}` : 'sem dados';
      else if (d.discount >= min) { cls = 'good'; text = `−${Math.round(d.discount * 100)}% do justo${both}`; }
      else if (d.discount >= -0.15) { cls = 'fair'; text = `preço justo${both}`; }
      else { cls = 'bad'; text = `+${Math.round(-d.discount * 100)}% acima${both}`; }
      if (d.r.kind === 'item' && fair != null) text += `<small>média 7d ${money(fair, moeda, 12)}</small>`;
      b.className = 'pid-badge ' + cls;
      b.innerHTML = text;
      b.title = d.r.kind === 'item' ? 'vs média de venda dos últimos 7 dias' : `${d.v.basis ?? ''} · ${d.v.groupN} comparáveis, ${d.v.sales?.n ?? 0} vendas inferidas · confiança ${d.v.conf}`;
      card.classList.toggle('pid-deal', cls === 'good');
    }
  }

  // ---------------------------------------------------------------- Itens list: coins -> gems per row
  let swapCache = { v: -1, map: null, list: [] };
  const vsTxt = (x) => (Math.abs(x) < 0.02 ? 'igual à média' : x < 0 ? `${Math.round(-x * 100)}% melhor` : `${Math.round(x * 100)}% pior`);
  const vsCls = (x) => (x <= -0.03 ? 'good' : x <= 0.1 ? 'mid' : 'bad');
  function updateItemRows() {
    const rows = document.querySelectorAll('.cmi-linha[data-item]');
    if (!rows.length) return;
    if (swapCache.v !== PID.viewVersion) {
      const bal = PID.balance();
      const { options, rate } = PID.val.swapOptions(bal?.gold ?? null);
      swapCache = { v: PID.viewVersion, rate, bal, list: options, map: new Map(options.map((o, i) => [o.itemId, { ...o, rank: i + 1 }])) };
    }
    // ranking card above the list
    const list = rows[0].parentElement;
    let card = list.querySelector(':scope > .pid-swapcard');
    if (!card) { card = document.createElement('div'); card.className = 'pid-swapcard'; list.insertBefore(card, list.firstChild); }
    if (card.dataset.v !== String(swapCache.v)) {
      card.dataset.v = String(swapCache.v);
      const { rate, bal } = swapCache, top = swapCache.list.slice(0, 3);
      card.innerHTML = `<h4>💱 Trocar coins por gemas</h4>
        <div class="sub">Compre o item em coins, anuncie em gemas (1 abaixo do menor anúncio, nunca acima do que vende), receba menos ${PID.settings.gemFeePct}% de taxa.
          Média do mercado: <b>${money(rate, 'gold', 15)}</b> por ${ico('orb', 15)}${bal ? ` · sua carteira ${money(bal.gold, 'gold', 15)}` : ''}</div>
        ${top.length ? `<table><thead><tr><th>Melhores agora</th><th>Compra</th><th>Recebe</th><th>Coins / gema</th><th>vs média</th></tr></thead><tbody>
        ${top.map((o, i) => `<tr><td><b>${i + 1}. ${esc(o.name)}</b><div class="plan">${o.units ? `com sua carteira: ${o.units}× → ${money(o.gems, 'orb', 13)}` : 'fora do orçamento'}</div></td>
          <td>${money(o.buy, 'gold', 15)}</td><td title="vende a ${o.sell}, menos a taxa">${money(o.net, 'orb', 15)}</td>
          <td class="big">${money(o.coinsPerGem, 'gold', 15)}</td><td class="${o.vsRate <= -0.03 ? 'g' : o.vsRate <= 0.1 ? 'y' : 'r'}">${vsTxt(o.vsRate)}</td></tr>`).join('')}</tbody></table>` : '<div class="sub">Sem dados de itens ainda: aparece depois do primeiro scan.</div>'}
        <div class="foot">Plano limitado a ~1 dia de vendas em gemas de cada item, para os anúncios venderem. Preços mudam: confira antes de comprar.</div>`;
    }
    for (const row of rows) {
      const id = Number(row.dataset.item);
      const key = id + '|' + PID.viewVersion;
      if (row.dataset.pid === key && row.querySelector('.pid-swap')) continue;
      row.dataset.pid = key;
      const o = swapCache.map.get(id);
      let chip = row.querySelector('.pid-swap');
      if (!o) { chip?.remove(); row.classList.remove('pid-best'); continue; }
      if (!chip) { chip = document.createElement('span'); chip.className = 'pid-swap'; (row.querySelector('.cmi-precos') || row).appendChild(chip); }
      const cls = vsCls(o.vsRate);
      chip.className = 'pid-swap ' + cls;
      chip.innerHTML = `<span class="rk">#${o.rank}</span><b>${money(o.coinsPerGem, 'gold', 15)}</b>= 1${ico('orb', 15)}<span class="vs">${vsTxt(o.vsRate)}</span>`;
      chip.title = `Compre a ${U.short(o.buy)} coins, venda a ${o.sell} gemas, receba ${o.net} após a taxa: ${U.short(o.coinsPerGem)} coins por gema (${vsTxt(o.vsRate)} que a média do mercado). ${o.gemSold7d ?? '?'} vendidos em gemas em 7 dias.`;
      row.classList.toggle('pid-best', o.rank <= 3 && cls === 'good');
    }
  }

  // ---------------------------------------------------------------- wiring
  let pending = false;
  // The game mutates the DOM many times per second (battle ticks), so DOM work is throttled to one run
  // per 400 ms and skipped entirely while the tab is hidden (the visibilitychange flush catches up).
  let lastRun = 0, throttle = null;
  const run = () => {
    pending = false;
    if (document.hidden) return;
    lastRun = performance.now();
    for (const fn of [updateFicha, updateListingDialog, updateCards, updateItemRows]) {
      const t0 = performance.now();
      try { fn(); } catch (e) { console.warn('[pid]', e); }
      const ms = performance.now() - t0;
      if (ms > 50) console.warn('[pid] slow DOM update', Math.round(ms), fn.name);
    }
  };
  const schedule = () => {
    if (pending || document.hidden) return;
    pending = true;
    const wait = Math.max(0, 400 - (performance.now() - lastRun));
    if (wait) { clearTimeout(throttle); throttle = setTimeout(() => requestAnimationFrame(run), wait); } else requestAnimationFrame(run);
  };
  const OURS = '.pidv, .pid-badge, .pid-sug, .pid-chip-host, .pid-swap, .pid-swapcard, .pid-why';
  const ours = (n) => n.nodeType === 1 && (n.matches?.(OURS) || n.closest?.(OURS));
  function start() {
    const st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
    new MutationObserver((muts) => {
      if (muts.every((m) => ours(m.target) || (m.addedNodes.length && [...m.addedNodes].every(ours)))) return;
      schedule();
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    PID.subscribe(schedule, { label: 'inject: ficha card, listing dialog, market badges, item chips', ui: true });
    schedule();
  }
  PID.inject = { _dbg: () => ({ modalVisible, watched: !!watched, whyHidden: whyEl?.hidden, closed: WHY.closed, open: WHY.open, lastF: !!lastF }), parseFicha, updateFicha, updateCards, updateListingDialog, identifyListingTarget };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
