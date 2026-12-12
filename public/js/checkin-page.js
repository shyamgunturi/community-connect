/* Door check-in: checkin.html?code=… (opened by scanning a ticket) or checkin.html?event=ID (scanner for one event). */
(function () {
  'use strict';
  const { api, esc, formatDate, toast, setMessage, money } = CC;
  const $ = id => document.getElementById(id);
  const p = CC.params();
  let stream = null, scanning = false, lastCode = '', lastAt = 0, detector = null;
  let events = [];

  const canVibrate = () => !!navigator.vibrate && !!(navigator.userActivation && navigator.userActivation.hasBeenActive);
  const codeFrom = text => {
    const s = String(text || '').trim();
    const m = /[?&]code=(ord-[a-f0-9]{16}|[a-f0-9]{24})/i.exec(s) || /^(ord-[a-f0-9]{16}|[a-f0-9]{24})$/i.exec(s);
    return m ? m[1].toLowerCase() : '';
  };

  function showResult(kind, title, html) {
    const box = $('checkinResult');
    box.className = `checkin-result is-${kind}`;
    box.innerHTML = `<span class="result-icon" aria-hidden="true">${{ ok: '✓', warn: '!', bad: '✕' }[kind]}</span><div><strong>${esc(title)}</strong>${html || ''}</div>`;
    box.classList.remove('hidden');
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------- product orders: scan → see "Priya – 3 boxes" → hand them over → mark collected ----------
  const many = w => (/(s|x|z|ch|sh)$/.test(w) ? `${w}es` : `${w}s`);
  const plural = (n, w) => `${n} ${n === 1 ? w : many(w)}`;
  function showOrder(d, already) {
    const o = d.order, t = d.totals;
    const time = o.collected_at ? new Date(`${o.collected_at.replace(' ', 'T')}Z`).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
    const kind = o.status === 'collected' ? (already ? 'warn' : 'ok') : 'ok';
    const title = o.status === 'collected' ? (already ? `Already collected${time ? ` at ${time}` : ''}` : 'Collected — thank you!') : `Order for ${o.holder_name}`;
    showResult(kind, title, `<div class="order-result">${o.product_image ? `<img src="${esc(o.product_image)}" alt="">` : ''}
        <div><p class="order-big">${esc(o.holder_name)} – ${plural(o.quantity, esc(o.unit_label || 'item'))}</p>
        ${o.status === 'collected'
          ? `<p class="order-pay">${esc(o.product_name)} · ${o.total_pence ? `Paid <b>${money(o.total_pence)}</b>${o.paid_online ? ' online' : ''}` : '<b>Free</b>'}${o.credits_earned_pence ? ` · earned <b>${money(o.credits_earned_pence)}</b> credits` : ''}</p>`
          : o.status === 'paid'
          ? `<p class="order-paid">✅ ${o.total_pence ? `Paid online — <b>${money(o.total_pence)}</b>` : 'Free'} · nothing to take</p>
            ${o.credits_pence ? `<p class="order-earn">💳 They will earn <b>${money(o.credits_pence)}</b> credits</p>` : ''}
            <button class="primary-btn collect-btn" type="button" id="collectOrder">✓ Given ${o.quantity} — mark collected</button>`
          : `<p class="order-pay">${esc(o.product_name)} · Total <b>${money(o.total_pence)}</b> <small>(${money(o.unit_pence)} each)</small></p>
            ${o.credits_usable_pence ? `<label class="use-credits"><input type="checkbox" id="useCredits" checked> Use ${esc(o.holder_name.split(' ')[0])}'s <b>${money(o.credits_usable_pence)}</b> Community Credits</label>` : ''}
            <p class="order-due">Take: <b id="cashDue">${money(o.total_pence - o.credits_usable_pence)}</b></p>
            ${o.credits_pence ? `<p class="order-earn">💳 They will earn <b>${money(o.credits_pence)}</b> credits</p>` : ''}
            <button class="primary-btn collect-btn" type="button" id="collectOrder">✓ Given ${o.quantity} — mark collected</button>`}</div></div>
      <p class="result-count">${t.collected_items} of ${t.items} ${esc(many(o.unit_label || 'item'))} handed out · ${t.collected_orders} of ${t.orders} orders</p>`);
    $('useCredits')?.addEventListener('change', () => { $('cashDue').textContent = money(o.total_pence - ($('useCredits').checked ? o.credits_usable_pence : 0)); });
    $('collectOrder')?.addEventListener('click', async () => {
      $('collectOrder').disabled = true;
      try { const r = await api(`/orders/${o.code}/collect`, { method: 'POST', body: { use_credits: $('useCredits') ? $('useCredits').checked : false } }); showOrder(r, r.already); toast(r.message, 'success'); if (canVibrate()) navigator.vibrate(120); loadEventStats(); }
      catch (err) { showResult('bad', 'Could not mark collected', `<p>${esc(err.message)}</p>`); }
    });
    if ($('eventPick').value !== String(o.event_id)) $('eventPick').value = String(o.event_id);
    loadEventStats();
  }
  async function scanOrder(code) {
    try {
      const d = await api(`/orders/${code}`);
      showOrder(d, d.order.status === 'collected');
      if (canVibrate()) navigator.vibrate(d.order.status === 'collected' ? [80, 60, 80] : 120);
    } catch (err) {
      if (err.status === 401) return needLogin();
      showResult('bad', err.code === 'NOT_YOUR_EVENT' ? 'Order for another organizer\'s event' : 'Order not valid', `<p>${esc(err.message)}</p>`);
      if (canVibrate()) navigator.vibrate([200, 80, 200]);
    }
  }

  async function checkIn(raw) {
    const code = codeFrom(raw);
    if (!code) return showResult('bad', 'Not a Community Connect ticket', '<p>This QR code or text is not a valid ticket or order code.</p>');
    if (code.startsWith('ord-')) return scanOrder(code);
    try {
      const d = await api(`/checkin/${code}`, { method: 'POST' });
      const t = d.ticket;
      const time = t.checked_in_at ? new Date(`${t.checked_in_at.replace(' ', 'T')}Z`).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
      showResult(d.already ? 'warn' : 'ok', d.already ? `Already checked in${time ? ` at ${time}` : ''}` : `Welcome, ${t.holder_name}!`,
        `<p><b>${esc(t.holder_name)}</b> · ${esc(t.event_name)} · ${esc(CC.ticketLabel(t.ticket_type))}${t.amount_pence ? ` ${money(t.amount_pence)}` : ''}<br><small>${esc(t.ticket_number)} · ${esc(formatDate(t.event_date))} ${esc(t.event_time)}</small></p>
         <p class="result-count">${d.stats.checked_in} of ${d.stats.registered} checked in</p>`);
      if (canVibrate()) navigator.vibrate(d.already ? [80, 60, 80] : 120);
      if ($('eventPick').value !== String(t.event_id)) { $('eventPick').value = String(t.event_id); }
      loadEventStats();
    } catch (err) {
      if (err.status === 401) return needLogin();
      const title = err.code === 'NOT_YOUR_EVENT' ? 'Ticket for another organizer\'s event' : err.code === 'CHECKIN_NOT_OPEN' ? 'Check-in not open yet' : 'Ticket not valid';
      showResult('bad', title, `<p>${esc(err.message)}</p>`);
      if (canVibrate()) navigator.vibrate([200, 80, 200]);
    }
  }

  // ---------- camera scanner (BarcodeDetector, built into Chrome, Edge and Android browsers) ----------
  async function startScan() {
    if (!('BarcodeDetector' in window)) {
      $('scanSupport').textContent = 'This browser cannot scan with the camera. Use your phone\'s camera app to scan the QR code (it opens this page), or type the code.';
      return;
    }
    try {
      detector = detector || new window.BarcodeDetector({ formats: ['qr_code'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    } catch (err) {
      $('scanSupport').textContent = err.name === 'NotAllowedError' ? 'Camera permission was blocked. Allow the camera in the address bar and try again.' : 'No camera could be opened on this device.';
      return;
    }
    const video = $('scanVideo');
    video.srcObject = stream;
    await video.play();
    scanning = true;
    $('scannerFrame').classList.add('is-live');
    $('startScan').classList.add('hidden'); $('stopScan').classList.remove('hidden');
    $('scanSupport').textContent = 'Point the camera at the QR code on the ticket.';
    loop();
  }
  async function loop() {
    if (!scanning) return;
    try {
      const codes = await detector.detect($('scanVideo'));
      const value = codes[0] && codes[0].rawValue;
      if (value && (value !== lastCode || Date.now() - lastAt > 4000)) {
        lastCode = value; lastAt = Date.now();
        await checkIn(value);
      }
    } catch { /* frame not ready */ }
    setTimeout(loop, 300);
  }
  function stopScan() {
    scanning = false;
    stream?.getTracks().forEach(t => t.stop());
    stream = null;
    $('scannerFrame').classList.remove('is-live');
    $('startScan').classList.remove('hidden'); $('stopScan').classList.add('hidden');
  }

  // ---------- event picker and live counts ----------
  async function loadEvents() {
    try {
      events = (await api('/organizer/events')).events.filter(e => !e.is_past || e.checkin_open).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    } catch { events = []; }
    const now = events.filter(e => e.checkin_open && !e.is_past);
    $('eventPick').innerHTML = '<option value="">Choose one of your events…</option>' + events.filter(e => !e.is_past).map(e =>
      `<option value="${e.id}">${e.sale_mode === 'product' ? '🛍️ ' : ''}${esc(e.name)} — ${esc(formatDate(e.event_date, { short: true }))} ${esc(e.event_time)}${e.sale_mode === 'product' ? ' · orders' : e.checkin_open ? ' · check-in open' : ''}</option>`).join('');
    const want = p.get('event') || (now[0] && now[0].id);
    if (want) $('eventPick').value = String(want);
    loadEventStats();
  }
  async function loadEventStats() {
    const id = $('eventPick').value;
    if (!id) { $('eventStats').innerHTML = ''; $('recentList').innerHTML = ''; return; }
    const picked = events.find(e => String(e.id) === String(id));
    if (picked && picked.sale_mode === 'product') {
      try {
        const d = await api(`/events/${id}/orders`);
        const t = d.totals, unit = d.product.unit_label || 'item';
        const pct = t.items ? Math.round(t.collected_items / t.items * 100) : 0;
        $('eventStats').innerHTML = `<div class="stat-row"><b>${t.collected_items}</b><span>of ${t.items} ${esc(many(unit))} handed out</span></div>
          <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Handed out"><span style="width:${pct}%"></span></div>
          <small class="muted">${t.orders} orders · about ${money(t.expected_pence)} to collect. Scan an order QR to see how many to give.</small>`;
        const recent = d.orders.filter(o => o.status === 'collected').sort((a, b) => String(b.collected_at).localeCompare(String(a.collected_at))).slice(0, 6);
        $('recentList').innerHTML = recent.length ? `<h3>Recently collected</h3>${recent.map(o => `<div class="recent-item"><span>✓ ${esc(o.holder_name)} – ${o.quantity}</span><small>${o.collected_at ? new Date(`${o.collected_at.replace(' ', 'T')}Z`).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : ''}</small></div>`).join('')}` : '';
      } catch (err) { $('eventStats').innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
      return;
    }
    try {
      const { event: e, attendees } = await api(`/events/${id}/attendees`);
      const done = attendees.filter(a => a.attended);
      const pct = attendees.length ? Math.round(done.length / attendees.length * 100) : 0;
      $('eventStats').innerHTML = `<div class="stat-row"><b>${done.length}</b><span>of ${attendees.length} checked in</span></div>
        <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Checked in"><span style="width:${pct}%"></span></div>
        <small class="muted">${e.checkin_open ? 'Check-in is open.' : 'Check-in opens 36 hours before the event starts.'}</small>`;
      const recent = done.slice().sort((a, b) => String(b.checked_in_at).localeCompare(String(a.checked_in_at))).slice(0, 6);
      $('recentList').innerHTML = recent.length ? `<h3>Recently checked in</h3>${recent.map(a => `<div class="recent-item"><span>✓ ${esc(a.name)}</span><small>${a.checked_in_at ? new Date(`${a.checked_in_at.replace(' ', 'T')}Z`).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : ''}</small></div>`).join('')}` : '';
    } catch (err) { $('eventStats').innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
  }

  // ---------- login ----------
  function needLogin(message) {
    $('checkinTools').classList.add('hidden');
    $('checkinLogin').classList.remove('hidden');
    if (message) setMessage($('ciLoginMsg'), message, 'error');
    $('ciEmail').focus();
    CC.mountGoogle($('ciGoogle'), { getRole: () => 'organizer', onAuthed: () => ready(), onError: msg => setMessage($('ciLoginMsg'), msg, 'error') });
  }
  async function ready() {
    Detail.renderAccount(start);
    const u = CC.user;
    if (!u) return needLogin(p.get('code') ? 'Log in as the event organizer to check this ticket in.' : '');
    if (u.role !== 'organizer') return needLogin('This is a participant account. Only the event organizer can check tickets in. Show your QR code to them at the door.');
    $('checkinLogin').classList.add('hidden');
    $('checkinTools').classList.remove('hidden');
    $('scanSupport').textContent = 'BarcodeDetector' in window ? '' : 'Tip: this browser cannot use the camera scanner — scan with your phone camera app instead, or type the code.';
    await loadEvents();
    const code = p.get('code');
    if (code) {
      await checkIn(code);
      history.replaceState(null, '', 'checkin.html');
    }
  }
  async function start() { try { await CC.loadUser(); } catch { /* offline */ } await ready(); }

  $('checkinLoginForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('ciLoginBtn').disabled = true;
    setMessage($('ciLoginMsg'), 'Signing in…');
    try {
      const d = await api('/auth/login', { method: 'POST', body: { email: $('ciEmail').value.trim(), password: $('ciPassword').value, role: 'organizer' } });
      CC.setSession(d.token, d.user);
      setMessage($('ciLoginMsg'), '');
      toast(`Welcome back, ${d.user.name.split(' ')[0]}.`, 'success');
      await ready();
    } catch (err) { setMessage($('ciLoginMsg'), err.message, 'error'); }
    finally { $('ciLoginBtn').disabled = false; }
  });
  $('manualForm').addEventListener('submit', e => { e.preventDefault(); checkIn($('manualCode').value); $('manualCode').value = ''; });
  $('startScan').onclick = startScan;
  $('stopScan').onclick = stopScan;
  $('eventPick').onchange = loadEventStats;
  window.addEventListener('pagehide', stopScan);
  setInterval(() => { if (!document.hidden && $('eventPick').value) loadEventStats(); }, 15000);
  start();
})();
