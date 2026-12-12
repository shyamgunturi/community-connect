/* My tickets: tickets.html — every upcoming QR ticket on one page. Saved on this device so it also works offline. */
(function () {
  'use strict';
  const { api, esc, plural, toast } = CC;
  const $ = id => document.getElementById(id);

  const whenSaved = iso => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ticketOf = (e, user) => ({
    code: e.ticket.code, event_name: e.name, community_name: e.community_name, event_date: e.event_date, event_time: e.time_range || e.event_time,
    venue: e.venue, holder: user?.name, ticket_number: user ? `CC-${String(e.id).padStart(4, '0')}-${String(user.id).padStart(5, '0')}` : '',
    ticket_type: e.ticket.type, amount_pence: e.ticket.amount, checked_in: e.ticket.checked_in
  });

  function render(saved, { offline = false } = {}) {
    const list = $('ticketsList');
    if (!saved || !saved.events.length) {
      $('ticketsStatus').textContent = offline ? 'You are offline and no tickets are saved on this device yet.' : 'No upcoming tickets.';
      list.innerHTML = `<div class="empty-inline"><strong>${offline ? 'Open this page once with a connection' : 'You have no upcoming tickets'}</strong>
        <p>${offline ? 'Tickets are saved on your phone the first time you open My tickets online.' : 'Book an event and its QR ticket appears here.'}</p>
        ${offline ? '' : '<a class="primary-btn" href="index.html#events">Find events</a>'}</div>`;
      return;
    }
    if (offline && saved.user && !CC.user) $('detailAccount').innerHTML = `<span class="account-label">Hi, ${esc(saved.user.name.split(' ')[0])} <small class="role-badge">offline</small></span>`;
    $('ticketsStatus').innerHTML = offline
      ? `<span class="offline-pill">● Offline</span> Showing ${plural(saved.events.length, 'ticket')} saved on this device on ${esc(whenSaved(saved.saved_at))}. They still scan at the door.`
      : `${plural(saved.events.length, 'upcoming ticket')} · <span class="saved-pill">✓ Saved on this device for offline use</span>`;
    list.innerHTML = saved.events.map((e, i) => `<article class="ticket-entry">
        ${CC.ticketCard(ticketOf(e, saved.user))}
        ${e.under_review ? '<p class="review-note">This event is being reviewed by the Community Connect team. Your ticket is still valid.</p>' : ''}
        <div class="detail-actions"><button class="primary-btn" type="button" data-full="${i}">⛶ Show at the door</button>
          ${offline ? '' : `${CC.calendarMenu(e)}<a class="outline-btn" href="event.html?id=${e.id}">Event page</a>`}</div>
      </article>`).join('');
    list.onclick = ev => {
      const b = ev.target.closest('[data-full]');
      if (b) CC.openTicket(ticketOf(saved.events[Number(b.dataset.full)], saved.user));
    };
  }

  // ---------- product orders (one QR code per order, e.g. "3 × Chocolate box") ----------
  const ORDERS_KEY = 'cc_offline_orders';
  function renderOrders(orders) {
    let box = $('ordersList');
    if (!box) { box = document.createElement('div'); box.id = 'ordersList'; $('ticketsList').before(box); }
    // Paid / reserved orders show in the main tickets list (their order is their ticket); only unfinished payments here.
    const up = (orders || []).filter(o => o.status === 'pending');
    box.innerHTML = up.length ? `<h2 class="orders-heading">⏳ Payment not finished</h2>${up.map((o, i) => `<article class="ticket-entry">
        ${CC.ticketCard({ code: o.code, event_name: `${o.quantity} × ${o.product_name}`, community_name: o.event_name, event_date: o.event_date, event_time: o.event_time, venue: o.venue, holder: CC.user?.name, ticket_type: 'order', amount_pence: o.total_pence })}
        <p class="muted">To pay when you collect: <b>${CC.money(o.total_pence)}</b> (${CC.money(o.unit_pence)} each). Show this QR code and the organizer gives you ${o.quantity}.</p>
        <div class="detail-actions"><a class="primary-btn" href="checkout.html?order=${encodeURIComponent(o.payment_ref)}">💳 Finish paying</a><a class="outline-btn" href="event.html?id=${o.event_id}">Event page</a></div>
      </article>`).join('')}<h2 class="orders-heading">🎟 Your tickets &amp; orders</h2>` : '';
    box.onclick = ev => {
      const b = ev.target.closest('[data-order-full]');
      if (!b) return;
      const o = up[Number(b.dataset.orderFull)];
      CC.openTicket({ code: o.code, event_name: `${o.quantity} × ${o.product_name}`, community_name: o.event_name, event_date: o.event_date, event_time: o.event_time, venue: o.venue, holder: CC.user?.name, ticket_type: 'order', amount_pence: o.total_pence });
    };
  }
  const savedOrders = () => { try { return JSON.parse(localStorage.getItem(ORDERS_KEY) || '[]'); } catch { return []; } };

  async function load() {
    $('refreshTickets').disabled = true;
    try {
      if (!CC.token) {
        $('ticketsStatus').textContent = 'Log in with your participant account to see your tickets.';
        $('ticketsList').innerHTML = '<div class="empty-inline"><strong>You are not logged in</strong><p>Log in and your QR tickets appear here, ready for the door.</p><a class="primary-btn" href="index.html#login">Log in</a></div>';
        return;
      }
      let user = null;
      try { user = await CC.loadUser(); }
      catch (err) { if (err.status === 0) return render(CC.savedTickets(), { offline: true }); throw err; }
      Detail.renderAccount(load);
      if (!user) return load();
      if (user.role !== 'participant') {
        $('ticketsStatus').textContent = 'Tickets belong to participant accounts.';
        $('ticketsList').innerHTML = `<div class="empty-inline"><strong>You are logged in as ${user.role === 'organizer' ? 'an organizer' : 'the admin'}</strong><p>Organizers scan tickets on the check-in page.</p>${user.role === 'organizer' ? '<a class="primary-btn" href="checkin.html">📷 Scan tickets</a>' : ''}</div>`;
        return;
      }
      const [{ events }, mine] = await Promise.all([api('/participant/events'), api('/orders/mine').catch(() => ({ orders: [] }))]);
      CC.saveTickets(events, user);
      try { localStorage.setItem(ORDERS_KEY, JSON.stringify(mine.orders)); } catch { /* storage off */ }
      renderOrders(mine.orders);
      render(CC.savedTickets());
      if (location.hash === '#ordersList') ($('ordersList')?.firstElementChild ? $('ordersList') : $('ticketsList'))?.scrollIntoView({ block: 'start' });
    } catch (err) {
      if (err.status === 0) { renderOrders(savedOrders()); render(CC.savedTickets(), { offline: true }); }
      else { $('ticketsStatus').textContent = err.message; toast(err.message, 'error'); }
    } finally { $('refreshTickets').disabled = false; }
  }

  // Sign-in lives on the homepage; the header "Log in" button goes there.
  window.Detail = window.Detail || {};
  Detail.auth = { show: () => { location.href = 'index.html#login'; } };
  $('refreshTickets').onclick = load;
  window.addEventListener('online', load);
  window.addEventListener('offline', () => render(CC.savedTickets(), { offline: true }));
  window.addEventListener('cc:session-expired', load);
  Detail.renderAccount(load);
  load();
})();
