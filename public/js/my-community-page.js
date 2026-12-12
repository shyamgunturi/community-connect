/* A member's own page for a community: my-community.html?id=12 (&new=1 straight after joining).
 * Big welcome, what to do next, the community's events with one booking button each, and where it meets. */
(function () {
  'use strict';
  const { api, esc, photo, plural, icon, formatDate, dateParts, money, toast } = CC;
  const $ = id => document.getElementById(id);
  const id = CC.params().get('id');
  const isNew = CC.params().get('new') === '1';
  const page = $('memberPage');

  const card = html => `<section class="plain-card">${html}</section>`;

  /** One big event card with exactly one clear action. */
  function eventCard(e) {
    const { day, month } = dateParts(e.event_date);
    const priceLabel = e.product ? (e.product.is_ticket ? (e.product.now_pence ? money(e.product.now_pence) : 'Free') : `${money(e.product.now_pence)} each`) : e.price_pence ? money(e.current_price_pence) : 'Free';
    let action;
    if (e.registered) action = `<a class="primary-btn going-btn" href="going.html?event=${e.id}">✓ You're going · Show ticket</a>`;
    else if (e.is_full) action = `<a class="outline-btn" href="event.html?id=${e.id}">Full · Join the waitlist</a>`;
    else if (e.product) action = e.product.is_ticket
      ? `<a class="primary-btn" href="event.html?id=${e.id}">🎟️ Get a ticket · ${e.product.now_pence ? money(e.product.now_pence) : 'Free'}</a>`
      : `<a class="primary-btn" href="event.html?id=${e.id}">🛍️ Choose how many</a>`;
    else if (e.price_pence) action = `<a class="primary-btn" href="event.html?id=${e.id}">Get a ticket · ${esc(priceLabel)}</a>`;
    else action = `<button class="primary-btn" type="button" data-book="${e.id}">Book my place · Free</button>`;
    return `<article class="member-event${e.registered ? ' is-going' : ''}">
      <div class="me-date" aria-hidden="true"><b>${esc(day)}</b><small>${esc(month)}</small></div>
      ${photo(e.image_url || e.community_image_url, e.name, 'member-event-photo')}
      <div class="member-event-body">
        <h3><a href="event.html?id=${e.id}">${esc(e.name)}</a></h3>
        <p class="big-fact">📅 ${esc(formatDate(e.event_date))} at ${esc(e.time_range || e.event_time)}</p>
        <p class="big-fact">📍 ${esc(e.venue)}</p>
        <p class="member-event-tags"><span class="price-tag${e.price_pence ? '' : ' is-free'}">${esc(priceLabel)}</span>${e.capacity && !e.is_full ? `<span>${plural(e.spots_left, 'place')} left</span>` : ''}${e.early_active ? '<span>Early-bird price now</span>' : ''}${e.flash_active ? `<span>Flash sale ${e.flash_percent}% off</span>` : ''}</p>
        <div class="member-event-action">${action}</div>
      </div>
    </article>`;
  }

  function render(c, events) {
    const first = CC.user.name.split(' ')[0];
    const booked = events.some(e => e.registered);
    const where = [c.address, c.town, c.postcode].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');
    const mapUrl = `https://www.openstreetmap.org/?mlat=${c.latitude}&mlon=${c.longitude}#map=14/${c.latitude}/${c.longitude}`;
    const shareUrl = `${location.origin}/community.html?id=${c.id}`;
    page.innerHTML = `
      <section class="member-hero${isNew ? ' is-new' : ''}">
        ${photo(c.image_url, c.name, 'member-hero-photo')}
        <div class="member-hero-text">
          <p class="member-badge">${isNew ? '🎉 You just joined' : '✓ You are a member'}</p>
          <h1>${isNew ? `Welcome to ${esc(c.name)}, ${esc(first)}!` : esc(c.name)}</h1>
          <p>${icon(c.category)} ${esc(c.category)} · 📍 ${esc(c.town)} · 👥 ${plural(c.member_count, 'member')}</p>
        </div>
      </section>

      <section class="story-card" id="story" aria-labelledby="storyTitle">
        <div class="story-main">
          <p class="eyebrow">OUR STORY</p>
          <h2 id="storyTitle">${isNew ? `The story you are now part of` : `The story of ${esc(c.name)}`}</h2>
          <p class="story-lead">${esc(c.description)}</p>
          ${paragraphs(c.story)}
        </div>
        <aside class="story-facts" aria-label="At a glance">
          <h3>At a glance</h3>
          <dl>
            <div><dt>${icon(c.category)} Type</dt><dd>${esc(c.category)}</dd></div>
            <div><dt>📍 Where we meet</dt><dd>${esc(where || c.town)}<br><a class="map-link" href="${esc(mapUrl)}" target="_blank" rel="noopener">Open the map ↗</a></dd></div>
            <div><dt>👥 Members</dt><dd>${plural(c.member_count, 'member')}${isNew ? ' — including you!' : ''}</dd></div>
            <div><dt>📅 Coming up</dt><dd>${plural(events.length, 'event')}</dd></div>
            ${c.organizer_name ? `<div><dt>🙋 Run by</dt><dd>${esc(c.organizer_name)}</dd></div>` : ''}
            ${c.created_at ? `<div><dt>🌱 Started</dt><dd>${esc(new Date(String(c.created_at).replace(' ', 'T') + 'Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }))}</dd></div>` : ''}
          </dl>
        </aside>
      </section>

      ${isNew || !booked ? `<section class="next-steps" aria-label="What happens next">
        <h2>${isNew ? 'You are in! Here is what happens next' : 'What to do next'}</h2>
        <ol>
          <li class="is-done"><span class="step-num" aria-hidden="true">✓</span><div><strong>Join the community</strong><small>Done. You can now book its events.</small></div></li>
          <li class="${booked ? 'is-done' : 'is-next'}"><span class="step-num" aria-hidden="true">${booked ? '✓' : '2'}</span><div><strong>Book a place at an event</strong><small>${booked ? 'Done. Your ticket is ready.' : events.length ? 'Pick one below and tap the green button.' : 'No events yet. We will tell you 🔔 when one is added.'}</small></div></li>
          <li><span class="step-num" aria-hidden="true">3</span><div><strong>Show your ticket at the door</strong><small>Open "My tickets" on your phone. It works even without internet.</small></div></li>
        </ol>
      </section>` : ''}

      <section class="member-events" aria-labelledby="eventsTitle">
        <div class="member-section-head"><h2 id="eventsTitle">Upcoming events</h2><span class="count-label">${plural(events.length, 'event')}</span></div>
        ${events.length ? `<div class="member-event-list">${events.map(eventCard).join('')}</div>`
          : `<div class="empty-inline big-empty"><strong>No events yet</strong><p>${esc(c.name)} has not added an event yet. You will get a notification 🔔 as soon as it does.</p><a class="outline-btn" href="index.html#events">See events from other communities</a></div>`}
      </section>

      ${card(`<h2>Invite a friend</h2><p class="muted">Know someone who would like ${esc(c.name)}? Send them the link.</p>${CC.shareBar(shareUrl, `Join me in ${c.name} on Community Connect:`, { label: 'Send via' })}`)}

      <div class="member-footer-actions"><a class="outline-btn" href="me.html#communities">← All my communities</a><button class="text-btn danger-link" type="button" id="leaveCommunity">Leave this community</button></div>`;
    document.title = `${c.name} | Community Connect`;
    $('leaveCommunity').onclick = () => leave(c);
    if (isNew) {
      try { history.replaceState(null, '', `my-community.html?id=${c.id}`); } catch { /* ignore */ }
      welcomePopup(c, events.length);
    }
  }

  const paragraphs = text => String(text || '').split(/\n\s*\n/).map(t => t.trim()).filter(Boolean).map(t => `<p>${esc(t)}</p>`).join('')
    || '<p>The organizer has not written the full story yet. Come along to an event to meet the members and hear it in person.</p>';

  /** The moment you join: confetti and a friendly pop-up that points to the story, then the events. */
  function welcomePopup(c, eventCount) {
    CC.celebrate();
    const m = CC.modal(`<div class="welcome-pop">
        <p class="welcome-pop-icon" aria-hidden="true">🎉</p>
        <p class="eyebrow">YOU'RE IN!</p>
        <h2 class="cc-modal-title">Welcome to ${esc(c.name)}, ${esc(CC.user.name.split(' ')[0])}!</h2>
        <p class="welcome-pop-text">You are now one of <strong>${plural(c.member_count, 'member')}</strong>. Start by reading our story, then pick an event to book${eventCount ? ` — there ${eventCount === 1 ? 'is 1' : `are ${eventCount}`} coming up` : ''}.</p>
        <div class="detail-actions welcome-pop-actions"><button class="primary-btn" type="button" data-go="story">📖 Read our story</button>${eventCount ? '<button class="outline-btn" type="button" data-go="eventsTitle">📅 See the events</button>' : ''}</div>
      </div>`, `Welcome to ${c.name}`);
    m.addEventListener('click', e => {
      const go = e.target.closest('[data-go]');
      if (!go) return;
      CC.closeModal();
      document.getElementById(go.dataset.go)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    m.querySelector('[data-go]')?.focus();
  }

  async function book(eventId, btn) {
    btn.disabled = true;
    btn.textContent = 'Booking…';
    try {
      await api(`/events/${eventId}/register`, { method: 'POST' });
      location.href = `going.html?event=${eventId}`;
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Book my place · Free';
    }
  }

  async function leave(c) {
    if (!confirm(`Leave ${c.name}? Any places you booked at its events will be cancelled.`)) return;
    try {
      const d = await api(`/communities/${c.id}/join`, { method: 'DELETE' });
      toast(d.message);
      location.href = 'me.html#communities';
    } catch (e) { toast(e.message, 'error'); }
  }

  function needLogin() {
    page.innerHTML = card(`<p class="eyebrow">MEMBERS ONLY</p><h1>Log in to see your community</h1><p class="detail-description">This page is for members. Log in, or open the community's public page to join it.</p>
      <div class="detail-actions"><a class="primary-btn" href="index.html#login">Log in</a>${id ? `<a class="outline-btn" href="community.html?id=${esc(id)}">Open the community page</a>` : ''}</div>`);
  }

  async function load() {
    if (!/^\d+$/.test(id || '')) { page.innerHTML = card('<h1>Community not found</h1><p class="detail-description">This link is missing a community.</p><a class="primary-btn" href="me.html">Go to my page</a>'); return; }
    if (!CC.user) return needLogin();
    if (CC.user.role !== 'participant') { location.replace(`community.html?id=${id}`); return; }
    try {
      const d = await api(`/communities/${id}`);
      if (!d.community.joined) { location.replace(`community.html?id=${id}`); return; }
      render(d.community, d.events);
    } catch (e) {
      page.innerHTML = card(`<h1>${e.status === 404 ? 'Community not found' : 'Something went wrong'}</h1><p class="detail-description">${esc(e.message)}</p><a class="primary-btn" href="me.html">Go to my page</a>`);
    }
  }

  page.addEventListener('click', e => {
    const b = e.target.closest('[data-book]');
    if (b) book(b.dataset.book, b);
  });
  window.Detail = window.Detail || {};
  Detail.auth = { show: () => { location.href = 'index.html#login'; } };
  window.addEventListener('cc:session-expired', load);

  (async () => {
    try { await CC.loadUser(); } catch { /* offline */ }
    Detail.renderAccount(load);
    await load();
  })();
})();
