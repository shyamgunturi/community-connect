/* "You're going!" — going.html?event=12 (&paid=1 after paying). Shown straight after booking:
 * the ticket, when and where in big type, what to do on the day, add to calendar, invite a friend. */
(function () {
  'use strict';
  const { api, esc, formatDate, money, ticketLabel, toast } = CC;
  const $ = id => document.getElementById(id);
  const eventId = CC.params().get('event');
  const paid = CC.params().get('paid') === '1';
  const page = $('goingPage');
  const card = html => `<section class="plain-card">${html}</section>`;

  function render(e) {
    const t = e.my_ticket;
    const tk = CC.ticketFromEvent(e);
    const isPaid = t && t.payment_status === 'paid';
    const where = e.community_town && !String(e.venue).toLowerCase().includes(e.community_town.toLowerCase()) ? `${e.venue}, ${e.community_town}` : e.venue;
    const link = t && t.referral_code ? CC.referral.link(e.id, t.referral_code) : '';
    page.innerHTML = `
      <section class="going-hero">
        <p class="going-check" aria-hidden="true">✓</p>
        <p class="eyebrow">${paid ? 'PAYMENT RECEIVED' : 'BOOKING CONFIRMED'}</p>
        <h1>You're going to ${esc(e.name)}!</h1>
        <p class="going-sub">${t && t.ticket_type === 'order'
          ? `${t.quantity} × ${esc(t.item_name)} · ${t.payment_status === 'reserved' ? 'pay when you collect' : isPaid ? `${esc(money(t.amount_pence))} paid` : 'free'}`
          : isPaid ? `${esc(ticketLabel(t.ticket_type))} ticket · ${esc(money(t.amount_pence))} paid` : 'Your place is saved. It is free.'}</p>
      </section>

      <section class="going-facts" aria-label="When and where">
        <div><span aria-hidden="true">📅</span><small>When</small><strong>${esc(formatDate(e.event_date))}</strong><strong>${esc(e.time_range || e.event_time)}</strong></div>
        <div><span aria-hidden="true">📍</span><small>Where</small><strong>${esc(where)}</strong><a class="map-link" href="https://www.openstreetmap.org/search?query=${encodeURIComponent(where)}" target="_blank" rel="noopener">Open the map ↗</a></div>
        <div><span aria-hidden="true">👥</span><small>Community</small><strong>${esc(e.community_name)}</strong><a class="map-link" href="my-community.html?id=${e.community_id}">Open community →</a></div>
      </section>

      ${tk ? card(`<h2>Your ticket</h2>${CC.ticketCard(tk)}
        <div class="detail-actions"><button class="primary-btn" type="button" id="fullTicket">⛶ Show ticket full screen</button><button class="outline-btn" type="button" id="dlTicket">⬇ Save QR picture</button>${CC.calendarMenu(e)}</div>`) : ''}

      <section class="next-steps" aria-label="On the day">
        <h2>On the day</h2>
        <ol>
          <li><span class="step-num" aria-hidden="true">1</span><div><strong>Open "My tickets"</strong><small>On your phone, tap My tickets at the top. It works without internet too.</small></div></li>
          <li><span class="step-num" aria-hidden="true">2</span><div><strong>Show the QR code at the door</strong><small>The organizer scans it with their phone. That is your check-in.</small></div></li>
          <li><span class="step-num" aria-hidden="true">3</span><div><strong>Enjoy the event</strong><small>Afterwards you can rate it to help the organizer.</small></div></li>
        </ol>
      </section>

      ${link ? card(`<div class="friend-card"><div><p class="eyebrow">BRING A FRIEND</p><h3>Invite a friend${e.price_pence ? ' — they get 10% off' : ''}</h3><p>Send your link. You get a notification when they book.</p></div>
        <div class="friend-link"><input readonly value="${esc(link)}" aria-label="Your invite link"><button class="primary-btn" type="button" data-copy="${esc(link)}">Copy</button></div>
        ${CC.shareBar(link, `I'm going to ${e.name}! Come with me${e.price_pence ? ' — this link gives you 10% off' : ''}:`, { label: 'Send via' })}</div>`) : ''}

      <div class="member-footer-actions"><a class="primary-btn" href="tickets.html">🎟 See all my tickets</a><a class="outline-btn" href="me.html">Go to my page</a><a class="outline-btn" href="event.html?id=${e.id}">Event details</a></div>`;
    document.title = `You're going to ${e.name} | Community Connect`;
    if (tk) {
      $('fullTicket').onclick = () => CC.openTicket(tk);
      $('dlTicket').onclick = () => CC.downloadQr(tk.code, e.name);
    }
    if (paid) CC.referral.clear(e.id);
    // A little celebration the first time the page opens for this booking.
    try { const k = `cc_celebrated_${e.id}`; if (!sessionStorage.getItem(k)) { sessionStorage.setItem(k, '1'); CC.celebrate(2600); } } catch { CC.celebrate(2600); }
    // Keep the ticket on this phone for the door, even without signal.
    api('/participant/events').then(d => CC.saveTickets(d.events, CC.user)).catch(() => {});
  }

  async function load() {
    if (!/^\d+$/.test(eventId || '')) { page.innerHTML = card('<h1>Ticket not found</h1><a class="primary-btn" href="tickets.html">My tickets</a>'); return; }
    if (!CC.user) { page.innerHTML = card(`<h1>Log in to see your ticket</h1><div class="detail-actions"><a class="primary-btn" href="index.html#login">Log in</a></div>`); return; }
    try {
      const { event } = await api(`/events/${eventId}`);
      if (!event.registered || (event.my_ticket && event.my_ticket.payment_status === 'pending')) { location.replace(`event.html?id=${eventId}`); return; }
      render(event);
    } catch (e) {
      page.innerHTML = card(`<h1>Something went wrong</h1><p class="detail-description">${esc(e.message)}</p><a class="primary-btn" href="tickets.html">My tickets</a>`);
      toast(e.message, 'error');
    }
  }

  window.Detail = window.Detail || {};
  Detail.auth = { show: () => { location.href = 'index.html#login'; } };
  (async () => {
    try { await CC.loadUser(); } catch { /* offline */ }
    Detail.renderAccount(load);
    await load();
  })();
})();
