/* One-product events: the product page (event.html for events with sale_mode "product").
   One product, choose how many, one QR code for the whole order, three discounts that stack. */
(function () {
  'use strict';
  const { api, esc, icon, formatDate, money, toast } = CC;
  const $ = id => document.getElementById(id);

  const best = (tiers, n) => tiers.filter(t => n >= t.min).reduce((a, t) => (t.percent > a ? t.percent : a), 0);
  /** Same maths as the server: base x (1 - your quantity %) x (1 - everyone's volume %). */
  /** Same maths as the server (src/shop.js): time stage x quantity x group; as a lower price or as credits; plus the members' reward. */
  function quote(p, qty, others, timePercent, promoPercent = 0) {
    const q = best(p.qty_tiers, qty);
    const g = p.community_mode === 'group' ? Math.max(p.community_percent || 0, best(p.volume_tiers, others + qty)) : 0;
    const full = p.unit_pence * qty;
    const dUnit = Math.round(p.unit_pence * (100 - timePercent) / 100 * (100 - q) / 100 * (100 - g) / 100 * (100 - promoPercent) / 100);
    const discounted = dUnit * qty;
    const pay = discounted;
    const m = p.community_mode === 'members' ? p.member_percent : 0;
    const memberCredits = Math.round(pay * m / 100);
    return { quantity: qty, time_percent: timePercent, qty_percent: q, group_percent: g, member_percent: m, unit_pence: dUnit,
      total_pence: pay, full_price_pence: full, discount_pence: full - discounted, saving_pence: full - pay, member_credits_pence: memberCredits,
      credits_pence: memberCredits };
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
    const canOrder = !(e.is_over ?? e.is_past) && !e.is_cancelled && !e.under_review && !st.sold_out;
    const unit = p.unit_label || 'item';
    const imgs = p.images.length ? p.images : [e.image_url || e.community_image_url].filter(Boolean);

    $('eventContent').innerHTML = `
      <div class="shop-top">
        <div class="shop-gallery">
          <div class="shop-main-img">${imgs[0] ? `<img id="shopMainImg" src="${esc(imgs[0])}" alt="${esc(p.name)}">` : '<div class="shop-noimg">🛍️</div>'}
            ${data.current_stage ? `<span class="shop-flag">⏰ ${esc(data.current_stage.name)} · ${data.current_stage.percent}% off</span>` : ''}${st.sold_out ? '<span class="shop-flag is-out">Sold out</span>' : ''}</div>
          ${imgs.length > 1 ? `<div class="shop-thumbs">${imgs.map((src, i) => `<button type="button" class="shop-thumb${i ? '' : ' is-on'}" data-img="${esc(src)}" aria-label="Show photo ${i + 1}"><img src="${esc(src)}" alt=""></button>`).join('')}</div>` : ''}
        </div>
        <div class="shop-info">
          <p class="eyebrow">${p.is_ticket ? 'TICKETS · ONE QR CODE' : 'ONE PRODUCT · ONE QR CODE'}</p>
          <h1>${esc(p.is_ticket ? e.name : p.name)}</h1>
          <p class="shop-at">${p.is_ticket ? `${esc(p.name)} · ` : `at <strong>${esc(e.name)}</strong> · `}<a href="community.html?id=${e.community_id}">${icon(e.community_category)} ${esc(e.community_name)}</a></p>
          <div class="shop-price" id="shopPrice"></div>
          <p class="shop-details">${esc(p.details || e.description || '')}</p>
          ${p.details && e.description && e.description !== p.details ? `<p class="shop-about"><b>About the event:</b> ${esc(e.description)}</p>` : ''}
          <ul class="shop-facts">
            <li>📅 <b>${esc(formatDate(e.event_date))}</b> at ${esc(e.time_range || e.event_time)}</li>
            <li>📍 ${esc(e.venue)}</li>
            <li>${p.is_ticket ? '🎟️' : '🛍️'} ${st.left != null ? `<b>${st.left}</b> of ${st.stock} left` : 'Plenty available'}${p.max_per_person ? ` · up to ${p.max_per_person} per person` : ''}</li>
            <li>${!p.unit_pence ? '🎉 <b>Free</b> — just reserve your place' : p.payment_mode === 'online' ? '💳 <b>Pay by card</b> when you order — your QR code is ready straight away' : '💷 Reserve now, <b>pay when you collect</b> at the event'}</li>
          </ul>
        </div>
      </div>

      ${!(e.is_over ?? e.is_past) && !e.is_cancelled ? `<div class="countdown-banner shop-countdown"><div class="cd-block"><span class="cd-label">🗓 Event starts in</span><span class="cd-clock" data-countdown="${esc(e.starts_at)}" data-countdown-style="blocks" data-countdown-ended="Happening now"></span></div></div>` : ''}
      ${e.is_cancelled ? `<div class="cancelled-banner" role="status"><strong>This event has been cancelled</strong>Everyone who paid online is refunded in full.</div>` : ''}
      ${e.under_review ? '<div class="review-banner" role="status"><strong>🛡️ This event is being reviewed</strong>It is not taking new orders right now.</div>' : ''}

      ${p.unit_pence ? `<div class="pay-banner ${p.payment_mode}"><span aria-hidden="true">${p.payment_mode === 'online' ? '💳' : '💷'}</span><div>
        <strong>${p.payment_mode === 'online' ? 'Pay by card when you order' : 'Pay when you collect at the event'}</strong>
        ${p.payment_mode === 'online' ? `Your QR code is ready straight away.${p.community_mode === 'group' ? ' If the group reaches a new milestone after you pay, the difference comes back to you as Community Credits — so everyone gets the same discount.' : ''}` : 'Reserve now; the price you pay is worked out when you collect.'}</div></div>` : ''}
      ${data.my_credits_pence > 0 ? `<p class="credits-have">💳 You have <b>${money(data.my_credits_pence)}</b> in ${esc(e.community_name)} credits. ${p.payment_mode === 'online' ? 'You can use them when you pay.' : 'They are taken off when you collect.'}</p>` : ''}

      ${p.time_tiers.length ? timelineBlock(data, e) : ''}

      <section class="shop-deals" aria-labelledby="dealsTitle">
        <h2 id="dealsTitle">More ways to save <small>— they add up</small></h2>
        <div class="deal-grid">
          <article class="deal-card" id="dealQty">
            <span class="deal-step">2</span><h3>🛒 Buy more, pay less</h3>
            ${p.qty_tiers.length ? `<ul class="tier-list">${p.qty_tiers.map(t => `<li data-qty-tier="${t.min}"><span>${plural(t.min, unit)} or more</span><b>${t.percent}% off</b></li>`).join('')}</ul>
              <p class="deal-note" id="qtyNote"></p>` : '<p>Same price however many you buy.</p>'}
          </article>
          ${p.community_mode === 'group' ? `<article class="deal-card deal-together${st.volume_percent ? ' is-on' : ''}">
            <span class="deal-step">3</span><h3>👥 Together we save</h3>
            ${p.volume_tiers.length ? volumeBlock(p, st, unit) : p.community_percent ? `<p>🤝 <b>Everyone gets ${p.community_percent}% off</b>, because it's a community.</p>` : '<p>No group discount for this event.</p>'}
          </article>` : p.community_mode === 'members' ? `<article class="deal-card deal-members is-on">
            <span class="deal-step">3</span><h3>🤝 Members' reward</h3>
            <p class="deal-big">${p.member_percent}% <small>back as credits</small></p>
            <p>Every member of <b>${esc(e.community_name)}</b> earns ${p.member_percent}% of what they pay as Community Credits — on every order, from the very first ${esc(unit)}. Everyone gets it, together.</p>
            <p class="deal-note">${plural(st.buyers, 'member')} ${st.buyers === 1 ? 'has' : 'have'} ordered so far.</p>
          </article>` : ''}
        </div>
      </section>

      <section class="shop-order" id="shopOrder" aria-labelledby="orderTitle"></section>

      <section class="detail-section shop-share">
        <h2>Bring your friends</h2>
        <p class="muted">${p.community_mode === 'group' ? `Every order brings the price down for everyone${st.next_volume ? ` — just ${plural(st.next_volume.remaining, unit)} until the next drop` : ''}.` : `Invite friends to join ${esc(e.community_name)} and order together.`}</p>
        ${CC.shareBar(`${location.origin}/event.html?id=${e.id}`, `I'm ordering ${p.name} at ${e.name}${p.community_mode === 'group' ? '. The more of us order, the cheaper it gets for everyone!' : ' — come and join us!'}`)}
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

  /** The time stages on a line: Early bird → Mid bird → Late bird → Normal price → Event day. */
  function timelineBlock(data, e) {
    const p = data.product, cur = data.current_stage, mine = data.my_order;
    const stages = [...p.time_tiers.map(t => ({ ...t })), { name: 'Normal price', until: data.event_start, percent: 0, normal: true }];
    let from = null;
    const cells = stages.map(t => {
      const ended = data.now > t.until;
      const isNow = cur ? cur.until === t.until && cur.name === t.name : (t.normal && !ended);
      const html = `<li class="tl-stage${ended ? ' is-past' : ''}${isNow ? ' is-now' : ''}${mine && mine.stage === t.name ? ' is-mine' : ''}">
        <span class="tl-dot" aria-hidden="true"></span>
        <b class="tl-name">${esc(t.name)}</b>
        <span class="tl-off">${t.percent ? `${t.percent}% off` : 'Full price'}</span>
        <small class="tl-when">${from ? `${esc(shortDate(from))} – ` : 'Until '}${esc(shortDate(t.until))}</small>
        ${isNow ? `<span class="tl-here">You are here</span>${t.normal ? '' : `<small class="tl-clock" data-countdown="${esc(t.until)}" data-countdown-ended="This stage has ended"></small>`}` : ended ? '<small class="tl-ended">Ended</small>' : ''}
        ${mine && mine.stage === t.name ? '<small class="tl-mine">✓ Your order</small>' : ''}
      </li>`;
      from = t.until;
      return html;
    }).join('');
    return `<section class="shop-timeline" aria-labelledby="tlTitle">
      <h2 id="tlTitle"><span class="deal-step-inline">1</span> ⏰ The earlier you order, the more you save</h2>
      <ol class="tl">${cells}<li class="tl-stage tl-event"><span class="tl-dot" aria-hidden="true"></span><b class="tl-name">🎉 Event day</b><small class="tl-when">${esc(formatDate(e.event_date))} · ${esc(e.time_range || e.event_time)}</small><span class="tl-off">Collect &amp; pay</span></li></ol>
      ${mine && mine.stage ? `<p class="deal-yes">✓ Your order keeps the ${esc(mine.stage)} discount (${mine.time_percent}% off), even after it ends.</p>` : cur ? `<p class="muted">Order now to lock in <b>${cur.percent}% off</b>.</p>` : ''}
    </section>`;
  }
  const shortDate = s => { const d = new Date(s); return Number.isNaN(d.getTime()) ? s : d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };

  function volumeBlock(p, st, unit) {
    const top = p.volume_tiers[p.volume_tiers.length - 1].min;
    const scale = Math.max(top, st.sold) * 1.08;
    const pct = n => Math.min(100, Math.round(n / scale * 100));
    return `<div class="vol-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${top}" aria-valuenow="${st.sold}" aria-label="${st.sold} ordered by everyone">
        <span class="vol-fill" style="width:${pct(st.sold)}%"></span>
        ${p.volume_tiers.map(t => `<span class="vol-mark${st.sold >= t.min ? ' is-hit' : ''}" style="left:${pct(t.min)}%"><i>${t.percent}%</i><em>${t.min}</em></span>`).join('')}
      </div>
      <p class="deal-big vol-count">${st.sold} <small>${st.sold === 1 ? unit : many(unit)} ordered by ${plural(st.buyers, 'person').replace('persons', 'people')}</small></p>
      ${p.community_percent ? `<p>🤝 <b>Everyone gets ${p.community_percent}% off from the first order</b>, because it's a community.</p>` : ''}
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
      box.innerHTML = `<h2 id="orderTitle">Your order</h2>${orderCard(mine)}<p class="muted">Collected — enjoy!${mine.total_pence ? ` You paid ${money(mine.total_pence)}.` : ''}</p>`;
      return;
    }
    if (mine && mine.status === 'paid') {
      box.innerHTML = `<h2 id="orderTitle">Your order</h2>${orderCard(mine)}<p class="muted">${mine.total_pence ? `Paid ✓ ${money(mine.total_pence)}.` : 'Confirmed ✓'} To change your order, please contact the organizer.</p>`;
      return;
    }
    if (mine && mine.status === 'pending') {
      box.innerHTML = `<h2 id="orderTitle">Your order</h2><div class="plain-note"><b>Payment not finished.</b> ${mine.quantity} × ${esc(p.name)} is held for you for a few minutes.</div>
        <div class="detail-actions"><a class="primary-btn big-btn" href="checkout.html?order=${encodeURIComponent(mine.payment_ref)}">💳 Finish paying ${money(mine.total_pence)}</a>
        <button class="text-btn danger-link" type="button" id="cancelOrder">Cancel</button></div>`;
      $('cancelOrder').addEventListener('click', cancelOrder);
      return;
    }
    const picker = canOrder ? `${p.max_per_person === 1 ? `<p class="qty-label">1 ${esc(p.unit_label || 'item')} per person</p>` : `<div class="qty-row">
        <span class="qty-label">How many ${esc(many(p.unit_label || 'item'))}?${p.max_per_person ? ` <small>(up to ${p.max_per_person})</small>` : ''}</span>
        <div class="qty-picker"><button type="button" class="qty-btn" id="qtyMinus" aria-label="One less">−</button>
          <input id="qtyInput" type="number" inputmode="numeric" min="1" max="${p.max_per_person || 1000}" value="${state.qty}" aria-label="Quantity">
          <button type="button" class="qty-btn" id="qtyPlus" aria-label="One more">+</button></div>
      </div>`}
      <div class="price-break" id="priceBreak" aria-live="polite"></div>
      ${p.unit_pence ? `<form class="promo-form" id="promoForm" novalidate><label for="promoInput">Promo code</label><input id="promoInput" autocomplete="off" placeholder="e.g. STUDENT20" value="${esc(state.promo?.code || '')}"><button class="outline-btn" type="submit">Apply</button><span id="promoMsg" role="status">${state.promo ? `✓ ${esc(state.promo.code)} applied — ${state.promo.percent}% off` : ''}</span></form>` : ''}
      ${data.my_credits_pence > 0 && p.payment_mode === 'online' && p.unit_pence ? `<label class="use-credits"><input type="checkbox" id="useCredits" checked> Use my <b>${money(data.my_credits_pence)}</b> Community Credits</label>` : ''}
      <div class="detail-actions"><button class="primary-btn big-btn" type="button" id="placeOrder"></button>
        ${mine ? '<button class="text-btn danger-link" type="button" id="cancelOrder">Cancel my order</button>' : ''}</div>
      <p class="muted small-note">${!p.unit_pence ? 'Free — your QR code is ready straight away.' : p.payment_mode === 'online' ? 'You pay securely by card on the next step.' : `No payment now. You pay when you collect${p.community_mode === 'group' ? ', and the price can still go down if more people order' : ''}.`}</p>` :
      `<p class="muted">${(e.is_over ?? e.is_past) ? 'Orders have closed — the event has ended.' : data.stats.sold_out ? 'Sorry, this product has sold out.' : 'Orders are paused.'}</p>`;
    box.innerHTML = `${mine ? `<h2 id="orderTitle">Your order</h2>${orderCard(mine)}<h3 class="change-title">Change how many</h3>` : `<h2 id="orderTitle">Order yours</h2>`}${picker}`;
    if (!canOrder) return;
    const set = n => {
      const max = p.max_per_person || 1000;
      state.qty = Math.max(1, Math.min(max, Number.isFinite(n) ? Math.round(n) : 1));
      if ($('qtyInput')) $('qtyInput').value = state.qty;
      paint();
    };
    if ($('qtyInput')) {
      $('qtyMinus').onclick = () => set(state.qty - 1);
      $('qtyPlus').onclick = () => set(state.qty + 1);
      $('qtyInput').oninput = () => { const n = parseInt($('qtyInput').value, 10); if (n >= 1) { state.qty = Math.min(n, p.max_per_person || 1000); paint(); } };
      $('qtyInput').onchange = () => set(parseInt($('qtyInput').value, 10));
    } else state.qty = 1;
    $('placeOrder').onclick = placeOrder;
    $('cancelOrder')?.addEventListener('click', cancelOrder);
    $('promoForm')?.addEventListener('submit', async ev => {
      ev.preventDefault();
      const code = $('promoInput').value.trim();
      if (!code) { state.promo = null; $('promoMsg').textContent = ''; paint(); return; }
      try {
        const d = await api(`/events/${e.id}/promo?code=${encodeURIComponent(code)}`);
        state.promo = d.promo;
        $('promoMsg').textContent = `✓ ${d.promo.code} applied — ${d.promo.percent}% off`;
        $('promoMsg').className = 'ok';
      } catch (err) {
        state.promo = null;
        $('promoMsg').textContent = err.message;
        $('promoMsg').className = 'error';
      }
      paint();
    });
  }

  function orderCard(o) {
    const { e, data } = state, p = data.product;
    return `<div class="qr-ticket order-ticket${o.status === 'collected' ? ' is-used' : ''}" id="orderCard">
      <div class="qr-ticket-code">${CC.qrSvg(o.code)}${o.status === 'collected' ? '<span class="qr-stamp">✓ Collected</span>' : ''}</div>
      <div class="qr-ticket-info">
        <small>${esc(e.name)} · ${esc(formatDate(e.event_date))} ${esc(e.time_range || e.event_time)}</small>
        <strong class="order-qty">${o.quantity} × ${esc(p.name)}</strong>
        <span>${!o.total_pence ? '<b>Free</b>' : `${o.status === 'reserved' ? 'To pay at collection' : 'Paid'}: <b>${money(o.total_pence)}</b>`}${o.topup_pence ? ` <span class="save-pill credit-pill">💳 ${money(o.topup_pence)} back (group discount)</span>` : ''}${o.saving_pence > 0 ? ` <span class="save-pill">you save ${money(o.saving_pence)}</span>` : ''}${o.credits_pence > 0 ? ` <span class="save-pill credit-pill">💳 ${o.status === 'collected' ? 'earned' : 'earn'} ${money(o.credits_pence)} credits</span>` : ''}</span>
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
    const timePercent = mine ? (mine.time_percent || 0) : (data.current_stage ? data.current_stage.percent : 0);
    const stageName = mine ? mine.stage : data.current_stage?.name;
    const promoPct = mine ? (mine.promo_percent || 0) : (state.promo?.percent || 0);
    const q = quote(p, state.qty, others, timePercent, promoPct);
    const unit = p.unit_label || 'item';
    const asCredits = false;
    const each = Math.round((q.full_price_pence - q.discount_pence) / q.quantity);
    $('shopPrice').innerHTML = asCredits
      ? `<span class="price-now">${money(p.unit_pence)}</span><span class="price-per">each</span>${q.credits_pence ? `<span class="save-pill credit-pill">💳 earn ${money(Math.round(q.credits_pence / q.quantity))} credits each</span>` : ''}`
      : `<span class="price-now">${money(q.unit_pence)}</span><span class="price-per">each</span>
        ${q.unit_pence < p.unit_pence ? `<s class="price-was">${money(p.unit_pence)}</s><span class="save-pill">${Math.round((1 - q.unit_pence / p.unit_pence) * 100)}% off</span>` : ''}
        ${q.member_credits_pence ? `<span class="save-pill credit-pill">💳 + ${p.member_percent}% back</span>` : ''}`;
    document.querySelectorAll('[data-qty-tier]').forEach(li => li.classList.toggle('is-on', best(p.qty_tiers, state.qty) && Number(li.dataset.qtyTier) === Math.max(...p.qty_tiers.filter(t => state.qty >= t.min).map(t => t.min))));
    const nextQ = p.qty_tiers.find(t => t.min > state.qty);
    if ($('qtyNote')) $('qtyNote').innerHTML = nextQ ? `Add <b>${nextQ.min - state.qty}</b> more for ${nextQ.percent}% off.` : q.qty_percent ? `✓ You have the top quantity discount.` : '';
    $('dealQty')?.classList.toggle('is-on', q.qty_percent > 0);
    const pb = $('priceBreak');
    // Each discount as money, in order: time stage → quantity → group (the rounding difference goes into the last line).
    const full = q.full_price_pence;
    const afterTime = Math.round(full * (100 - q.time_percent) / 100);
    const afterQty = Math.round(afterTime * (100 - q.qty_percent) / 100);
    const afterGroup = Math.round(afterQty * (100 - q.group_percent) / 100);
    const tag = asCredits ? ' <em>as credits</em>' : '';
    if (pb) {
      const unlocks = st.next_volume && others + state.qty >= st.next_volume.min && st.sold < st.next_volume.min;
      pb.innerHTML = `<div class="pb-row"><span>${plural(q.quantity, unit)} × ${money(p.unit_pence)}</span><span>${money(full)}</span></div>
        ${q.time_percent ? `<div class="pb-row is-save"><span>⏰ ${esc(stageName || 'Early order')}: ${q.time_percent}% off${tag}</span><span>−${money(full - afterTime)}</span></div>` : ''}
        ${q.qty_percent ? `<div class="pb-row is-save"><span>🛒 Buying ${q.quantity}: ${q.qty_percent}% off${tag}</span><span>−${money(afterTime - afterQty)}</span></div>` : ''}
        ${q.group_percent ? `<div class="pb-row is-save"><span>👥 ${q.group_percent > (p.community_percent || 0) ? 'Everyone together' : 'Community discount'}: ${q.group_percent}% off${tag}</span><span>−${money(afterQty - afterGroup)}</span></div>` : ''}
        ${promoPct ? `<div class="pb-row is-save"><span>🏷️ Promo ${esc(mine ? mine.promo_code || '' : state.promo.code)}: ${promoPct}% off</span><span>−${money(afterGroup - q.total_pence)}</span></div>` : ''}
        <div class="pb-row pb-total"><span>${p.payment_mode === 'online' ? 'You pay now by card' : 'You pay at collection'}</span><span>${money(q.total_pence)}</span></div>
        ${asCredits && q.discount_pence ? `<div class="pb-row is-credit"><span>💳 Your discounts, back as credits</span><span>+${money(q.discount_pence)}</span></div>` : ''}
        ${q.member_credits_pence ? `<div class="pb-row is-credit"><span>🤝 Members' reward: ${q.member_percent}% back</span><span>+${money(q.member_credits_pence)}</span></div>` : ''}
        ${q.credits_pence ? `<p class="pb-saving">You earn <b>${money(q.credits_pence)}</b> Community Credits 🎉</p>` : q.saving_pence > 0 ? `<p class="pb-saving">You save ${money(q.saving_pence)} 🎉</p>` : ''}
        ${data.my_credits_pence > 0 ? `<p class="muted small-note">Your ${money(data.my_credits_pence)} credits can pay part of this when you collect.</p>` : ''}
        ${unlocks ? `<p class="pb-unlock">✨ Your order unlocks <b>${st.next_volume.percent}% off for everyone!</b></p>` : ''}`;
    }
    void each;
    const btn = $('placeOrder');
    const verb = !p.unit_pence ? 'Get' : p.payment_mode === 'online' ? 'Pay for' : 'Order';
    if (btn) btn.textContent = mine
      ? (state.qty === mine.quantity ? `Keep ${plural(state.qty, unit)}` : `Update to ${plural(state.qty, unit)} · ${money(q.total_pence)}`)
      : `${verb} ${plural(state.qty, unit)}${p.unit_pence ? ` · ${money(q.total_pence)}` : ' — free'}`;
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
      const d = await api(`/events/${e.id}/order`, { method: 'PUT', body: { quantity: state.qty, use_credits: $('useCredits') ? $('useCredits').checked : false, promo_code: state.promo?.code || undefined } });
      if (d.checkout_url) { location.href = d.checkout_url; return; }
      if (!had) { CC.refreshSummary?.(); location.href = `going.html?event=${e.id}`; return; }
      CC.celebrate?.(had ? 1800 : 3000);
      CC.refreshSummary?.();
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
      CC.refreshSummary?.();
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
      if (CC.params().get('paid') === '1' && data.my_order && data.my_order.status === 'paid') {
        CC.celebrate?.(3000);
        toast('Payment received — your QR code is ready.', 'success');
        CC.refreshSummary?.();
        try { history.replaceState(null, '', `event.html?id=${e.id}`); } catch { /* ignore */ }
        setTimeout(() => document.getElementById('orderCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 400);
      }
    }
  };
})();
