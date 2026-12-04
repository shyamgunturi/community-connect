/* One-product events: the product page (event.html for events with sale_mode "product").
   One product, choose how many, one QR code for the whole order, three discounts that stack. */
(function () {
  'use strict';
  const { api, esc, icon, formatDate, money, toast } = CC;
  const $ = id => document.getElementById(id);

  const best = (tiers, n) => tiers.filter(t => n >= t.min).reduce((a, t) => (t.percent > a ? t.percent : a), 0);
  /** Same maths as the server: base x (1 - your quantity %) x (1 - everyone's volume %). */
  function quote(p, qty, others, early) {
    const base = early && p.early_pence != null ? p.early_pence : p.unit_pence;
    const q = best(p.qty_tiers, qty), v = best(p.volume_tiers, others + qty);
    const unit = Math.round(base * (100 - q) / 100 * (100 - v) / 100);
    return { quantity: qty, early, base_pence: base, qty_percent: q, volume_percent: v, unit_pence: unit, total_pence: unit * qty, full_price_pence: p.unit_pence * qty, saving_pence: (p.unit_pence - unit) * qty };
  }
  const many = word => (/(s|x|z|ch|sh)$/.test(word) ? `${word}es` : `${word}s`);
  const plural = (n, word) => `${n} ${n === 1 ? word : many(word)}`;
  const dateTime = s => { const d = new Date(s); return Number.isNaN(d.getTime()) ? s : d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };

  let state = null; // { e, data, qty, reload }

  function render(e, data, reload) {
    const keepQty = state && state.e.id === e.id ? state.qty : null;
    state = { e, data, reload, qty: keepQty || data.my_order?.quantity || 1 };
    $('eventAccess').classList.add('hidden');
    const p = data.product, st = data.stats, u = CC.user;
    const canOrder = !e.is_past && !e.is_cancelled && !e.under_review && !st.sold_out;
    const unit = p.unit_label || 'item';
    const imgs = p.images.length ? p.images : [e.image_url || e.community_image_url].filter(Boolean);

    $('eventContent').innerHTML = `
      <div class="shop-top">
        <div class="shop-gallery">
          <div class="shop-main-img">${imgs[0] ? `<img id="shopMainImg" src="${esc(imgs[0])}" alt="${esc(p.name)}">` : '<div class="shop-noimg">🛍️</div>'}
            ${data.early_open ? '<span class="shop-flag">⏰ Early-bird price</span>' : ''}${st.sold_out ? '<span class="shop-flag is-out">Sold out</span>' : ''}</div>
          ${imgs.length > 1 ? `<div class="shop-thumbs">${imgs.map((src, i) => `<button type="button" class="shop-thumb${i ? '' : ' is-on'}" data-img="${esc(src)}" aria-label="Show photo ${i + 1}"><img src="${esc(src)}" alt=""></button>`).join('')}</div>` : ''}
        </div>
        <div class="shop-info">
          <p class="eyebrow">ONE PRODUCT · ONE QR CODE</p>
          <h1>${esc(p.name)}</h1>
          <p class="shop-at">at <strong>${esc(e.name)}</strong> · <a href="community.html?id=${e.community_id}">${icon(e.community_category)} ${esc(e.community_name)}</a></p>
          <div class="shop-price" id="shopPrice"></div>
          <p class="shop-details">${esc(p.details || e.description || '')}</p>
          <ul class="shop-facts">
            <li>📅 <b>${esc(formatDate(e.event_date))}</b> at ${esc(e.event_time)}</li>
            <li>📍 ${esc(e.venue)}</li>
            <li>🛍️ ${st.left != null ? `<b>${st.left}</b> of ${st.stock} left` : 'Plenty available'}${p.max_per_person ? ` · up to ${p.max_per_person} per person` : ''}</li>
            <li>💷 Reserve now, <b>pay when you collect</b> at the event</li>
          </ul>
        </div>
      </div>

      ${e.is_cancelled ? '<div class="cancelled-banner" role="status"><strong>This event has been cancelled</strong>Orders will not be collected.</div>' : ''}
      ${e.under_review ? '<div class="review-banner" role="status"><strong>🛡️ This event is being reviewed</strong>It is not taking new orders right now.</div>' : ''}

      <section class="shop-deals" aria-labelledby="dealsTitle">
        <h2 id="dealsTitle">Three ways to pay less <small>— they add up</small></h2>
        <div class="deal-grid">
          <article class="deal-card${data.early_open ? ' is-on' : ''}">
            <span class="deal-step">1</span><h3>⏰ Order early</h3>
            ${p.early_pence != null ? `<p class="deal-big">${money(p.early_pence)} <s>${money(p.unit_pence)}</s></p>
              <p>${data.early_open ? `Early-bird price until <b>${esc(dateTime(p.early_until))}</b>` : 'The early-bird price has ended.'}</p>
              ${data.early_open ? `<p class="deal-clock" data-countdown="${esc(p.early_until)}" data-countdown-ended="Early bird has ended"></p>` : ''}
              ${data.my_order?.early ? '<p class="deal-yes">✓ Your order has the early price</p>' : ''}` : '<p>No early-bird price for this event.</p>'}
          </article>
          <article class="deal-card" id="dealQty">
            <span class="deal-step">2</span><h3>🛒 Buy more, pay less</h3>
            ${p.qty_tiers.length ? `<ul class="tier-list">${p.qty_tiers.map(t => `<li data-qty-tier="${t.min}"><span>${plural(t.min, unit)} or more</span><b>${t.percent}% off</b></li>`).join('')}</ul>
              <p class="deal-note" id="qtyNote"></p>` : '<p>Same price however many you buy.</p>'}
          </article>
          <article class="deal-card deal-together${st.volume_percent ? ' is-on' : ''}">
            <span class="deal-step">3</span><h3>👥 Together we save</h3>
            ${p.volume_tiers.length ? volumeBlock(p, st, unit) : '<p>No group discount for this event.</p>'}
          </article>
        </div>
      </section>

      <section class="shop-order" id="shopOrder" aria-labelledby="orderTitle"></section>

      <section class="detail-section shop-share">
        <h2>Bring your friends</h2>
        <p class="muted">Every order brings the price down for everyone${st.next_volume ? ` — just ${plural(st.next_volume.remaining, unit)} until the next drop` : ''}.</p>
        ${CC.shareBar(`${location.origin}/event.html?id=${e.id}`, `I'm ordering ${p.name} at ${e.name}. The more of us order, the cheaper it gets for everyone!`)}
        <div class="event-tools">${!e.is_past ? CC.calendarMenu(e) : ''}</div>
      </section>
      ${!data.is_owner && u?.role !== 'admin' ? '<p class="report-line"><button type="button" class="text-btn report-link" id="reportEvent">⚑ Report this event</button></p>' : ''}`;

    document.querySelectorAll('.shop-thumb').forEach(b => b.addEventListener('click', () => {
      $('shopMainImg').src = b.dataset.img;
      document.querySelectorAll('.shop-thumb').forEach(x => x.classList.toggle('is-on', x === b));
    }));
    $('reportEvent')?.addEventListener('click', () => CC.user ? CC.openReport(e) : Detail.auth.show('login', 'Log in to report this event to the Community Connect team.'));
    renderOrderBox(canOrder);
    paint();
    document.title = `${p.name} · ${e.name} | Community Connect`;
    CC.countdownNow?.();
  }

  function volumeBlock(p, st, unit) {
    const top = p.volume_tiers[p.volume_tiers.length - 1].min;
    const scale = Math.max(top, st.sold) * 1.08;
    const pct = n => Math.min(100, Math.round(n / scale * 100));
    return `<div class="vol-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${top}" aria-valuenow="${st.sold}" aria-label="${st.sold} ordered by everyone">
        <span class="vol-fill" style="width:${pct(st.sold)}%"></span>
        ${p.volume_tiers.map(t => `<span class="vol-mark${st.sold >= t.min ? ' is-hit' : ''}" style="left:${pct(t.min)}%"><i>${t.percent}%</i><em>${t.min}</em></span>`).join('')}
      </div>
      <p class="deal-big vol-count">${st.sold} <small>${st.sold === 1 ? unit : many(unit)} ordered by ${plural(st.buyers, 'person').replace('persons', 'people')}</small></p>
      <p>${st.volume_percent ? `🎉 Everyone is getting <b>${st.volume_percent}% off</b> now.` : 'No group discount unlocked yet.'}
        ${st.next_volume ? `<br><b>${plural(st.next_volume.remaining, unit)} more</b> and everyone gets <b>${st.next_volume.percent}% off</b>.` : '<br>Top discount reached!'}</p>`;
  }

  function renderOrderBox(canOrder) {
    const { e, data } = state, p = data.product, mine = data.my_order, u = CC.user;
    const box = $('shopOrder');
    if (data.is_owner) {
      box.innerHTML = `<div class="owner-strip"><span><b>${data.stats.sold}</b> ${esc(many(p.unit_label || 'item'))} ordered</span><span><b>${data.stats.buyers}</b> orders</span>
        <a href="index.html#my-events" data-orders="${e.id}">📋 See orders</a><a href="checkin.html?event=${e.id}">📷 Scan orders</a><a href="index.html#organizer">Organizer dashboard →</a></div>`;
      return;
    }
    if (u && u.role !== 'participant') {
      box.innerHTML = `<div class="plain-note"><b>${u.role === 'admin' ? 'You are viewing as the admin.' : 'You are signed in as an organizer.'}</b> Orders are placed by participants.</div>`;
      return;
    }
    if (mine && mine.status === 'collected') {
      box.innerHTML = `<h2 id="orderTitle">Your order</h2>${orderCard(mine)}<p class="muted">Collected — enjoy! You paid ${money(mine.total_pence)}.</p>`;
      return;
    }
    const picker = canOrder ? `<div class="qty-row">
        <span class="qty-label">How many ${esc(many(p.unit_label || 'item'))}?</span>
        <div class="qty-picker"><button type="button" class="qty-btn" id="qtyMinus" aria-label="One less">−</button>
          <input id="qtyInput" type="number" inputmode="numeric" min="1" max="${p.max_per_person || 1000}" value="${state.qty}" aria-label="Quantity">
          <button type="button" class="qty-btn" id="qtyPlus" aria-label="One more">+</button></div>
      </div>
      <div class="price-break" id="priceBreak" aria-live="polite"></div>
      <div class="detail-actions"><button class="primary-btn big-btn" type="button" id="placeOrder"></button>
        ${mine ? '<button class="text-btn danger-link" type="button" id="cancelOrder">Cancel my order</button>' : ''}</div>
      <p class="muted small-note">No payment now. You pay when you collect, and the price can still go down if more people order.</p>` :
      `<p class="muted">${e.is_past ? 'Orders have closed — the event has started.' : data.stats.sold_out ? 'Sorry, this product has sold out.' : 'Orders are paused.'}</p>`;
    box.innerHTML = `${mine ? `<h2 id="orderTitle">Your order</h2>${orderCard(mine)}<h3 class="change-title">Change how many</h3>` : `<h2 id="orderTitle">Order yours</h2>`}${picker}`;
    if (!canOrder) return;
    const set = n => {
      const max = p.max_per_person || 1000;
      state.qty = Math.max(1, Math.min(max, Number.isFinite(n) ? Math.round(n) : 1));
      $('qtyInput').value = state.qty;
      paint();
    };
    $('qtyMinus').onclick = () => set(state.qty - 1);
    $('qtyPlus').onclick = () => set(state.qty + 1);
    $('qtyInput').oninput = () => { const n = parseInt($('qtyInput').value, 10); if (n >= 1) { state.qty = Math.min(n, p.max_per_person || 1000); paint(); } };
    $('qtyInput').onchange = () => set(parseInt($('qtyInput').value, 10));
    $('placeOrder').onclick = placeOrder;
    $('cancelOrder')?.addEventListener('click', cancelOrder);
  }

  function orderCard(o) {
    const { e, data } = state, p = data.product;
    return `<div class="qr-ticket order-ticket${o.status === 'collected' ? ' is-used' : ''}" id="orderCard">
      <div class="qr-ticket-code">${CC.qrSvg(o.code)}${o.status === 'collected' ? '<span class="qr-stamp">✓ Collected</span>' : ''}</div>
      <div class="qr-ticket-info">
        <small>${esc(e.name)} · ${esc(formatDate(e.event_date))} ${esc(e.event_time)}</small>
        <strong class="order-qty">${o.quantity} × ${esc(p.name)}</strong>
        <span>${o.status === 'collected' ? 'Paid' : 'To pay at collection'}: <b>${money(o.total_pence)}</b>${o.saving_pence > 0 ? ` <span class="save-pill">you save ${money(o.saving_pence)}</span>` : ''}</span>
        <span>⌖ ${esc(e.venue)}</span>
        <code class="qr-code-text" title="Order code">${esc(o.code)}</code>
        <p class="qr-help">${o.status === 'collected' ? 'This order has been collected.' : `Show this QR code at the event. The organizer scans it and gives you ${plural(o.quantity, p.unit_label)}.`}</p>
        ${o.status !== 'collected' ? `<button class="outline-btn" type="button" id="saveOrderQr">⬇ Save QR</button>` : ''}
      </div>
    </div>`;
  }

  /** Updates the price box, the quantity tiers and the order button for the chosen quantity. */
  function paint() {
    const { data } = state, p = data.product, st = data.stats, mine = data.my_order;
    const others = st.sold - (mine?.quantity || 0);
    const early = mine ? mine.early : data.early_open;
    const q = quote(p, state.qty, others, early);
    const unit = p.unit_label || 'item';
    $('shopPrice').innerHTML = `<span class="price-now">${money(q.unit_pence)}</span><span class="price-per">each</span>
      ${q.unit_pence < p.unit_pence ? `<s class="price-was">${money(p.unit_pence)}</s><span class="save-pill">${Math.round((1 - q.unit_pence / p.unit_pence) * 100)}% off</span>` : ''}`;
    document.querySelectorAll('[data-qty-tier]').forEach(li => li.classList.toggle('is-on', best(p.qty_tiers, state.qty) && Number(li.dataset.qtyTier) === Math.max(...p.qty_tiers.filter(t => state.qty >= t.min).map(t => t.min))));
    const nextQ = p.qty_tiers.find(t => t.min > state.qty);
    if ($('qtyNote')) $('qtyNote').innerHTML = nextQ ? `Add <b>${nextQ.min - state.qty}</b> more for ${nextQ.percent}% off.` : q.qty_percent ? `✓ You have the top quantity discount.` : '';
    $('dealQty')?.classList.toggle('is-on', q.qty_percent > 0);
    const pb = $('priceBreak');
    // Show each discount as money: early → quantity → volume (the rounding difference goes into the last line).
    const afterEarly = q.base_pence * q.quantity;
    const afterQty = Math.round(afterEarly * (100 - q.qty_percent) / 100);
    if (pb) {
      const unlocks = st.next_volume && others + state.qty >= st.next_volume.min && st.sold < st.next_volume.min;
      pb.innerHTML = `<div class="pb-row"><span>${plural(q.quantity, unit)} × ${money(p.unit_pence)}</span><span>${money(q.full_price_pence)}</span></div>
        ${early && p.early_pence != null ? `<div class="pb-row is-save"><span>⏰ Early bird (${money(p.early_pence)} each)</span><span>−${money((p.unit_pence - p.early_pence) * q.quantity)}</span></div>` : ''}
        ${q.qty_percent ? `<div class="pb-row is-save"><span>🛒 Buying ${q.quantity}: ${q.qty_percent}% off</span><span>−${money(afterEarly - afterQty)}</span></div>` : ''}
        ${q.volume_percent ? `<div class="pb-row is-save"><span>👥 Everyone together: ${q.volume_percent}% off</span><span>−${money(afterQty - q.total_pence)}</span></div>` : ''}
        <div class="pb-row pb-total"><span>Total</span><span>${money(q.total_pence)}</span></div>
        ${q.saving_pence > 0 ? `<p class="pb-saving">You save ${money(q.saving_pence)} 🎉</p>` : ''}
        ${unlocks ? `<p class="pb-unlock">✨ Your order unlocks <b>${st.next_volume.percent}% off for everyone!</b></p>` : ''}`;
    }
    const btn = $('placeOrder');
    if (btn) btn.textContent = mine
      ? (state.qty === mine.quantity ? `Keep ${plural(state.qty, unit)}` : `Update to ${plural(state.qty, unit)} · ${money(q.total_pence)}`)
      : `Order ${plural(state.qty, unit)} · ${money(q.total_pence)}`;
    if (btn && mine) btn.disabled = state.qty === mine.quantity;
    $('saveOrderQr')?.addEventListener('click', () => CC.downloadQr?.(mine.code, `order-${mine.code}.png`));
  }

  async function placeOrder() {
    const { e, data } = state;
    if (!CC.user) {
      Detail.auth.show('register', `Create a free account to order ${data.product.name}. It takes one minute.`);
      return;
    }
    const btn = $('placeOrder'); btn.disabled = true;
    const had = !!data.my_order;
    try {
      const d = await api(`/events/${e.id}/order`, { method: 'PUT', body: { quantity: state.qty } });
      CC.celebrate?.(had ? 1800 : 3000);
      toast(d.message, 'success');
      await state.reload();
      if (d.unlocked) {
        CC.modal(`<div class="welcome-pop"><p class="welcome-pop-icon" aria-hidden="true">🎉</p><p class="eyebrow">YOU UNLOCKED IT!</p>
          <h2 class="cc-modal-title">${d.unlocked.percent}% off for everyone</h2>
          <p class="welcome-pop-text">Your order took the group to <b>${d.unlocked.sold}</b>. Everyone who ordered now pays less — including you.</p>
          <div class="detail-actions welcome-pop-actions"><button class="primary-btn" type="button" data-modal-close>Brilliant!</button></div></div>`, 'Group discount unlocked');
      }
      document.getElementById('orderCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  }
  async function cancelOrder() {
    if (!confirm('Cancel your order?')) return;
    try {
      const d = await api(`/events/${state.e.id}/order`, { method: 'DELETE' });
      toast(d.message, 'success');
      state.qty = 1;
      await state.reload();
    } catch (err) { toast(err.message, 'error'); }
  }

  window.ProductPage = {
    async load(e, reload) {
      let data;
      try { data = await api(`/events/${e.id}/product`); } catch (err) {
        if (err.status !== 404) throw err;
        // The organizer published the event but has not added the product yet.
        $('eventAccess').classList.add('hidden');
        $('eventContent').innerHTML = `<div class="detail-body"><p class="eyebrow">ONE PRODUCT · ONE QR CODE</p><h1>${esc(e.name)}</h1>
          <p class="detail-description">${e.is_owner ? 'Your event is published. Add the product people will order — it takes about a minute.' : 'The organizer is still adding the product for this event. Please check back soon.'}</p>
          ${e.is_owner ? `<a class="primary-btn" href="index.html#my-events">🛍️ Add your product</a>` : `<a class="outline-btn" href="community.html?id=${e.community_id}">About ${esc(e.community_name)}</a>`}</div>`;
        return;
      }
      render(e, data, reload);
    }
  };
})();
