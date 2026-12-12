/* My page for participants: me.html (?welcome=1 right after sign-up).
 * First steps for new people, the next event, tickets, communities joined, picks, and past events to rate. */
(function () {
  'use strict';
  const { api, esc, photo, plural, icon, formatDate, dateParts, money } = CC;
  const $ = id => document.getElementById(id);
  const welcome = CC.params().get('welcome') === '1';
  const page = $('mePage');
  const card = html => `<section class="plain-card">${html}</section>`;

  const ticketRow = e => {
    const { day, month } = dateParts(e.event_date);
    return `<article class="me-ticket">
      <div class="me-date" aria-hidden="true"><b>${esc(day)}</b><small>${esc(month)}</small></div>
      <div class="me-ticket-body"><strong><a href="event.html?id=${e.id}">${esc(e.name)}</a></strong><small>${esc(formatDate(e.event_date))} · ${esc(e.time_range || e.event_time)} · ${esc(e.venue)}</small></div>
      ${e.my_ticket && e.my_ticket.payment_status === 'pending'
        ? `<a class="outline-btn" href="event.html?id=${e.id}">Finish paying</a>`
        : `<a class="primary-btn" href="going.html?event=${e.id}">🎟 Ticket</a>`}
    </article>`;
  };

  const communityCard = c => `<a class="me-community" href="my-community.html?id=${c.id}">
      ${photo(c.image_url, c.name, 'me-community-photo')}
      <span class="me-community-body"><small>${icon(c.category)} ${esc(c.category)} · ${esc(c.town)}</small><strong>${esc(c.name)}</strong>
        <span>${plural(c.upcoming_event_count, 'upcoming event')} · ${plural(c.member_count, 'member')}</span><em>Open →</em></span>
    </a>`;

  const pickCard = e => `<a class="me-pick" href="event.html?id=${e.id}">
      ${photo(e.image_url || e.community_image_url, e.name, 'me-pick-photo')}
      <span><small>${esc(formatDate(e.event_date, { short: true }))} · ${esc(e.time_range || e.event_time)}</small><strong>${esc(e.name)}</strong>
        <em>${esc((e.reasons || [])[0] || e.community_name)}</em><b>${e.product ? `${esc(money(e.product.now_pence))} each` : e.price_pence ? esc(money(e.current_price_pence)) : 'Free'}</b></span>
    </a>`;

  function render(u, events, communities, picks) {
    const first = u.name.split(' ')[0];
    const upcoming = events.filter(e => !e.is_past && !e.is_cancelled).sort((a, b) => (a.event_date + a.event_time).localeCompare(b.event_date + b.event_time));
    const confirmed = upcoming.filter(e => e.my_ticket && e.my_ticket.payment_status !== 'pending');
    const next = confirmed[0];
    const toRate = events.filter(e => e.is_past && e.attended && !e.my_rating);
    const newUser = welcome || (!communities.length && !events.length);
    const steps = [
      { done: true, title: 'Create your account', text: 'Done. Welcome!' },
      { done: communities.length > 0, title: 'Join a community', text: 'Find a group near you that you like, then tap "Join".', href: 'index.html#discover', btn: '🔍 Find a community' },
      { done: events.length > 0, title: 'Book your first event', text: 'Open one of your communities and tap "Book my place".', href: communities.length ? `my-community.html?id=${communities[0].id}` : 'index.html#events', btn: 'See events' },
      { done: CC.isStandalone?.(), optional: true, title: 'Put the app on your phone', text: 'Then your tickets open even with no signal.', help: true, btn: '📲 Show me how' }
    ];
    const nextStep = steps.findIndex(s => !s.done && !s.optional);

    page.innerHTML = `
      <section class="me-hello">
        <p class="eyebrow">${welcome ? 'YOUR ACCOUNT IS READY' : 'MY PAGE'}</p>
        <h1>${welcome ? `Welcome, ${esc(first)}! 🎉` : `Hi ${esc(first)} 👋`}</h1>
        <p>${next ? `Your next event is <strong>${esc(next.name)}</strong> on ${esc(formatDate(next.event_date))}.` : communities.length ? 'You have no events booked yet. Pick one from your communities below.' : 'Let\'s find your first community. It takes about a minute.'}</p>
      </section>

      ${newUser || nextStep !== -1 ? `<section class="next-steps" aria-label="Your first steps">
        <h2>Your first steps</h2>
        <ol>${steps.map((s, i) => `<li class="${s.done ? 'is-done' : i === nextStep ? 'is-next' : ''}">
          <span class="step-num" aria-hidden="true">${s.done ? '✓' : i + 1}</span>
          <div><strong>${s.title}${s.optional ? ' <em class="optional">(optional)</em>' : ''}</strong><small>${s.done && !s.optional ? 'Done.' : s.text}</small></div>
          ${s.done ? '' : s.help ? `<button class="outline-btn" type="button" data-install-help>${s.btn}</button>` : `<a class="${i === nextStep ? 'primary-btn' : 'outline-btn'}" href="${s.href}">${s.btn}</a>`}
        </li>`).join('')}</ol>
      </section>` : ''}

      ${next ? `<section class="me-next">
        ${photo(next.image_url || next.community_image_url, next.name, 'me-next-photo')}
        <div><p class="eyebrow">YOUR NEXT EVENT</p><h2>${esc(next.name)}</h2>
          <p class="big-fact">📅 ${esc(formatDate(next.event_date))} at ${esc(next.time_range || next.event_time)}</p><p class="big-fact">📍 ${esc(next.venue)}</p>
          <div class="detail-actions"><button class="primary-btn" type="button" id="nextTicket">🎟 Show my ticket</button><a class="outline-btn" href="going.html?event=${next.id}">Details</a></div></div>
      </section>` : ''}

      <section class="me-section" id="tickets" aria-labelledby="ticketsTitle">
        <div class="member-section-head"><h2 id="ticketsTitle">My tickets</h2><a class="text-link" href="tickets.html">All tickets →</a></div>
        ${upcoming.length ? `<div class="me-ticket-list">${upcoming.slice(0, 5).map(ticketRow).join('')}</div>`
          : `<div class="empty-inline"><strong>No tickets yet</strong><p>When you book an event, your ticket appears here.</p></div>`}
      </section>

      <section class="me-section" id="communities" aria-labelledby="communitiesTitle">
        <div class="member-section-head"><h2 id="communitiesTitle">My communities</h2><a class="text-link" href="index.html#discover">Find more →</a></div>
        ${communities.length ? `<div class="me-community-grid">${communities.map(communityCard).join('')}</div>`
          : `<div class="empty-inline"><strong>You haven't joined a community yet</strong><p>Search by town or postcode and join one you like.</p><a class="primary-btn" href="index.html#discover">🔍 Find a community near me</a></div>`}
      </section>

      ${toRate.length ? `<section class="me-section" aria-labelledby="rateTitle"><div class="member-section-head"><h2 id="rateTitle">How was it?</h2></div>
        <div class="me-ticket-list">${toRate.map(e => `<article class="me-ticket"><div class="me-ticket-body"><strong>${esc(e.name)}</strong><small>You went on ${esc(formatDate(e.event_date))}</small></div><a class="outline-btn" href="event.html?id=${e.id}#feedback">★ Rate it</a></article>`).join('')}</div></section>` : ''}

      ${picks.length ? `<section class="me-section" aria-labelledby="picksTitle"><div class="member-section-head"><h2 id="picksTitle">Picked for you</h2><a class="text-link" href="index.html#events">All events →</a></div>
        <div class="me-pick-grid">${picks.map(pickCard).join('')}</div></section>` : ''}`;

    $('nextTicket')?.addEventListener('click', () => CC.openTicket(CC.ticketFromEvent(next)));
    if (welcome) { try { history.replaceState(null, '', 'me.html'); } catch { /* ignore */ } }
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
  }

  async function load() {
    const u = CC.user;
    if (!u) {
      page.innerHTML = card(`<p class="eyebrow">MY PAGE</p><h1>Log in to see your page</h1><p class="detail-description">Your page shows your tickets and the communities you joined.</p>
        <div class="detail-actions"><a class="primary-btn" href="index.html#login">Log in</a><a class="outline-btn" href="index.html#register">Create a free account</a></div>`);
      return;
    }
    if (u.role === 'organizer') { location.replace('index.html#organizer'); return; }
    if (u.role === 'admin') { location.replace('admin.html'); return; }
    try {
      const [{ events }, { communities }, fy, cr] = await Promise.all([api('/participant/events'), api('/participant/communities'), api('/events/for-you?limit=3').catch(() => ({ events: [] })), api('/credits/mine').catch(() => null)]);
      CC.saveTickets(events, u);
      render(u, events, communities, fy.events || []);
      renderCredits(cr);
      // The "Your space" bar links here with #communities / #tickets / #credits: jump there once the page is drawn.
      if (location.hash) document.querySelector(location.hash)?.scrollIntoView({ block: 'start' });
    } catch (e) {
      page.innerHTML = card(`<h1>Something went wrong</h1><p class="detail-description">${esc(e.message)}</p><button class="primary-btn" type="button" id="retry">Try again</button>`);
      $('retry').onclick = load;
    }
  }

  /** Community Credits: one balance per community, like a loyalty card. Always shown, so people know where to look. */
  function renderCredits(cr) {
    if (!cr) return;
    const box = document.createElement('section');
    box.className = 'plain-card me-credits';
    box.id = 'credits';
    const has = cr.balances.filter(b => b.balance_pence > 0);
    box.innerHTML = `<div class="credits-top"><div><p class="eyebrow">COMMUNITY CREDITS</p><h2>💳 ${CC.money(cr.total_pence)} <small>to spend</small></h2></div>
        ${cr.pending_pence ? `<div class="credits-coming"><b>+${CC.money(cr.pending_pence)}</b><small>coming when you collect your orders</small></div>` : ''}</div>
      <p class="muted">Like a loyalty card: you earn credits on product orders, and spend them on your next order or ticket in the same community.</p>
      ${has.length ? `<ul class="credit-list">${has.map(b => `<li><span>${esc(b.community_name)}</span><b>${CC.money(b.balance_pence)}</b></li>`).join('')}</ul>` : '<p class="credits-empty">No credits to spend yet.</p>'}
      ${cr.pending.length ? `<h3 class="credits-sub">Coming soon</h3><ul class="credit-list is-pending">${cr.pending.map(x => `<li><span>${x.quantity} × ${esc(x.product_name)} <small>· ${esc(x.community_name)} — added when collected</small></span><b>+${CC.money(x.credits_pence)}</b></li>`).join('')}</ul>` : ''}
      ${cr.history.length ? `<details><summary>Recent activity</summary><ul class="credit-history">${cr.history.map(h => `<li><span>${esc(h.reason)}</span><b class="${h.amount_pence < 0 ? 'neg' : 'pos'}">${h.amount_pence < 0 ? '−' : '+'}${CC.money(Math.abs(h.amount_pence))}</b></li>`).join('')}</ul></details>` : ''}`;
    $('mePage').querySelector('.me-hello')?.after(box);
    if (location.hash === '#credits') box.scrollIntoView({ block: 'start' });
  }

  window.Detail = window.Detail || {};
  Detail.auth = { show: () => { location.href = 'index.html#login'; } };
  window.addEventListener('cc:session-expired', load);
  window.addEventListener('hashchange', () => document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  (async () => {
    try { await CC.loadUser(); } catch { /* offline */ }
    Detail.renderAccount(load);
    await load();
  })();
})();
