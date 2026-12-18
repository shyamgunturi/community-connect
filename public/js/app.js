/* Community Connect — homepage, discovery, participant dashboard and organizer dashboard. */
(function () {
  'use strict';
  const { api, esc, toast, setMessage, photo, icon, plural, formatDate, dateParts } = CC;
  const $ = id => document.getElementById(id);
  const gbp = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
  const money = pence => gbp.format((pence || 0) / 100).replace(/\.00$/, '');
  const priceLabel = pence => (pence ? money(pence) : 'Free');

  const state = {
    view: 'home',
    origin: null,            // { lat, lon, label }
    radius: 10,
    category: 'all',
    communities: [],
    events: [],
    organizer: { communities: [], events: [] },
    editingCommunityId: null,
    pendingAction: null      // function to run after a successful login
  };

  try {
    const saved = JSON.parse(sessionStorage.getItem('cc_search') || 'null');
    if (saved) {
      if (saved.origin && Number.isFinite(saved.origin.lat)) state.origin = saved.origin;
      if (saved.radius >= 1 && saved.radius <= 50) state.radius = saved.radius;
      if (saved.category) state.category = saved.category;
    }
  } catch { /* ignore */ }
  const saveSearch = () => { try { sessionStorage.setItem('cc_search', JSON.stringify({ origin: state.origin, radius: state.radius, category: state.category })); } catch { /* ignore */ } };

  // ------------------------------------------------------------------ header & auth
  function renderHeader() {
    const user = CC.user;
    const slot = $('accountSlot');
    if (user) {
      slot.innerHTML = `<span class="account-label">Hi, ${esc(user.name.split(' ')[0])} <small class="role-badge">${esc(user.role)}</small></span><button class="outline-btn" id="dashboardBtn" type="button">${({ admin: 'Admin dashboard', organizer: 'My dashboard', participant: 'My page' })[user.role]}</button><button class="outline-btn" id="logoutBtn" type="button">Log out</button>`;
      $('logoutBtn').onclick = logout;
      $('dashboardBtn').onclick = () => user.role === 'admin' ? (location.href = 'admin.html') : user.role === 'participant' ? (location.href = 'me.html') : openView('organizer');
      $('getStartedBtn').classList.add('hidden');
    } else {
      slot.innerHTML = '<button class="outline-btn" id="loginBtn" type="button">Log in</button>';
      $('loginBtn').onclick = () => openAuth('login');
      $('getStartedBtn').classList.remove('hidden');
    }
  }

  function openAuth(mode = 'login', { role = null, message = '', onSuccess = null } = {}) {
    state.pendingAction = onSuccess;
    const isRegister = mode === 'register';
    $('authModal').classList.remove('hidden');
    $('authForm').dataset.mode = mode;
    $('authTitle').textContent = isRegister ? 'Create your account' : 'Welcome back';
    $('authIntro').textContent = message || (isRegister ? 'Choose how you want to use Community Connect.' : 'Sign in to access your Community Connect space.');
    $('authSubmit').textContent = isRegister ? 'Create account' : 'Log in';
    $('authNameWrap').classList.toggle('hidden', !isRegister);
    $('authRoleWrap').classList.toggle('hidden', !isRegister);
    $('authPasswordHint').classList.toggle('hidden', !isRegister);
    $('authPassword').autocomplete = isRegister ? 'new-password' : 'current-password';
    if (role) document.querySelector(`input[name=authRole][value=${role}]`).checked = true;
    setMessage($('authMessage'), '');
    $('authSwitch').innerHTML = isRegister
      ? 'Already registered? <button type="button" id="switchAuth">Log in</button>'
      : 'New here? <button type="button" id="switchAuth">Create an account</button>';
    $('switchAuth').onclick = () => openAuth(isRegister ? 'login' : 'register', { role, message, onSuccess });
    (isRegister ? $('authName') : $('authEmail')).focus();
    CC.mountGoogle($('googleSlot'), {
      getRole: () => ($('authForm').dataset.mode === 'register' ? document.querySelector('input[name=authRole]:checked').value : 'participant'),
      onAuthed: data => afterAuth(data, data.created ? 'register' : 'login'),
      onError: msg => setMessage($('authMessage'), msg, 'error')
    });
  }

  /** Shared by email/password and Google sign-in. */
  async function afterAuth(data, mode) {
    const next = state.pendingAction;
    $('authModal').classList.add('hidden');
    state.pendingAction = null;
    $('authForm').reset();
    renderHeader();
    toast(mode === 'register' ? `Welcome to Community Connect, ${data.user.name.split(' ')[0]}!` : `Welcome back, ${data.user.name.split(' ')[0]}.`, 'success');
    if (data.user.role === 'admin') { location.href = 'admin.html'; return; }
    if (next) await next(data.user);
    // New participants get a short "first steps" page; returning ones land on their own homepage.
    else if (data.user.role === 'participant') { if (mode === 'register') location.href = 'me.html?welcome=1'; else goHome(); }
    else await openView('organizer');
  }
  function closeAuth() { $('authModal').classList.add('hidden'); state.pendingAction = null; }

  async function submitAuth(e) {
    e.preventDefault();
    const mode = $('authForm').dataset.mode;
    const body = { email: $('authEmail').value.trim(), password: $('authPassword').value };
    if (!body.email || !body.password) return setMessage($('authMessage'), 'Enter your email address and password.', 'error');
    if (mode === 'register') {
      body.name = $('authName').value.trim();
      body.role = document.querySelector('input[name=authRole]:checked').value;
      if (!body.name) return setMessage($('authMessage'), 'Enter your full name.', 'error');
    }
    const btn = $('authSubmit');
    btn.disabled = true;
    setMessage($('authMessage'), mode === 'register' ? 'Creating your account…' : 'Signing in…');
    try {
      const data = await api('/auth/' + mode, { method: 'POST', body });
      CC.setSession(data.token, data.user);
      await afterAuth(data, mode);
    } catch (err) {
      setMessage($('authMessage'), err.message, 'error');
    } finally { btn.disabled = false; }
  }

  function logout() {
    CC.clearSession();
    renderHeader();
    toast('You have logged out.');
    goHome();
  }

  // ------------------------------------------------------------------ views
  let lastRoutedHash = null;
  function setHash(h) { lastRoutedHash = h || ''; try { history.replaceState(null, '', h ? '#' + h : location.pathname + location.search); } catch { /* ignore */ } }

  function showSections(view) {
    state.view = view;
    document.querySelectorAll('.home-section').forEach(s => s.classList.toggle('hidden', view !== 'home'));
    $('participantView').classList.toggle('hidden', view !== 'participant');
    $('organizerView').classList.toggle('hidden', view !== 'organizer');
    // Visitors see the introduction; a signed-in participant sees their own welcome instead.
    const r = CC.user?.role;
    document.querySelectorAll('.visitor-only').forEach(s => s.classList.toggle('hidden', view !== 'home' || !!r));
    document.querySelectorAll('.participant-only').forEach(s => s.classList.toggle('hidden', view !== 'home' || r !== 'participant'));
    CC.renderMenu?.();
  }

  function goHome() {
    if (CC.user?.role === 'organizer') return openView('organizer'); // an organizer's home is their dashboard
    showSections('home');
    setHash('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    loadHomeEvents();
  }

  async function openView(role, { scrollTo = null } = {}) {
    const user = CC.user;
    if (user && user.role === 'admin') { location.href = 'admin.html'; return; }
    if (user && user.role !== role) {
      toast(user.role === 'participant'
        ? 'You are signed in as a participant. To run a community, log out and create an organizer account.'
        : 'You are signed in as an organizer, so you see your organizer pages.');
      role = user.role;
    }
    showSections(role);
    if (role === 'participant') {
      setHash(scrollTo === 'eventsSection' ? 'events' : 'discover');
      await Promise.all([loadCommunities(), loadPublicEvents()]);
    } else {
      setHash('organizer');
      await loadOrganizer();
    }
    if (scrollTo) $(scrollTo)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ------------------------------------------------------------------ homepage events
  function eventCard(e) {
    const { day, month } = dateParts(e.event_date);
    const img = e.image_url || e.community_image_url;
    return `<article class="event-card">
      <a class="event-card-media" href="event.html?id=${e.id}" aria-label="${esc(e.name)}">${photo(img, e.name, 'event-photo')}<span class="date-badge"><b>${esc(day)}</b><small>${esc(month)}</small></span>${e.registered ? '<span class="status-chip">Registered</span>' : ''}${CC.badges(e, 2)}</a>
      <div class="event-card-body">
        <p class="event-community">${icon(e.community_category)} ${esc(e.community_name)}</p>
        ${e.reasons ? `<p class="why-chips">${e.reasons.map(r => `<em>${esc(r)}</em>`).join('')}</p>` : ''}
        <h4><a href="event.html?id=${e.id}">${esc(e.name)}</a></h4>
        <p class="event-when">📅 ${esc(formatDate(e.event_date))} · ◷ ${esc(e.time_range || e.event_time)}</p>
        <p class="event-where">⌖ ${esc(e.venue)}${e.community_town && !String(e.venue).toLowerCase().includes(e.community_town.toLowerCase()) ? ', ' + esc(e.community_town) : ''}</p>
        <p class="event-chips">${e.product ? `<span class="chip chip-early">${e.product.is_ticket ? '🎟️' : '🛍️'} ${esc(e.product.name)} · ${e.product.now_pence ? `${money(e.product.now_pence)}${e.product.is_ticket ? '' : ' each'}` : 'Free'}</span>${e.product.stage ? `<span class="chip chip-timer">⏰ ${esc(e.product.stage.name)} ${e.product.stage.percent}% off</span>` : ''}${e.product.community_mode === 'members' ? `<span class="chip">🤝 Members get ${e.product.member_percent}% back</span>` : e.product.next_volume ? `<span class="chip">👥 ${e.product.next_volume.remaining} more → ${e.product.next_volume.percent}% off</span>` : ''}${e.product.left != null && e.product.left <= 5 ? `<span class="chip chip-low">${e.product.left} left</span>` : ''}` : e.flash_active ? `<span class="chip chip-flash">⚡ ${money(e.current_price_pence)} <s>${money(e.price_pence)}</s></span><span class="chip chip-timer">⏳ <span data-countdown="${esc(e.flash_until)}" data-countdown-style="short" data-countdown-ended="ended"></span></span>` : e.early_active ? `<span class="chip chip-early">Early bird ${money(e.early_price_pence)} <s>${money(e.price_pence)}</s></span><span class="chip chip-timer">⏳ <span data-countdown="${esc(e.early_until)}" data-countdown-style="short" data-countdown-ended="ended"></span></span>` : `<span class="chip">${priceLabel(e.price_pence)}</span>`}${e.is_full ? '<span class="chip chip-full">Full</span>' : e.spots_left != null && e.spots_left <= 5 ? `<span class="chip chip-low">${e.spots_left} ${e.spots_left === 1 ? 'place' : 'places'} left</span>` : e.capacity ? `<span class="chip">${e.spots_left} places left</span>` : ''}</p>
        <p class="event-desc">${esc(e.description || 'More details will be shared by the organizer.')}</p>
        <a class="join-btn" href="event.html?id=${e.id}">${e.registered ? 'View my registration' : 'View event'}</a>
      </div></article>`;
  }

  // Featured / trending / deals strip on the homepage
  let promoData = null, promoTab = 'trending';
  function renderPromo() {
    const grid = $('promoGrid');
    if (!grid || !promoData) return;
    const list = promoData[promoTab] || [];
    document.querySelectorAll('[data-promo-tab]').forEach(b => { const on = b.dataset.promoTab === promoTab; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
    grid.innerHTML = list.length ? list.slice(0, 3).map(eventCard).join('') : `<div class="empty-inline"><strong>${promoTab === 'deals' ? 'No live deals right now' : 'Nothing here yet'}</strong><p>Check back soon — organizers add new events and offers all the time.</p></div>`;
    CC.countdownNow();
  }
  async function loadHomePromo() {
    const sec = $('homePromo');
    if (!sec) return;
    try {
      promoData = await api('/events/trending');
      if (!promoData.trending.length && promoData.featured.length) promoTab = 'featured';
      sec.classList.toggle('hidden', !promoData.trending.length && !promoData.featured.length && !promoData.deals.length);
      $('dealCount').textContent = promoData.deals.length ? String(promoData.deals.length) : '';
      renderPromo();
    } catch { sec.classList.add('hidden'); }
  }
  document.querySelectorAll('[data-promo-tab]').forEach(b => { b.onclick = () => { promoTab = b.dataset.promoTab; renderPromo(); }; });

  // "For you" picks for logged-in participants (joined communities, past bookings, distance, live deals)
  let forYouTicket = 0;
  async function loadForYou() {
    const sec = $('forYou');
    if (!sec) return;
    const u = CC.user;
    const ticket = ++forYouTicket;
    if (!u || u.role !== 'participant') { sec.classList.add('hidden'); return; }
    try {
      const d = await api('/events/for-you?limit=3');
      if (ticket !== forYouTicket) return;
      sec.classList.toggle('hidden', !d.events.length);
      $('forYouTitle').textContent = `For you, ${u.name.split(' ')[0]}`;
      $('forYouSub').textContent = d.personalised ? 'Picked from the communities you joined, events you booked and how close they are.' : 'Popular right now. Join a community or book an event and these picks become personal.';
      $('forYouGrid').innerHTML = d.events.map(eventCard).join('');
      CC.countdownNow();
    } catch { sec.classList.add('hidden'); }
  }
  window.addEventListener('cc:session', () => { if (state.view === 'home' || !state.view) loadForYou(); else $('forYou')?.classList.add('hidden'); });

  // Personal welcome at the top of the homepage for a signed-in participant.
  async function loadWelcomeStrip() {
    const u = CC.user;
    if (!u || u.role !== 'participant') return;
    $('wsTitle').textContent = `Hi ${u.name.split(' ')[0]} 👋`;
    try {
      const [{ events }, { communities }] = await Promise.all([api('/participant/events'), api('/participant/communities')]);
      const upcoming = events.filter(e => !e.is_past && !e.is_cancelled && e.my_ticket && e.my_ticket.payment_status !== 'pending')
        .sort((a, b) => (a.event_date + a.event_time).localeCompare(b.event_date + b.event_time));
      const next = upcoming[0];
      $('wsEyebrow').textContent = 'WELCOME BACK';
      $('wsText').textContent = next ? `You have ${plural(upcoming.length, 'event')} coming up.`
        : communities.length ? `You are in ${plural(communities.length, 'community', 'communities')}. Book an event to get your ticket.` : 'Start by finding a community near you. It only takes a minute.';
      $('wsNext').innerHTML = next ? `<article class="ws-next-card">
          ${photo(next.image_url || next.community_image_url, next.name, 'ws-next-photo')}
          <div><p class="eyebrow">YOUR NEXT EVENT</p><h2>${esc(next.name)}</h2>
            <p class="ws-when">📅 ${esc(formatDate(next.event_date))} · ${esc(next.time_range || next.event_time)}</p><p class="ws-where">📍 ${esc(next.venue)}</p>
            <div class="detail-actions"><button class="primary-btn" type="button" id="wsTicket">🎟 Show my ticket</button><a class="outline-btn" href="event.html?id=${next.id}">Event details</a></div></div></article>`
        : `<article class="ws-next-card ws-empty"><div><p class="eyebrow">${communities.length ? 'NEXT STEP' : 'START HERE'}</p><h2>${communities.length ? 'Book your first event' : 'Find your first community'}</h2>
            <p>${communities.length ? 'Open one of your communities and pick an event. Free events take one tap.' : 'Search by town or postcode, join a group you like, then book one of its events.'}</p>
            <div class="detail-actions">${communities.length ? `<a class="primary-btn" href="my-community.html?id=${communities[0].id}">Open ${esc(communities[0].name)}</a>` : '<a class="primary-btn" href="index.html#discover">🔍 Find a community near me</a>'}</div></div></article>`;
      $('wsTicket')?.addEventListener('click', () => CC.openTicket(CC.ticketFromEvent(next)));
      CC.saveTickets(events, u);
    } catch { $('wsNext').innerHTML = ''; }
  }

  async function loadHomeEvents() {
    loadWelcomeStrip();
    loadForYou();
    loadHomePromo();
    const grid = $('homeEventGrid');
    try {
      const { events } = await api('/events/public?limit=3');
      grid.innerHTML = events.length ? events.map(eventCard).join('') : '<div class="empty-inline"><strong>No public events yet</strong><p>Events published by organizers will appear here.</p></div>';
      CC.countdownNow();
    } catch (e) {
      grid.innerHTML = `<div class="empty-inline error-inline"><strong>Events could not be loaded</strong><p>${esc(e.message)}</p></div>`;
    }
  }

  // ------------------------------------------------------------------ discovery
  function updateSearchUi() {
    $('distanceRange').value = state.radius;
    $('distanceValue').textContent = plural(state.radius, 'mile');
    $('distanceRange').disabled = !state.origin;
    $('distanceRange').closest('.distance-field').classList.toggle('is-disabled', !state.origin);
    $('categoryFilter').value = state.category;
    $('clearLocationBtn').classList.toggle('hidden', !state.origin);
    if (state.origin && !$('locationSearch').value) $('locationSearch').value = state.origin.label;
  }

  let communityRequest = 0;
  async function loadCommunities() {
    updateSearchUi();
    const ticket = ++communityRequest;
    const grid = $('communityGrid');
    grid.classList.remove('hidden');
    $('emptyState').classList.add('hidden');
    grid.setAttribute('aria-busy', 'true');
    grid.innerHTML = Array.from({ length: 3 }, () => '<div class="community-card skeleton"><div class="skeleton-cover"></div><div class="community-info"><span></span><span></span><span></span></div></div>').join('');
    $('communityCount').textContent = 'Loading…';
    const qs = new URLSearchParams();
    if (state.category !== 'all') qs.set('category', state.category);
    if (state.origin) { qs.set('lat', state.origin.lat); qs.set('lon', state.origin.lon); qs.set('radius', state.radius); }
    try {
      const data = await api('/communities?' + qs.toString());
      if (ticket !== communityRequest) return; // a newer search has started
      state.communities = data.communities;
      renderCommunities();
    } catch (e) {
      if (ticket !== communityRequest) return;
      grid.classList.add('hidden');
      $('emptyState').classList.remove('hidden');
      $('emptyTitle').textContent = 'Communities could not be loaded';
      $('emptyText').textContent = e.message;
      $('retryCommunities').classList.remove('hidden');
      $('communityCount').textContent = '';
    } finally { grid.removeAttribute('aria-busy'); }
  }

  function communityCard(c) {
    const dist = c.distance_miles != null ? `<strong>${c.distance_miles < 0.1 ? 'Under 0.1' : c.distance_miles.toFixed(1)} miles away</strong>` : '';
    return `<article class="community-card">
      <a class="community-cover" href="community.html?id=${c.id}" aria-label="${esc(c.name)}">${photo(c.image_url, c.name)}<span class="cover-icon">${icon(c.category)}</span><span class="category-tag">${esc(c.category)}</span>${c.joined ? '<span class="status-chip">Member</span>' : ''}</a>
      <div class="community-info"><h4>${esc(c.name)}</h4><p>${esc(c.description)}</p>
        <div class="community-meta"><span>⌖ ${esc(c.town)}</span>${dist}</div>
        <div class="community-sub"><span>${plural(c.member_count, 'member')}</span><span>${plural(c.upcoming_event_count, 'upcoming event')}</span></div>
        <a class="join-btn" href="community.html?id=${c.id}">Discover its story</a></div></article>`;
  }

  // ---- map view (OpenStreetMap tiles drawn with plain images; no external script needed) ----
  let viewMode = 'list', mapView = null;
  const TILE = 256;
  const lon2x = (lon, z) => (lon + 180) / 360 * TILE * 2 ** z;
  const lat2y = (lat, z) => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * TILE * 2 ** z; };
  function fitMap(points, w, h) {
    if (!points.length) return { z: 6, cx: lon2x(-1.8, 6), cy: lat2y(54.0, 6) };
    for (let z = 15; z >= 4; z--) {
      const xs = points.map(p => lon2x(p.lon, z)), ys = points.map(p => lat2y(p.lat, z));
      const spanX = Math.max(...xs) - Math.min(...xs), spanY = Math.max(...ys) - Math.min(...ys);
      if (spanX <= w - 90 && spanY <= h - 110) return { z, cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2 };
    }
    return { z: 4, cx: lon2x(-2, 4), cy: lat2y(54, 4) };
  }
  function drawMap() {
    const box = $('communityMap');
    if (!box || viewMode !== 'map') return;
    const list = state.communities.filter(c => Number.isFinite(c.latitude) && Number.isFinite(c.longitude));
    const w = box.clientWidth || 800, h = box.clientHeight || 460;
    if (!mapView) {
      const pts = list.map(c => ({ lat: c.latitude, lon: c.longitude }));
      if (state.origin) pts.push({ lat: state.origin.lat, lon: state.origin.lon });
      mapView = fitMap(pts, w, h);
    }
    const { z, cx, cy } = mapView;
    const left = cx - w / 2, top = cy - h / 2;
    const n = 2 ** z;
    let tiles = '';
    for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + w) / TILE); tx++) {
      for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + h) / TILE); ty++) {
        if (ty < 0 || ty >= n) continue;
        const wx = ((tx % n) + n) % n;
        tiles += `<img class="map-tile" alt="" draggable="false" src="https://tile.openstreetmap.org/${z}/${wx}/${ty}.png" style="left:${Math.round(tx * TILE - left)}px;top:${Math.round(ty * TILE - top)}px">`;
      }
    }
    const pins = list.map((c, i) => `<button type="button" class="map-pin${c.joined ? ' is-member' : ''}" data-pin="${i}" style="left:${Math.round(lon2x(c.longitude, z) - left)}px;top:${Math.round(lat2y(c.latitude, z) - top)}px" aria-label="${esc(c.name)}, ${esc(c.town)}"><span><i>${icon(c.category)}</i></span></button>`).join('');
    const me = state.origin ? `<span class="map-me" style="left:${Math.round(lon2x(state.origin.lon, z) - left)}px;top:${Math.round(lat2y(state.origin.lat, z) - top)}px" title="Your search location"></span>` : '';
    box.querySelector('.map-layer').innerHTML = tiles + me + pins;
    box.dataset.count = String(list.length);
  }
  function mapPopup(i) {
    const c = state.communities.filter(x => Number.isFinite(x.latitude) && Number.isFinite(x.longitude))[i];
    const pop = $('mapPopup');
    if (!c) { pop.classList.add('hidden'); return; }
    pop.innerHTML = `<button type="button" class="map-pop-close" aria-label="Close">×</button>${photo(c.image_url, c.name, 'map-pop-photo')}<div><small>${icon(c.category)} ${esc(c.category)} · ${esc(c.town)}${c.distance_miles != null ? ` · ${c.distance_miles.toFixed(1)} mi` : ''}</small><strong>${esc(c.name)}</strong><span>${plural(c.member_count, 'member')} · ${plural(c.upcoming_event_count, 'upcoming event')}</span><a class="join-btn" href="community.html?id=${c.id}">Discover its story</a></div>`;
    pop.classList.remove('hidden');
  }
  function setViewMode(mode) {
    viewMode = mode;
    document.querySelectorAll('[data-view-mode]').forEach(b => { const on = b.dataset.viewMode === mode; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
    $('communityMap').classList.toggle('hidden', mode !== 'map');
    renderCommunities();
  }
  (function initMap() {
    const box = $('communityMap');
    if (!box) return;
    document.querySelectorAll('[data-view-mode]').forEach(b => { b.onclick = () => setViewMode(b.dataset.viewMode); });
    const zoom = d => { if (!mapView) return; const nz = Math.min(17, Math.max(3, mapView.z + d)); const f = 2 ** (nz - mapView.z); mapView = { z: nz, cx: mapView.cx * f, cy: mapView.cy * f }; drawMap(); };
    box.querySelector('[data-zoom-in]').onclick = () => zoom(1);
    box.querySelector('[data-zoom-out]').onclick = () => zoom(-1);
    box.querySelector('[data-zoom-fit]').onclick = () => { mapView = null; drawMap(); };
    let drag = null;
    const layer = box.querySelector('.map-layer');
    layer.addEventListener('pointerdown', e => { if (!mapView || e.target.closest('.map-pin')) return; drag = { x: e.clientX, y: e.clientY, cx: mapView.cx, cy: mapView.cy, moved: false }; layer.setPointerCapture(e.pointerId); });
    layer.addEventListener('pointermove', e => { if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; mapView = { ...mapView, cx: drag.cx - dx, cy: drag.cy - dy }; drawMap(); });
    layer.addEventListener('pointerup', () => { drag = null; });
    layer.addEventListener('wheel', e => { e.preventDefault(); zoom(e.deltaY < 0 ? 1 : -1); }, { passive: false });
    layer.addEventListener('click', e => { const pin = e.target.closest('[data-pin]'); if (pin) mapPopup(Number(pin.dataset.pin)); });
    $('mapPopup').addEventListener('click', e => { if (e.target.closest('.map-pop-close')) $('mapPopup').classList.add('hidden'); });
    window.addEventListener('resize', CC.debounce(drawMap, 200));
    box.addEventListener('error', e => { if (e.target.classList && e.target.classList.contains('map-tile')) e.target.classList.add('tile-missing'); }, true);
  })();

  function renderCommunities() {
    const list = state.communities;
    mapView = null;
    if ($('mapPopup')) $('mapPopup').classList.add('hidden');
    const cat = state.category === 'all' ? 'all categories' : state.category;
    $('resultsSummary').textContent = state.origin
      ? `Within ${plural(state.radius, 'mile')} of ${state.origin.label} · ${cat} · nearest first`
      : `Showing all communities (${cat}). Choose a location to filter by distance.`;
    $('communityCount').textContent = `${list.length} to explore`;
    $('communityGrid').innerHTML = list.map(communityCard).join('');
    const empty = !list.length;
    $('communityGrid').classList.toggle('hidden', empty || viewMode === 'map');
    $('communityMap')?.classList.toggle('hidden', empty || viewMode !== 'map');
    if (viewMode === 'map' && !empty) requestAnimationFrame(drawMap);
    $('emptyState').classList.toggle('hidden', !empty);
    $('retryCommunities').classList.add('hidden');
    if (empty) {
      $('emptyTitle').textContent = 'No communities in this search';
      $('emptyText').textContent = state.origin ? 'Try increasing the distance, choosing another category or searching a different town.' : 'Try another category.';
    }
  }

  function setOrigin(origin) {
    state.origin = origin;
    saveSearch();
    loadCommunities();
  }

  const locationSearch = CC.locationAutocomplete({
    input: $('locationSearch'), list: $('locationSuggestions'), status: $('locationStatus'),
    onSelect: r => setOrigin({ lat: r.lat, lon: r.lon, label: r.label })
  });
  $('searchLocationBtn').onclick = () => locationSearch.search();
  $('clearLocationBtn').onclick = () => { $('locationSearch').value = ''; setMessage($('locationStatus'), ''); setOrigin(null); };
  const reloadDebounced = CC.debounce(loadCommunities, 250);
  $('distanceRange').addEventListener('input', () => {
    state.radius = Number($('distanceRange').value);
    $('distanceValue').textContent = plural(state.radius, 'mile');
    saveSearch();
    reloadDebounced();
  });
  $('categoryFilter').onchange = () => { state.category = $('categoryFilter').value; saveSearch(); loadCommunities(); };
  $('retryCommunities').onclick = loadCommunities;
  $('useLocationBtn').onclick = () => {
    if (!navigator.geolocation) return setMessage($('locationStatus'), 'Your browser does not support location access.', 'error');
    setMessage($('locationStatus'), 'Requesting your location…');
    navigator.geolocation.getCurrentPosition(
      p => { $('locationSearch').value = 'My current location'; setMessage($('locationStatus'), 'Location set: your current location', 'success'); setOrigin({ lat: p.coords.latitude, lon: p.coords.longitude, label: 'your current location' }); },
      () => setMessage($('locationStatus'), 'Location permission was not granted. Search for a town or postcode instead.', 'error'),
      { timeout: 10000, maximumAge: 600000 }
    );
  };

  // ------------------------------------------------------------------ public events
  async function loadPublicEvents() {
    const box = $('publicEvents');
    try {
      const { events } = await api('/events/public');
      state.events = events;
      $('eventCount').textContent = events.length ? `${events.length} upcoming` : '';
      box.innerHTML = events.length ? events.map(eventCard).join('') : '<div class="empty-inline"><strong>No upcoming events yet</strong><p>When organizers publish events they will appear here for everyone to see.</p></div>';
      CC.countdownNow();
    } catch (e) {
      box.innerHTML = `<div class="empty-inline error-inline"><strong>Events could not be loaded</strong><p>${esc(e.message)}</p></div>`;
    }
  }

  // ------------------------------------------------------------------ participant dashboard
  async function loadParticipantDashboard() {
    const user = CC.user;
    const isParticipant = user && user.role === 'participant';
    $('dashboardLocked').classList.toggle('hidden', !!isParticipant);
    $('dashboardContent').classList.toggle('hidden', !isParticipant);
    $('participantPill').textContent = isParticipant ? 'Participant' : 'Explore';
    if (!isParticipant) { $('recommendBlock').classList.add('hidden'); return; }
    $('joinedCommunities').innerHTML = '<p class="muted">Loading your communities…</p>';
    $('registeredEvents').innerHTML = '<p class="muted">Loading your events…</p>';
    try {
      const [{ communities }, { events }] = await Promise.all([api('/participant/communities'), api('/participant/events')]);
      $('joinedCommunities').innerHTML = communities.length ? communities.map(c => `<div class="joined-item">
          <div class="item-main">${photo(c.image_url, c.name, 'thumb-photo')}<div><strong>${esc(c.name)}</strong><small>${esc(c.category)} · ${esc(c.town)} · ${plural(c.upcoming_event_count, 'upcoming event')}</small></div></div>
          <div class="item-actions"><a class="event-register" href="community.html?id=${c.id}">View</a><button class="text-btn danger-link" type="button" data-leave="${c.id}" data-name="${esc(c.name)}">Leave</button></div></div>`).join('')
        : '<p class="muted">You haven\'t joined a community yet. Open a community story and choose “Join this community”.</p>';
      state.myEvents = events;
      CC.saveTickets(events, CC.user); // keeps QR tickets on this device for offline use (tickets.html)
      $('registeredEvents').innerHTML = events.length ? events.map(e => `<div class="event-item${e.is_past ? ' is-past' : ''}">
          ${photo(e.image_url || e.community_image_url, e.name, 'event-thumb')}
          <div class="event-copy"><strong>${esc(e.name)}</strong><small>${esc(e.community_name)} · ${esc(formatDate(e.event_date))} · ${esc(e.time_range || e.event_time)} · ${esc(e.venue)}</small>${!e.is_past ? `${e.is_cancelled ? `<small class="past-label">✕ Cancelled by the organizer${e.my_ticket && e.my_ticket.payment_status === 'refunded' ? ` · ${money(e.my_ticket.amount_pence)} refunded` : ''}</small>` : ''}<small class="ok-label${e.is_cancelled ? ' hidden' : ''}">✓ ${e.my_ticket && e.my_ticket.payment_status === 'paid' ? `${CC.ticketLabel(e.my_ticket.ticket_type)} ticket · ${money(e.my_ticket.amount_pence)} paid` : 'Registered'}</small>` : e.attended ? `<small class="ok-label">✓ Attended${e.my_rating ? ' · you rated it ' + '★'.repeat(e.my_rating) : ''}</small>` : '<small class="past-label">This event has finished</small>'}</div>
          <div class="item-actions">${!e.is_past && e.my_ticket && e.my_ticket.ticket_code ? `<button class="event-register ticket-btn" type="button" data-ticket="${e.id}">🎟 ${e.my_ticket.checked_in ? 'Ticket ✓' : 'QR ticket'}</button>` : ''}${e.is_past && e.attended && !e.my_rating ? `<a class="event-register rate-link" href="event.html?id=${e.id}#feedback">Rate it</a>` : ''}<a class="event-register" href="event.html?id=${e.id}">View</a>${e.has_started || e.is_cancelled || (e.my_ticket && e.my_ticket.payment_status === 'paid') ? '' : `<button class="text-btn danger-link" type="button" data-cancel="${e.id}">Cancel</button>`}</div></div>`).join('')
        : '<p class="muted">You haven\'t registered for any events yet. Browse the upcoming events above.</p>';
      loadRecommendations();
    } catch (e) {
      $('joinedCommunities').innerHTML = `<p class="muted error-text">${esc(e.message)}</p>`;
      $('registeredEvents').innerHTML = '';
    }
  }

  async function loadRecommendations() {
    try {
      const { communities } = await api('/participant/recommendations');
      $('recommendBlock').classList.toggle('hidden', !communities.length);
      $('recommendations').innerHTML = communities.map(c => `<a class="recommend-card" href="community.html?id=${c.id}">
          ${photo(c.image_url, c.name, 'recommend-photo')}
          <span class="recommend-body"><strong>${esc(c.name)}</strong><small>${icon(c.category)} ${esc(c.category)} · ${esc(c.town)}</small>
          <span class="reason-chips">${c.reasons.map(r => `<em>${esc(r)}</em>`).join('')}</span></span></a>`).join('');
    } catch { $('recommendBlock').classList.add('hidden'); }
  }

  $('dashboardSection').addEventListener('click', async e => {
    const leave = e.target.closest('[data-leave]');
    const cancel = e.target.closest('[data-cancel]');
    const tbtn = e.target.closest('[data-ticket]');
    if (tbtn) { const ev = (state.myEvents || []).find(x => x.id === Number(tbtn.dataset.ticket)); const t = ev && CC.ticketFromEvent(ev); if (t) CC.openTicket(t); return; }
    try {
      if (leave) {
        if (!confirm(`Leave ${leave.dataset.name}? Your registrations for its events will also be cancelled.`)) return;
        const d = await api(`/communities/${leave.dataset.leave}/join`, { method: 'DELETE' });
        toast(d.message);
      } else if (cancel) {
        if (!confirm('Cancel your registration for this event?')) return;
        const d = await api(`/events/${cancel.dataset.cancel}/register`, { method: 'DELETE' });
        toast(d.message);
      } else return;
      await Promise.all([loadParticipantDashboard(), loadCommunities(), loadPublicEvents()]);
    } catch (err) { toast(err.message, 'error'); }
  });
  $('dashboardRegister').onclick = () => openAuth('register', { role: 'participant', onSuccess: () => openView('participant', { scrollTo: 'dashboardSection' }) });
  $('dashboardLogin').onclick = () => openAuth('login', { onSuccess: u => openView(u.role, { scrollTo: u.role === 'participant' ? 'dashboardSection' : null }) });

  // ------------------------------------------------------------------ organizer
  const isOrganizer = () => CC.user && CC.user.role === 'organizer';

  // Logged out: a clear "for organizers" page with sign-up and log-in, instead of greyed-out forms that look broken.
  $('orgLandingRegister').onclick = () => openAuth('register', { role: 'organizer', message: 'Create your organizer account to set up your community.', onSuccess: () => openView('organizer') });
  $('orgLandingLogin').onclick = () => openAuth('login', { message: 'Log in to your organizer account.', onSuccess: u => openView(u.role) });
  function setOrganizerPreview(preview) {
    $('orgLanding').classList.toggle('hidden', !preview);
    $('organizerView').querySelector('.organizer-layout').classList.toggle('hidden', preview);
    $('organizerPreviewBanner').classList.add('hidden');
    $('organizerStats').classList.toggle('hidden', preview);
    $('organizerIntro').textContent = preview
      ? 'Everything you need to run a local community: events, tickets, products and payments.'
      : `Welcome, ${CC.user.name.split(' ')[0]}. Create events as drafts, then switch them to Published when they're ready.`;
    document.querySelectorAll('#organizerView form input, #organizerView form textarea, #organizerView form select, #organizerView .file-btn input').forEach(el => { el.disabled = preview; });
    $('communitySubmit').textContent = preview ? 'Create an organizer account to publish' : (state.editingCommunityId ? 'Save changes' : 'Publish community');
    $('eventSubmit').textContent = preview ? 'Create an organizer account to publish' : 'Save';
  }

  /** "Getting started" for a new organizer: three plain steps, ticked off as they are done. */
  function renderOrgStart(communities, events) {
    const box = $('orgStart');
    const steps = [
      { done: communities.length > 0, title: 'Create your community', text: 'Give it a name, a photo and a short story so people know what it is about.', panel: 'createCommunityPanel', btn: 'Create community' },
      { done: events.some(e => !e.is_draft), title: 'Create and publish your first event', text: 'Save it as a draft with a date, start and end time and place, say what people get, then switch it to Published.', panel: 'createEventPanel', btn: 'Create an event' },
      { done: events.some(e => (e.registration_count || 0) > 0), title: 'Share it and welcome people', text: 'Send the event link to friends. On the day, scan each ticket\'s QR code at the door.', href: 'checkin.html', btn: 'Open ticket scanner' }
    ];
    const left = steps.filter(x => !x.done).length;
    if (!left) { box.classList.add('hidden'); return; }
    const nextIdx = steps.findIndex(x => !x.done);
    box.classList.remove('hidden');
    box.innerHTML = `<div class="org-start-head"><p class="eyebrow">GETTING STARTED</p><h3>${left === 3 ? `Welcome, ${esc(CC.user.name.split(' ')[0])}! Three easy steps to your first event` : `${left} step${left === 1 ? '' : 's'} to go`}</h3></div>
      <ol class="org-steps">${steps.map((x, i) => `<li class="${x.done ? 'is-done' : i === nextIdx ? 'is-next' : ''}">
        <span class="step-num" aria-hidden="true">${x.done ? '✓' : i + 1}</span>
        <div><strong>${x.title}</strong><small>${x.done ? 'Done' : x.text}</small></div>
        ${x.done ? '' : x.href ? `<a class="${i === nextIdx ? 'primary-btn' : 'outline-btn'}" href="${x.href}">${x.btn}</a>` : `<button type="button" class="${i === nextIdx ? 'primary-btn' : 'outline-btn'}" data-panel-link="${x.panel}">${x.btn}</button>`}
      </li>`).join('')}</ol>`;
  }
  $('orgStart').addEventListener('click', e => { const b = e.target.closest('[data-panel-link]'); if (b) { showPanel(b.dataset.panelLink); $('organizerView').querySelector('.organizer-layout').scrollIntoView({ behavior: 'smooth', block: 'start' }); } });

  async function loadOrganizer() {
    if (!isOrganizer()) {
      $('orgStart').classList.add('hidden');
      setOrganizerPreview(true);
      $('organizerCommunities').innerHTML = '<div class="preview-stats"><div><b>01</b><small>Create your community</small></div><div><b>02</b><small>Share its story &amp; photo</small></div><div><b>03</b><small>Publish events</small></div></div>';
      $('organizerEventList').innerHTML = '<p class="muted">Your upcoming events and registrations will appear here once you publish them.</p>';
      return;
    }
    setOrganizerPreview(false);
    $('eventDate').min = CC_today();
    $('organizerCommunities').innerHTML = '<p class="muted">Loading your communities…</p>';
    try {
      const [{ communities }, { events }] = await Promise.all([api('/organizer/communities'), api('/organizer/events')]);
      state.organizer = { communities, events };
      renderOrganizer();
      renderOrgStart(communities, events);
      if (!state.organizerPanelChosen) {
        state.organizerPanelChosen = true;
        showPanel(events.length ? 'analyticsPanel' : 'createCommunityPanel');
      } else if (!$('analyticsPanel').classList.contains('hidden')) loadAnalytics();
    } catch (e) {
      $('organizerCommunities').innerHTML = `<p class="muted error-text">${esc(e.message)}</p>`;
    }
  }

  function renderOrganizer() {
    const { communities, events } = state.organizer;
    const members = communities.reduce((n, c) => n + c.member_count, 0);
    const upcoming = events.filter(e => !e.is_past && !e.is_draft && !e.is_cancelled);
    const regs = events.reduce((n, e) => n + e.registration_count, 0);
    const revenue = events.reduce((n, e) => n + (e.revenue_pence || 0), 0);
    $('organizerStats').innerHTML = `<div><b>${communities.length}</b><small>${communities.length === 1 ? 'Community' : 'Communities'}</small></div><div><b>${members}</b><small>Members</small></div><div><b>${upcoming.length}</b><small>Upcoming events</small></div><div><b>${regs}</b><small>Event registrations</small></div><div><b>${money(revenue)}</b><small>Ticket revenue</small></div>`;
    $('organizerCommunities').innerHTML = communities.length ? communities.map(c => `<div class="manage-item">
        <div class="item-main">${photo(c.image_url, c.name, 'thumb-photo')}<div><strong>${esc(c.name)}</strong><small>${esc(c.category)} · ${esc(c.town)} · ${plural(c.member_count, 'member')} · ${plural(c.event_count || 0, 'event')}</small><small class="ok-label">● Published</small></div></div>
        <div class="item-actions"><a class="event-register" href="community.html?id=${c.id}">View</a><button class="event-register" type="button" data-edit="${c.id}">Edit</button><button class="event-register" type="button" data-new-event="${c.id}">Add event</button><button class="text-btn danger-link" type="button" data-delete-community="${c.id}">Delete</button></div></div>`).join('')
      : '<p class="muted">You haven\'t created a community yet. Use “Create community” to publish your first one.</p>';
    const sorted = [...events.filter(e => e.is_draft), ...events.filter(e => !e.is_draft && !e.has_started), ...events.filter(e => e.has_started).reverse()];
    $('organizerEventList').innerHTML = sorted.length ? sorted.map(e => {
      const booked = e.capacity ? `${e.registration_count}/${e.capacity} booked` : plural(e.registration_count, 'registration');
      const live = e.is_draft ? '📝 Draft · only you can see it' : '● Published';
      const missing = !e.is_draft ? '' : e.publish_missing && e.publish_missing.length ? `<small class="warn-label">To publish, add: ${esc(e.publish_missing.join(', '))}</small>` : '<small class="ok-label">✓ Ready to publish: switch it on below</small>';
      // Publish is a switch on the event summary — separate from saving the details.
      const toggle = !e.is_cancelled && !e.has_started ? `<label class="publish-switch${e.is_draft && !e.can_publish ? ' is-blocked' : ''}" title="${e.is_draft ? (e.can_publish ? 'Publish so participants can see it' : 'Fill in the missing details first') : 'Unpublish to hide it from participants'}"><input type="checkbox" role="switch" data-publish="${e.id}" ${e.is_draft ? '' : 'checked'} ${e.is_draft && !e.can_publish ? 'disabled' : ''} aria-label="Published: ${esc(e.name)}"><span class="switch-track" aria-hidden="true"></span><span>${e.is_draft ? 'Not published' : 'Published'}</span></label>` : '';
      const status = e.is_cancelled ? `<small class="past-label">✕ Cancelled${e.cancel_reason ? ` — ${esc(e.cancel_reason)}` : ''} · everyone refunded and notified</small>` : e.has_started
        ? `<small class="past-label">Finished · ${e.attended_count}/${e.registration_count} attended · ${money(e.revenue_pence)}${e.avg_rating ? ` · ★ ${e.avg_rating}` : ''}</small>`
        : e.is_draft ? `<small class="draft-label">${live}</small>${missing}`
        : e.sale_mode === 'product' && !e.product ? `<small class="warn-label">${live} · ⚠️ Nothing to order yet — say what people get</small>`
        : e.product ? `<small class="ok-label">${live} · ${e.product.is_ticket ? '🎟️' : '🛍️'} ${esc(e.product.name)} · ${e.product.sold} ordered by ${e.product.buyers} ${e.product.buyers === 1 ? 'person' : 'people'}</small>`
        : `<small class="ok-label">${live} · ${booked} · ${e.early_active ? `early bird ${money(e.early_price_pence)} → ${priceLabel(e.price_pence)} (${e.early_sold} sold)` : priceLabel(e.price_pence)} · ${money(e.revenue_pence)} taken${e.is_full ? ' · FULL' : ''}</small>`;
      const when = [e.community_name, e.event_date ? formatDate(e.event_date) : 'No date yet', e.time_range || 'no times yet', e.venue || 'no venue yet'].map(esc).join(' · ');
      return `<div class="manage-item${e.has_started ? ' is-past' : ''}${e.is_draft ? ' is-draft' : ''}" data-event-item="${e.id}">
        <div class="item-main">${photo(e.image_url || e.community_image_url, e.name, 'thumb-photo')}<div><strong>${esc(e.name)}</strong><small>${when}</small>${status}${toggle}${CC.badges(e, 4)}${e.waitlist_count ? `<small class="muted">⏳ ${plural(e.waitlist_count, 'person', 'people')} on the waitlist</small>` : ''}</div></div>
        <div class="item-actions"><a class="event-register" href="event.html?id=${e.id}">View</a>${e.sale_mode !== 'product' && (e.has_started || e.checkin_open) ? `<button class="event-register" type="button" data-attendance="${e.id}">Attendance${e.has_started ? '' : ` (${e.checked_in_count || 0} in)`}</button>` : ''}${e.sale_mode === 'product' ? `<button class="event-register${e.product ? '' : ' is-on needs-product'}" type="button" data-product="${e.id}">${e.product ? `${e.product.is_ticket ? '🎟️' : '🛍️'} ${esc(e.product.name)} &amp; price` : '⚠️ Say what people get'}</button><button class="event-register" type="button" data-orders="${e.id}">📋 Orders &amp; money${e.product ? ` (${e.product.sold})` : ''}</button>${!e.has_started ? `<button class="event-register" type="button" data-edit-event="${e.id}">Edit details</button>${e.is_draft ? '' : `<a class="event-register" href="checkin.html?event=${e.id}">📷 Scan orders</a>`}` : ''}` : ''}${e.sale_mode !== 'product' && !e.has_started ? `<button class="event-register" type="button" data-edit-event="${e.id}">Edit</button><a class="event-register" href="checkin.html?event=${e.id}">📷 Scan tickets</a><button class="event-register${e.featured ? ' is-on' : ''}" type="button" data-feature="${e.id}" data-on="${e.featured ? 1 : 0}" title="Show on the homepage">${e.featured ? '★ Featured' : '☆ Feature'}</button>${e.price_pence ? `<button class="event-register${e.flash_active ? ' is-on' : ''}" type="button" data-flash="${e.id}">${e.flash_active ? `⚡ ${e.flash_percent}% sale live` : '⚡ Flash sale'}</button>` : ''}` : ''}${e.price_pence && !e.has_started ? `<button class="event-register" type="button" data-promo="${e.id}">% Promo codes${e.promo_count ? ` (${e.promo_count})` : ''}</button>` : ''}<button class="event-register repeat-btn" type="button" data-repeat="${e.id}" title="Copy it as a new unpublished draft with no date">↻ Run again</button>${!e.has_started && !e.is_cancelled && !e.is_draft ? `<button class="text-btn danger-link" type="button" data-cancel-event="${e.id}" data-name="${esc(e.name)}" data-count="${e.registration_count}">Cancel event</button>` : ''}<button class="text-btn danger-link" type="button" data-delete-event="${e.id}">Delete</button></div>
        ${e.price_pence && !e.has_started ? `<form class="flash-form hidden" data-flash-form="${e.id}"><strong>⚡ Flash sale</strong><label>Discount <select name="percent">${[10, 15, 20, 25, 30, 40, 50].map(p => `<option value="${p}"${p === (e.flash_percent || 20) ? ' selected' : ''}>${p}% off</option>`).join('')}</select></label><label>Runs for <select name="hours"><option value="2">2 hours</option><option value="6">6 hours</option><option value="24" selected>24 hours</option><option value="48">48 hours</option><option value="72">3 days</option></select></label><button class="primary-btn" type="submit">${e.flash_active ? 'Restart sale' : 'Start sale & notify members'}</button>${e.flash_active ? `<button class="outline-btn" type="button" data-end-flash="${e.id}">End sale</button><small>Ends in <span data-countdown="${esc(e.flash_until)}" data-countdown-style="short" data-countdown-ended="ended"></span></small>` : ''}</form>` : ''}</div>`;
    }).join('')
      : '<p class="muted">No events yet. Use “Create an event” to start one.</p>';
    const sel = $('eventCommunity');
    const keep = sel.value;
    sel.innerHTML = communities.length
      ? '<option value="">Choose one of your communities</option>' + communities.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')
      : '<option value="">Create a community first</option>';
    if (communities.some(c => String(c.id) === keep)) sel.value = keep;
  }

  function showPanel(id) {
    const menuId = ['attendancePanel', 'promoPanel', 'productPanel', 'ordersPanel'].includes(id) ? 'organizerEventsPanel' : id;
    document.querySelectorAll('.side-link').forEach(x => x.classList.toggle('selected', x.dataset.panel === menuId));
    document.querySelectorAll('.organizer-panel').forEach(x => x.classList.toggle('hidden', x.id !== id));
    CCCharts.hideTip();
    // Keep the address and the top menu in step with the open panel.
    const HASHES = { manageCommunityPanel: 'my-communities', organizerEventsPanel: 'my-events', analyticsPanel: 'analytics', createEventPanel: 'new-event', createCommunityPanel: 'new-community' };
    if (isOrganizer() && state.view === 'organizer' && HASHES[menuId]) { setHash(HASHES[menuId]); CC.renderMenu?.(); }
    if (id === 'analyticsPanel' && isOrganizer()) loadAnalytics();
  }
  document.querySelectorAll('.side-link').forEach(b => { b.onclick = () => showPanel(b.dataset.panel); });

  /** Publish or unpublish; when an event goes live, celebrate it and offer the link to share. */
  async function publishEvent(id, on = true) {
    const d = await api(`/events/${id}/${on ? 'publish' : 'unpublish'}`, { method: 'POST' });
    await loadOrganizer(); loadPublicEvents();
    showPanel('organizerEventsPanel');
    document.querySelector(`[data-event-item="${id}"]`)?.classList.add('just-added');
    if (!on) { toast(d.message, 'success'); return d; }
    const ev = d.event;
    const link = `${location.origin}/event.html?id=${ev.id}`;
    const share = `${ev.name} — ${ev.event_date ? formatDate(ev.event_date) : ''} ${ev.time_range || ''}`.trim();
    celebrate('🚀', 'EVENT PUBLISHED', `Congratulations, “${ev.name}” is live!`,
      `${eventFacts(ev)}<p class="pop-next">Everyone can now see it and ${ev.product && !ev.product.is_ticket ? 'order' : 'book'}. Share the link with your friends and community:</p>
       <p class="pop-link"><code>${esc(link)}</code></p>`,
      [{ label: 'View the event page', href: `event.html?id=${ev.id}` },
       { label: 'Copy link', run: () => { navigator.clipboard?.writeText(link).then(() => toast('Link copied.', 'success'), () => toast(link)); } },
       { label: 'Share on WhatsApp', href: `https://wa.me/?text=${encodeURIComponent(`${share} ${link}`)}`, blank: true }]);
    toast(d.message, 'success');
    return d;
  }

  // Published switch on the event summary.
  $('organizerView').addEventListener('change', async e => {
    const sw = e.target.closest('[data-publish]');
    if (!sw) return;
    const id = Number(sw.dataset.publish);
    const on = sw.checked;
    sw.disabled = true;
    try { await publishEvent(id, on); }
    catch (err) { toast(err.message, 'error'); sw.checked = !on; sw.disabled = false; }
  });

  $('organizerView').addEventListener('click', async e => {
    const blocked = e.target.closest('.publish-switch.is-blocked');
    if (blocked) {
      const ev = state.organizer.events.find(x => x.id === Number(blocked.querySelector('[data-publish]').dataset.publish));
      if (ev) toast(`Before you can publish, add: ${ev.publish_missing.join(', ')}.`, 'error');
      return;
    }
    const edit = e.target.closest('[data-edit]');
    const newEvent = e.target.closest('[data-new-event]');
    const delC = e.target.closest('[data-delete-community]');
    const delE = e.target.closest('[data-delete-event]');
    if (edit) return startEdit(Number(edit.dataset.edit));
    const editEvent = e.target.closest('[data-edit-event]');
    const repeat = e.target.closest('[data-repeat]');
    const attendance = e.target.closest('[data-attendance]');
    const panelLink = e.target.closest('[data-panel-link]');
    const promoBtn = e.target.closest('[data-promo]');
    const delPromo = e.target.closest('[data-delete-promo]');
    if (promoBtn) return openPromo(Number(promoBtn.dataset.promo));
    const productBtn = e.target.closest('[data-product]');
    if (productBtn) return openProduct(Number(productBtn.dataset.product));
    const ordersBtn = e.target.closest('[data-orders]');
    if (ordersBtn) { e.preventDefault(); return openOrders(Number(ordersBtn.dataset.orders)); }
    const cancelEv = e.target.closest('[data-cancel-event]');
    if (cancelEv) {
      const n = Number(cancelEv.dataset.count);
      if (!confirm(`Cancel “${cancelEv.dataset.name}”?${n ? ` All ${n} ${n === 1 ? 'person' : 'people'} registered will be refunded and notified.` : ''} This cannot be undone.`)) return;
      const reason = prompt('Reason for cancelling (optional, shown to attendees):', '') ?? '';
      try { const d = await api(`/events/${cancelEv.dataset.cancelEvent}/cancel`, { method: 'POST', body: { reason } }); toast(d.message, 'success'); await loadOrganizer(); showPanel('organizerEventsPanel'); }
      catch (err) { toast(err.message, 'error'); }
      return;
    }
    const featureBtn = e.target.closest('[data-feature]');
    const flashBtn = e.target.closest('[data-flash]');
    const endFlash = e.target.closest('[data-end-flash]');
    if (flashBtn) { const f = document.querySelector(`[data-flash-form="${flashBtn.dataset.flash}"]`); f?.classList.toggle('hidden'); f?.querySelector('select')?.focus(); return; }
    if (featureBtn || endFlash) {
      try {
        const d = featureBtn ? await api(`/events/${featureBtn.dataset.feature}/featured`, { method: 'POST', body: { featured: featureBtn.dataset.on !== '1' } })
          : await api(`/events/${endFlash.dataset.endFlash}/flash-sale`, { method: 'DELETE' });
        toast(d.message, 'success');
        await loadOrganizer(); showPanel('organizerEventsPanel'); loadHomePromo(); loadPublicEvents();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (delPromo) {
      try { toast((await api(`/events/${delPromo.dataset.event}/promo-codes/${delPromo.dataset.deletePromo}`, { method: 'DELETE' })).message); await openPromo(Number(delPromo.dataset.event)); }
      catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (editEvent) return startEventEdit(Number(editEvent.dataset.editEvent));
    if (attendance) return openAttendance(Number(attendance.dataset.attendance));
    if (panelLink) return showPanel(panelLink.dataset.panelLink);
    if (repeat) {
      repeat.disabled = true;
      try {
        const d = await api(`/events/${repeat.dataset.repeat}/repeat`, { method: 'POST', body: {} });
        toast(d.message, 'success');
        await loadOrganizer();
        startEventEdit(d.event.id); // straight into editing the copy, so the organizer can set the new date
        $('eventDate').focus();
      } catch (err) { toast(err.message, 'error'); repeat.disabled = false; }
      return;
    }
    if (newEvent) { showPanel('createEventPanel'); $('eventCommunity').value = newEvent.dataset.newEvent; $('eventName').focus(); return; }
    try {
      if (delC) {
        const c = state.organizer.communities.find(x => x.id === Number(delC.dataset.deleteCommunity));
        if (!confirm(`Delete “${c?.name}”? Its events, memberships and registrations will also be removed. This cannot be undone.`)) return;
        toast((await api(`/communities/${delC.dataset.deleteCommunity}`, { method: 'DELETE' })).message);
        if (state.editingCommunityId === c?.id) resetCommunityForm();
      } else if (delE) {
        if (!confirm('Delete this event? Registrations for it will also be removed.')) return;
        toast((await api(`/events/${delE.dataset.deleteEvent}`, { method: 'DELETE' })).message);
      } else return;
      await loadOrganizer();
    } catch (err) { toast(err.message, 'error'); }
  });

  $('organizerView').addEventListener('submit', async e => {
    const form = e.target.closest('[data-flash-form]');
    if (!form) return;
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const d = await api(`/events/${form.dataset.flashForm}/flash-sale`, { method: 'POST', body: { percent: Number(form.percent.value), hours: Number(form.hours.value) } });
      toast(`⚡ ${d.message}`, 'success');
      await loadOrganizer(); showPanel('organizerEventsPanel'); loadHomePromo(); loadPublicEvents();
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
  });

  // --- photo picker (community and event forms)
  function photoField(root) {
    const preview = root.querySelector('[data-photo-preview]');
    const file = root.querySelector('[data-photo-file]');
    const url = root.querySelector('[data-photo-url]');
    const value = root.querySelector('[data-photo-value]');
    const remove = root.querySelector('[data-photo-remove]');
    const status = root.querySelector('[data-photo-status]');
    const defaultStatus = status.textContent;
    const field = { uploading: false };
    function show(src) {
      value.value = src || '';
      remove.classList.toggle('hidden', !src);
      preview.classList.toggle('empty', !src);
      preview.innerHTML = src ? photo(src, 'Selected photograph', 'preview-photo') : '<span>No photo selected</span>';
    }
    field.set = src => { url.value = src && !src.startsWith('/uploads/') ? src : ''; file.value = ''; status.textContent = defaultStatus; status.classList.remove('is-error'); show(src); };
    file.addEventListener('change', async () => {
      const f = file.files[0];
      if (!f) return;
      field.uploading = true;
      status.textContent = 'Uploading photo…';
      status.classList.remove('is-error');
      try {
        const stored = await CC.uploadImage(f);
        url.value = '';
        show(stored);
        status.textContent = 'Photo uploaded. It will be saved when you publish.';
      } catch (err) {
        status.textContent = err.message;
        status.classList.add('is-error');
      } finally { field.uploading = false; file.value = ''; }
    });
    url.addEventListener('change', () => {
      const v = url.value.trim();
      if (v && !/^https:\/\//i.test(v)) { status.textContent = 'Image links must start with https://'; status.classList.add('is-error'); return; }
      status.textContent = defaultStatus; status.classList.remove('is-error');
      show(v);
    });
    remove.addEventListener('click', () => field.set(''));
    return field;
  }
  const communityPhoto = photoField(document.querySelector('[data-photo-field=community]'));
  const eventPhoto = photoField(document.querySelector('[data-photo-field=event]'));
  const productPhotos = [photoField(document.querySelector('[data-photo-field=product1]')), photoField(document.querySelector('[data-photo-field=product2]'))];

  // ---------- celebration pop-ups for organizers: what just happened, and the one next step ----------
  function celebrate(icon, eyebrow, title, bodyHtml, actions) {
    if (!CC.modal) return;
    const m = CC.modal(`<div class="welcome-pop org-pop"><p class="welcome-pop-icon" aria-hidden="true">${icon}</p><p class="eyebrow">${esc(eyebrow)}</p>
      <h2 class="cc-modal-title">${esc(title)}</h2>${bodyHtml}
      <div class="welcome-pop-actions">${actions.map((a, i) => a.href
        ? `<a class="${i === 0 ? 'primary-btn' : 'outline-btn'}" href="${esc(a.href)}"${a.blank ? ' target="_blank" rel="noopener"' : ''} data-pop="${i}">${esc(a.label)}</a>`
        : `<button class="${i === 0 ? 'primary-btn' : 'outline-btn'}" type="button" data-pop="${i}">${esc(a.label)}</button>`).join('')}</div></div>`, title);
    m.querySelectorAll('[data-pop]').forEach(b => b.addEventListener('click', () => { const a = actions[Number(b.dataset.pop)]; if (!a.href) CC.closeModal(); a.run?.(); }));
    CC.celebrate?.(2400);
    // A short history of what was celebrated on this page (also lets the automated tests check the moment).
    document.documentElement.dataset.celebrations = `${document.documentElement.dataset.celebrations || ''}|${eyebrow}: ${title}`;
    m.querySelector('[data-pop="0"]')?.focus();
  }
  const factList = rows => `<ul class="pop-facts">${rows.filter(r => r[1]).map(([k, v]) => `<li><span>${esc(k)}</span><b>${esc(v)}</b></li>`).join('')}</ul>`;
  const eventFacts = ev => factList([['Community', ev.community_name], ['When', ev.event_date ? `${formatDate(ev.event_date)} · ${ev.time_range || ev.event_time}` : 'No date yet'], ['Where', ev.venue]]);

  // ---------- one-product events: product, discounts and orders ----------
  const saleMode = () => (document.querySelector('input[name=sale_mode]:checked') || {}).value || 'ticket';
  const syncSaleMode = () => {
    const product = saleMode() === 'product';
    $('eventForm').classList.toggle('is-product', product);
    $('eventSubmit').textContent = 'Save';
  };
  document.querySelectorAll('input[name=sale_mode]').forEach(r => r.addEventListener('change', syncSaleMode));
  syncSaleMode(); // a new event sells one item: the old ticket-price fields stay hidden; price and discounts come in the next step
  const tierRows = (boxId, tiers, fromLabel) => {
    const rows = [...tiers, {}, {}, {}].slice(0, 3);
    $(boxId).innerHTML = rows.map((t, i) => `<div class="tier-input-row"><span>${fromLabel}</span><input type="number" min="2" step="1" data-tier-min="${i}" value="${t.min ?? ''}" aria-label="${fromLabel} (step ${i + 1})" placeholder="${i === 0 ? 'e.g. 3' : ''}"><span>→</span><input type="number" min="1" max="90" step="1" data-tier-pct="${i}" value="${t.percent ?? ''}" aria-label="Percent off (step ${i + 1})" placeholder="${i === 0 ? '10' : ''}"><span>% off</span></div>`).join('');
  };
  const readTiers = boxId => [...$(boxId).querySelectorAll('.tier-input-row')].map(r => ({ min: r.querySelector('[data-tier-min]').value.trim(), percent: r.querySelector('[data-tier-pct]').value.trim() })).filter(t => t.min || t.percent);
  let productEventId = null;
  const radioVal = name => (document.querySelector(`input[name=${name}]:checked`) || {}).value;
  const setRadio = (name, value) => document.querySelectorAll(`input[name=${name}]`).forEach(r => { r.checked = r.value === value; });
  const syncCommunityMode = () => {
    $('groupFields').classList.toggle('hidden', radioVal('community_mode') !== 'group');
  };
  document.querySelectorAll('input[name=community_mode]').forEach(r => r.addEventListener('change', () => { syncCommunityMode(); productExample(); }));
  document.querySelectorAll('input[name=payment_mode]').forEach(r => r.addEventListener('change', productExample));
  // Ticket or product: a preset that fills in sensible values (the organizer can still change anything).
  document.querySelectorAll('input[name=item_kind]').forEach(r => r.addEventListener('change', () => {
    if (r.value === 'ticket') {
      if (!$('prodName').value || $('prodName').value === 'Ticket') $('prodName').value = 'Ticket';
      $('prodUnit').value = 'ticket'; $('prodMax').value = '1';
      if (!$('prodDetails').value) $('prodDetails').value = 'Your place at the event. Show the QR code at the door.';
      // A ticket starts with a plain price: no suggested discounts (add an early-bird stage if you want one).
      $('qtyTierInputs').querySelectorAll('input').forEach(i => { i.value = ''; });
      $('timeTierInputs').querySelectorAll('[data-time-until], [data-time-pct]').forEach(i => { i.value = ''; });
      setRadio('community_mode', 'none');
    } else {
      if ($('prodName').value === 'Ticket') $('prodName').value = '';
      if ($('prodUnit').value === 'ticket') $('prodUnit').value = 'item';
      if ($('prodMax').value === '1') $('prodMax').value = '';
      if ($('prodDetails').value === 'Your place at the event. Show the QR code at the door.') $('prodDetails').value = '';
      setRadio('community_mode', 'group');
    }
    syncCommunityMode(); productExample(); profitPlanner();
  }));
  /** datetime-local value for `days` from today at 23:59, but never after the event starts. */
  const stageDefault = (days, ev) => {
    const d = new Date(); d.setDate(d.getDate() + days);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T23:59`;
    const start = ev ? `${ev.event_date}T${ev.event_time}` : null;
    return start && iso >= start ? '' : iso;
  };
  function timeRows(tiers, ev) {
    const defaults = [['Early bird', 25, 3], ['Mid bird', 15, 7], ['Late bird', 5, 0]];
    // Suggested stages only where they fit before the event starts (otherwise the row is left empty, not half-filled).
    const rows = tiers ? [...tiers, {}, {}, {}].slice(0, 3) : defaults.map(([name, percent, days]) => { const until = days ? stageDefault(days, ev) : ''; return until ? { name, percent, until } : { name }; });
    $('timeTierInputs').innerHTML = rows.map((t, i) => `<div class="tier-input-row time-row"><input type="text" maxlength="30" data-time-name="${i}" value="${esc(t.name || defaults[i][0])}" aria-label="Stage ${i + 1} name">
      <span>ends</span><input type="datetime-local" data-time-until="${i}" value="${esc(t.until || '')}" aria-label="Stage ${i + 1} ends">
      <span>→</span><input type="number" min="1" max="90" step="1" data-time-pct="${i}" value="${t.percent ?? ''}" aria-label="Stage ${i + 1} percent off" placeholder="${defaults[i][1]}"><span>% off</span></div>`).join('');
  }
  const readTimeRows = () => [...$('timeTierInputs').querySelectorAll('.time-row')].map(r => ({
    name: r.querySelector('[data-time-name]').value.trim(), until: r.querySelector('[data-time-until]').value, percent: r.querySelector('[data-time-pct]').value.trim()
  })).filter(t => t.until || t.percent);
  async function openProduct(id, isNew) {
    productEventId = id;
    const ev = state.organizer.events.find(x => x.id === id);
    showPanel('productPanel');
    clearFieldErrors($('productForm'));
    setMessage($('productMessage'), '');
    $('productIntro').textContent = isNew ? 'Say what people get: a ticket, or a product they can buy several of. After saving, publish the event from My events.' : 'What people get at this event, its price and discounts. Saving does not publish: use the Published switch in My events.';
    $('productTitle').textContent = `What people get at “${ev ? ev.name : 'your event'}”`;
    let p = null;
    try { p = (await api(`/events/${id}/product`)).product; } catch { p = null; }
    $('prodName').value = p?.name || '';
    $('prodUnit').value = p?.unit_label || 'item';
    $('prodDetails').value = p?.details || '';
    productPhotos.forEach((f, i) => f.set(p?.images?.[i] || ''));
    $('prodPrice').value = p ? (p.unit_pence / 100).toFixed(2) : '';
    timeRows(p ? p.time_tiers : null, ev);
    setRadio('community_mode', p && p.community_mode === 'none' ? 'none' : 'group');
    $('prodCommunityBase').value = p ? (p.community_percent || '') : 5;
    setRadio('payment_mode', p?.payment_mode || 'online');
    setRadio('item_kind', p ? (p.is_ticket ? 'ticket' : 'product') : '');
    syncCommunityMode();
    $('prodCost').value = p?.cost_pence != null ? (p.cost_pence / 100).toFixed(2) : '';
    $('prodStock').value = p?.stock ?? '';
    $('prodMax').value = p?.max_per_person ?? '';
    tierRows('qtyTierInputs', p ? p.qty_tiers : [{ min: 3, percent: 10 }, { min: 6, percent: 20 }], 'From');
    tierRows('volTierInputs', p ? p.volume_tiers : [{ min: 25, percent: 10 }, { min: 50, percent: 20 }], 'When total reaches');
    productExample();
    profitPlanner();
    $('prodName').focus();
  }
  /** A one-line worked example so the organizer can see how the discounts add up. */
  function productExample() {
    const unit = Math.round(Number($('prodPrice').value) * 100);
    if (!unit) { $('prodExample').innerHTML = ''; return; }
    const num = list => list.map(t => ({ min: Number(t.min), percent: Number(t.percent) })).filter(t => t.min && t.percent);
    const q = num(readTiers('qtyTierInputs'));
    const vt = radioVal('community_mode') === 'group' ? num(readTiers('volTierInputs')) : [];
    const stage = readTimeRows().map(t => Number(t.percent)).filter(Boolean)[0] || 0;
    const qty = q.length ? Math.max(...q.map(t => t.min)) : 3;
    const qp = q.filter(t => qty >= t.min).reduce((a, t) => Math.max(a, t.percent), 0);
    const vp = vt.length ? Math.max(...vt.map(t => t.percent)) : 0;
    const each = Math.round(unit * (100 - stage) / 100 * (100 - qp) / 100 * (100 - vp) / 100);
    const credits = false;
    const pay = credits ? unit * qty : each * qty;
    const member = 0;
    const back = (credits ? (unit - each) * qty : 0) + member;
    $('prodExample').innerHTML = `<strong>Example</strong><span>Someone who orders <b>${qty}</b>${stage ? ' in the first stage' : ''}${vp ? ', once the top group step is reached,' : ''} pays <b>${money(pay)}</b>${credits ? '' : ` (${money(each)} each instead of ${money(unit)})`}${back ? ` and gets <b>${money(back)}</b> back as Community Credits` : ''}.</span>`;
  }
  /**
   * Profit planner: for each milestone (and selling out), what one item costs buyers, what the organizer takes,
   * their costs, the credits they give back and the profit left — so everyone can come out ahead.
   */
  function profitPlanner() {
    const unit = Math.round(Number($('prodPrice').value) * 100);
    const box = $('profitTable');
    const stages = readTimeRows().filter(t => Number(t.percent));
    const sel = $('planStage'), keep = sel.value;
    sel.innerHTML = stages.map((t, i) => `<option value="${Number(t.percent)}">${esc(t.name || `Stage ${i + 1}`)} (${Number(t.percent)}% off)</option>`).join('') + '<option value="0">Normal price</option>';
    if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
    if (!unit) { box.innerHTML = '<p class="muted">Enter the normal price to see the plan.</p>'; return; }
    const num = list => list.map(t => ({ min: Number(t.min), percent: Number(t.percent) })).filter(t => t.min && t.percent);
    const best = (tiers, n) => tiers.filter(t => n >= t.min).reduce((a, t) => Math.max(a, t.percent), 0);
    const q = num(readTiers('qtyTierInputs'));
    const mode = radioVal('community_mode');
    const vt = mode === 'group' ? num(readTiers('volTierInputs')) : [];
    const memberPct = 0;
    const asCredits = false;
    const cost = $('prodCost').value === '' ? null : Math.round(Number($('prodCost').value) * 100);
    const stock = Number($('prodStock').value) || null;
    const per = Number($('planQty').value) || 1;
    const time = Number(sel.value) || 0;
    const levels = [...new Set([...vt.map(t => t.min), ...(stock ? [stock] : []), ...(vt.length ? [] : [10, 25, 50])])].filter(n => !stock || n <= stock).sort((a, b) => a - b);
    const rows = levels.map(n => {
      const each = Math.round(unit * (100 - time) / 100 * (100 - best(q, per)) / 100 * (100 - best(vt, n)) / 100);
      const take = asCredits ? unit * n : each * n;
      const credits = (asCredits ? (unit - each) * n : 0) + Math.round(take * memberPct / 100);
      const costs = cost == null ? null : cost * n;
      const profit = costs == null ? null : take - costs - credits;
      return { n, each, take, credits, costs, profit, save: (unit - each) * n + (asCredits ? 0 : Math.round(take * memberPct / 100)) };
    });
    box.innerHTML = `<div class="table-wrap"><table class="planner-table"><thead><tr><th>If this many sell</th><th>Buyers pay each</th><th>You take</th><th>Your cost</th><th>Credits you give back</th><th>Your profit</th><th>Buyers save in total</th></tr></thead><tbody>
      ${rows.map(r => `<tr class="${r.profit != null && r.profit < 0 ? 'is-loss' : ''}"><td><b>${r.n}</b>${vt.some(t => t.min === r.n) ? ` <small>👥 ${best(vt, r.n)}% for all</small>` : r.n === stock ? ' <small>sold out</small>' : ''}</td>
        <td>${money(asCredits ? unit : r.each)}</td><td>${money(r.take)}</td><td>${r.costs == null ? '—' : money(r.costs)}</td><td>${r.credits ? money(r.credits) : '—'}</td>
        <td><b>${r.profit == null ? 'Add your cost' : `${r.profit < 0 ? '−' : ''}${money(Math.abs(r.profit))}`}</b></td><td>${money(r.save + (asCredits ? r.credits : 0))}</td></tr>`).join('')}
    </tbody></table></div>
    ${rows.some(r => r.profit != null && r.profit < 0) ? '<p class="planner-warn">⚠️ Some levels lose money. Lower a discount, raise the price, or check your cost.</p>' : cost != null ? '<p class="planner-ok">✓ Everyone comes out ahead: buyers save, and you still make a profit at every level.</p>' : ''}
    <p class="muted small-note">Assumes a typical order of ${per} and ${time ? `${time}% off for ordering in that stage` : 'the normal price'}. Credits are counted as a cost because members spend them on your next event.</p>`;
  }
  $('productForm').addEventListener('input', () => { productExample(); profitPlanner(); });
  $('productForm').addEventListener('change', profitPlanner);
  $('productForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (productPhotos.some(f => f.uploading)) return setMessage($('productMessage'), 'Please wait for the photo to finish uploading.', 'error');
    clearFieldErrors($('productForm'));
    const body = {
      name: $('prodName').value.trim(), unit_label: $('prodUnit').value.trim(), details: $('prodDetails').value.trim(),
      images: productPhotos.map(f => document.querySelectorAll('[data-photo-field^=product] [data-photo-value]')[productPhotos.indexOf(f)].value).filter(Boolean),
      unit_price: $('prodPrice').value.trim(), time_tiers: readTimeRows(), community_mode: radioVal('community_mode'), community_percent: $('prodCommunityBase').value.trim(),
      payment_mode: radioVal('payment_mode'), cost_price: $('prodCost').value.trim(), qty_tiers: readTiers('qtyTierInputs'), volume_tiers: readTiers('volTierInputs'), stock: $('prodStock').value.trim(), max_per_person: $('prodMax').value.trim()
    };
    if (!body.name) { setMessage($('productMessage'), 'Add the product name.', 'error'); $('prodName').classList.add('field-error'); $('prodName').focus(); return; }
    if (body.unit_price === '') { setMessage($('productMessage'), 'Add the price for one (0 if it is free).', 'error'); $('prodPrice').classList.add('field-error'); $('prodPrice').focus(); return; }
    $('productSubmit').disabled = true;
    try {
      const d = await api(`/events/${productEventId}/product`, { method: 'PUT', body });
      const savedId = productEventId;
      await loadOrganizer();
      showPanel('organizerEventsPanel');
      const ev = state.organizer.events.find(x => x.id === savedId);
      document.querySelector(`[data-event-item="${savedId}"]`)?.classList.add('just-added');
      if (ev && ev.is_draft) {
        const ready = ev.can_publish;
        celebrate(ready ? '✅' : '💾', ready ? 'READY TO PUBLISH' : 'SAVED', ready ? `“${ev.name}” is ready to publish` : `Saved what people get for “${ev.name}”`,
          `${factList([['Item', d.product?.name], ['Price', d.product ? (d.product.unit_pence ? `£${(d.product.unit_pence / 100).toFixed(2)} each` : 'Free') : ''], ['Stock', d.product?.stock ? `${d.product.stock}` : 'No limit']])}
           <p class="pop-next">${ready ? 'Publish it now, or later with the <b>Published</b> switch in My events. Until then only you can see it.' : `Before you can publish, add: <b>${esc(ev.publish_missing.join(', '))}</b>.`}</p>`,
          ready ? [{ label: 'Publish now', run: () => publishEvent(savedId) }, { label: 'Not yet' }]
                : [{ label: 'Edit event details', run: () => startEventEdit(savedId) }, { label: 'Close' }]);
      } else toast(d.message, 'success');
    } catch (err) {
      setMessage($('productMessage'), err.message, 'error');
      const map = { product_name: 'prodName', product_details: 'prodDetails', unit_price: 'prodPrice', time_tiers: 'timeTierInputs', stock: 'prodStock', max_per_person: 'prodMax', unit_label: 'prodUnit', qty_tiers: 'qtyTierInputs', volume_tiers: 'volTierInputs', community_percent: 'prodCommunityBase' };
      const el = map[err.field] && $(map[err.field]);
      if (el) { el.classList.add('field-error'); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); (el.querySelector?.('input') || el).focus?.(); }
    } finally { $('productSubmit').disabled = false; }
  });
  async function openOrders(id) {
    showPanel('ordersPanel');
    const box = $('ordersContent');
    box.innerHTML = '<p class="muted">Loading orders…</p>';
    try {
      const d = await api(`/events/${id}/orders`);
      const ev = state.organizer.events.find(x => x.id === id);
      const unit = d.product.unit_label || 'item';
      $('ordersTitle').textContent = `Orders — ${ev ? ev.name : d.product.name}`;
      $('ordersIntro').textContent = `${d.product.name}. Scan each person's QR code at the event to see how many to give them.`;
      const t = d.totals;
      box.innerHTML = `<div class="attendance-summary"><div><b>${t.items}</b><small>${esc(/(s|x|z|ch|sh)$/.test(unit) ? `${unit}es` : `${unit}s`)} ordered</small></div><div><b>${t.orders}</b><small>orders</small></div><div><b>${t.collected_items}</b><small>handed out</small></div></div>
        <div class="money-split"><div><b>${money(t.paid_online_pence)}</b><small>paid online</small></div><div><b>${money(t.to_collect_pence)}</b><small>to collect at the event</small></div>
          <div><b>−${money(t.fee_pence)}</b><small>platform fee (${t.fee_percent}%)</small></div><div class="is-total"><b>${money(t.expected_pence - t.fee_pence)}</b><small>yours, after the fee</small></div>
          ${t.cost_pence != null ? `<div><b>${money(t.expected_pence - t.fee_pence - t.cost_pence - t.credits_pence)}</b><small>profit after costs &amp; credits</small></div>` : ''}</div>
        <p class="muted small-note">Online payments are held by Community Connect and paid out to you after the event (minus the fee). For sales taken at the event, the fee is taken off your payout.</p>
        ${d.stats.next_volume ? `<p class="muted">👥 ${d.stats.next_volume.remaining} more ${esc(/(s|x|z|ch|sh)$/.test(unit) ? `${unit}es` : `${unit}s`)} and everyone gets ${d.stats.next_volume.percent}% off.</p>` : ''}
        <p><a class="primary-btn" href="checkin.html?event=${id}">📷 Scan orders at the event</a></p>
        ${d.orders.length ? `<div class="table-wrap"><table class="orders-table"><thead><tr><th>Name</th><th>How many</th><th>Each</th><th>Amount</th><th>Status</th></tr></thead><tbody>
          ${d.orders.map(o => `<tr><td>${esc(o.holder_name)}</td><td><b>${o.quantity}</b></td><td>${money(o.unit_pence)}</td><td>${money(o.total_pence)}</td><td>${o.status === 'collected' ? '✓ Collected' : o.status === 'paid' ? (o.total_pence ? '💳 Paid online' : 'Free') : '💷 Pay at the event'}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">No orders yet. Share the event link to get people ordering.</p>'}`;
    } catch (err) { box.innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
  }

  // --- community form
  CC.locationAutocomplete({
    input: $('communityTown'), list: $('communityTownSuggestions'), status: $('communityLocationStatus'),
    onSelect: r => {
      $('communityTown').value = r.type === 'Postcode' || r.type === 'Postcode district' ? (r.area || r.name) : r.name;
      if (r.postcode) $('communityPostcode').value = r.postcode;
      $('communityLatitude').value = r.lat;
      $('communityLongitude').value = r.lon;
      setMessage($('communityLocationStatus'), `Map position set from ${r.label} (${r.lat.toFixed(4)}, ${r.lon.toFixed(4)}).`, 'success');
    },
    onClear: () => {
      $('communityLatitude').value = '';
      $('communityLongitude').value = '';
      setMessage($('communityLocationStatus'), 'Pick a suggestion to set the exact map position (or we will look up the town when you publish).');
    }
  });

  const COMMUNITY_FIELDS = { name: 'communityName', category: 'communityCategory', description: 'communityDescription', story: 'communityStory', town: 'communityTown', address: 'communityAddress', postcode: 'communityPostcode', latitude: 'communityLatitude', longitude: 'communityLongitude' };
  const EVENT_FIELDS = { community_id: 'eventCommunity', name: 'eventName', event_date: 'eventDate', event_time: 'eventTime', end_time: 'eventEndTime', venue: 'eventVenue', description: 'eventDescription', price: 'eventPrice', capacity: 'eventCapacity', early_price: 'eventEarlyPrice', early_until: 'eventEarlyUntil', early_limit: 'eventEarlyLimit' };


  function clearFieldErrors(form) { form.querySelectorAll('.field-error').forEach(el => el.classList.remove('field-error')); }
  function markField(map, field) {
    const el = map[field] && $(map[field]);
    if (el) { el.classList.add('field-error'); el.focus(); }
  }

  function startEdit(id) {
    const c = state.organizer.communities.find(x => x.id === id);
    if (!c) return;
    state.editingCommunityId = id;
    showPanel('createCommunityPanel');
    $('communityFormTitle').textContent = `Edit “${c.name}”`;
    $('communitySubmit').textContent = 'Save changes';
    $('cancelEditBtn').classList.remove('hidden');
    for (const [k, idName] of Object.entries(COMMUNITY_FIELDS)) $(idName).value = c[k] ?? '';
    communityPhoto.set(c.image_url);
    setMessage($('communityLocationStatus'), `Map position: ${Number(c.latitude).toFixed(4)}, ${Number(c.longitude).toFixed(4)}`);
    setMessage($('communityMessage'), '');
    $('communityName').focus();
  }
  function resetCommunityForm() {
    state.editingCommunityId = null;
    $('communityForm').reset();
    communityPhoto.set('');
    clearFieldErrors($('communityForm'));
    $('communityFormTitle').textContent = 'Create a community';
    $('communitySubmit').textContent = 'Publish community';
    $('cancelEditBtn').classList.add('hidden');
    setMessage($('communityLocationStatus'), 'Pick a suggestion to set the exact map position.');
  }
  $('cancelEditBtn').onclick = () => { resetCommunityForm(); setMessage($('communityMessage'), ''); };

  $('communityForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!isOrganizer()) return openAuth(CC.user ? 'login' : 'register', { role: 'organizer', message: 'Organizer accounts can publish communities and events.', onSuccess: u => openView(u.role) });
    const form = e.target;
    clearFieldErrors(form);
    if (communityPhoto.uploading) return setMessage($('communityMessage'), 'Please wait for the photo to finish uploading.', 'error');
    const body = Object.fromEntries(Object.entries(COMMUNITY_FIELDS).map(([k, idName]) => [k, $(idName).value.trim()]));
    body.image_url = $('communityImage').value;
    const missing = ['name', 'category', 'description', 'town'].find(k => !body[k]);
    if (missing) { setMessage($('communityMessage'), 'Please complete all fields marked with *.', 'error'); return markField(COMMUNITY_FIELDS, missing); }
    const editing = state.editingCommunityId;
    $('communitySubmit').disabled = true;
    setMessage($('communityMessage'), editing ? 'Saving changes…' : 'Publishing…');
    try {
      const d = await api(editing ? `/communities/${editing}` : '/communities', { method: editing ? 'PUT' : 'POST', body });
      resetCommunityForm();
      setMessage($('communityMessage'), `${d.message} “${d.community.name}” is now visible in public discovery.`, 'success');
      await loadOrganizer();
      if (editing) { toast(d.message, 'success'); return; }
      const c = d.community;
      showPanel('manageCommunityPanel');
      celebrate('🎉', 'COMMUNITY CREATED', `Congratulations, “${c.name}” is live!`,
        `<p class="muted">People can now find it in Explore and join it.</p>${factList([['Category', c.category], ['Town', c.town], ['Members', '0 so far']])}`,
        [{ label: 'Create your first event →', run: () => { resetEventForm(); showPanel('createEventPanel'); $('eventCommunity').value = String(c.id); $('eventName').focus(); } },
         { label: 'See the community page', href: `community.html?id=${c.id}` },
         { label: 'Close' }]);
    } catch (err) {
      setMessage($('communityMessage'), err.message, 'error');
      if (err.field) markField(COMMUNITY_FIELDS, err.field);
    } finally { $('communitySubmit').disabled = false; }
  });

  function startEventEdit(id) {
    const ev = state.organizer.events.find(x => x.id === id);
    if (!ev) return;
    state.editingEventId = id;
    showPanel('createEventPanel');
    $('eventFormTitle').textContent = `${ev.is_draft ? 'Edit draft' : 'Edit'}: “${ev.name}”`;
    $('eventFormIntro').innerHTML = ev.is_draft
      ? 'This event is an <b>unpublished draft</b>. Save your changes, then use the <b>Published</b> switch in My events once everything marked * is filled in.'
      : 'This event is <b>published</b>. Saving updates it straight away; to hide it, use the Published switch in My events.';
    $('eventSubmit').textContent = 'Save';
    $('cancelEventEditBtn').classList.remove('hidden');
    $('eventCommunity').value = ev.community_id;
    $('eventCommunity').disabled = true;
    $('eventName').value = ev.name;
    $('eventDate').value = ev.event_date;
    $('eventTime').value = ev.event_time || '';
    $('eventEndTime').value = ev.end_time || '';
    $('eventVenue').value = ev.venue || '';
    $('eventDescription').value = ev.description || '';
    $('eventPrice').value = ev.price_pence ? (ev.price_pence / 100).toFixed(2) : '';
    $('eventCapacity').value = ev.capacity ?? '';
    $('eventEarlyPrice').value = ev.early_price_pence != null ? (ev.early_price_pence / 100).toFixed(2) : '';
    $('eventEarlyUntil').value = ev.early_until || '';
    $('eventEarlyLimit').value = ev.early_limit ?? '';
    eventPhoto.set(ev.image_url);
    document.querySelectorAll('input[name=sale_mode]').forEach(r => { r.checked = r.value === (ev.sale_mode || 'ticket'); r.disabled = true; });
    syncSaleMode();
    setMessage($('eventMessage'), '');
    $('eventName').focus();
  }
  function resetEventForm() {
    state.editingEventId = null;
    $('eventForm').reset();
    $('eventCommunity').disabled = false;
    eventPhoto.set('');
    document.querySelectorAll('input[name=sale_mode]').forEach(r => { r.disabled = false; });
    syncSaleMode();
    clearFieldErrors($('eventForm'));
    $('eventFormTitle').textContent = 'Create an event';
    $('eventFormIntro').innerHTML = 'Saving keeps it as an unpublished draft that only you can see. Publish it from <b>My events</b> when it\'s ready. Fields marked * are needed before you can publish.';
    $('eventSubmit').textContent = 'Save';
    $('cancelEventEditBtn').classList.add('hidden');
  }
  $('cancelEventEditBtn').onclick = () => { resetEventForm(); setMessage($('eventMessage'), ''); showPanel('organizerEventsPanel'); };

  $('eventForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!isOrganizer()) return openAuth(CC.user ? 'login' : 'register', { role: 'organizer', message: 'Organizer accounts can publish communities and events.', onSuccess: u => openView(u.role) });
    const form = e.target;
    clearFieldErrors(form);
    if (eventPhoto.uploading) return setMessage($('eventMessage'), 'Please wait for the photo to finish uploading.', 'error');
    const body = Object.fromEntries(Object.entries(EVENT_FIELDS).map(([k, idName]) => [k, $(idName).value.trim()]));
    body.image_url = $('eventImage').value;
    const editing = state.editingEventId;
    const ev = editing ? state.organizer.events.find(x => x.id === editing) : null;
    // A draft only needs a community and a name to be saved; a published event must stay complete.
    const required = ev && !ev.is_draft ? ['name', 'event_date', 'event_time', 'end_time', 'venue'] : ['community_id', 'name'];
    const missing = required.find(k => !body[k]);
    if (missing) {
      setMessage($('eventMessage'), !state.organizer.communities.length ? 'Create a community before adding events.'
        : ev && !ev.is_draft ? 'A published event needs a date, start and end time and a venue.' : 'Choose the community and give the event a name to save it.', 'error');
      return markField(EVENT_FIELDS, missing);
    }
    if (body.event_time && body.end_time && body.end_time <= body.event_time) { setMessage($('eventMessage'), 'The end time must be after the start time.', 'error'); return markField(EVENT_FIELDS, 'end_time'); }
    $('eventSubmit').disabled = true;
    setMessage($('eventMessage'), 'Saving…');
    try {
      if (!editing) body.sale_mode = 'product'; // every new event sells one item: a ticket or a product
      if (!editing || (ev && ev.sale_mode === 'product')) { body.price = ''; body.capacity = ''; body.early_price = ''; body.early_until = ''; body.early_limit = ''; }
      const d = await api(editing ? `/events/${editing}` : '/events', { method: editing ? 'PUT' : 'POST', body });
      resetEventForm();
      setMessage($('eventMessage'), '');
      // After saving, go back to the event summary (My events), where the event can be published once it's complete.
      const next = d.event.is_draft && d.event.publish_missing && d.event.publish_missing.length
        ? ` Still needed to publish: ${d.event.publish_missing.join(', ')}.` : d.event.is_draft ? ' Switch it to Published when you are ready.' : '';
      await loadOrganizer();
      showPanel('organizerEventsPanel');
      const item = document.querySelector(`[data-event-item="${d.event.id}"]`);
      if (item) { item.classList.add('just-added'); item.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      const saved = d.event;
      if (!editing && saved.sale_mode === 'product') {
        celebrate('🎉', 'EVENT CREATED', `Congratulations, you created “${saved.name}”!`,
          `${eventFacts(saved)}<p class="pop-next">📝 It's saved as a <b>draft</b>, so only you can see it. <b>Next:</b> say what people get and set the <b>price and discounts</b> (early bird, buy more pay less, group discount). Then switch it to <b>Published</b> in My events.</p>`,
          [{ label: 'Next: price & discounts →', run: () => openProduct(saved.id, true) }, { label: 'Later' }]);
      } else toast(`${d.message}${next}`, 'success');
    } catch (err) {
      setMessage($('eventMessage'), err.message, 'error');
      if (err.field) markField(EVENT_FIELDS, err.field);
    } finally { $('eventSubmit').disabled = false; }
  });

  // --- attendance check-in
  async function openAttendance(id) {
    showPanel('attendancePanel');
    const box = $('attendanceContent');
    box.innerHTML = '<p class="muted">Loading registrations…</p>';
    try {
      const { event, attendees } = await api(`/events/${id}/attendees`);
      const came = attendees.filter(a => a.attended).length;
      $('attendanceTitle').textContent = `Attendance — ${event.name}`;
      $('attendanceIntro').textContent = `${event.community_name} · ${formatDate(event.event_date)} · ${event.event_time}. ${event.has_started ? 'Tick the people who came; this feeds your analytics.' : 'Check-in is open — scan QR tickets at the door or tick people here.'}`;
      box.innerHTML = `<div class="attendance-summary"><div><b id="attCount">${came}</b><small>of ${attendees.length} attended</small></div><div><b>${money(event.revenue_pence)}</b><small>ticket revenue</small></div><div><b>${event.avg_rating ? '★ ' + event.avg_rating : '–'}</b><small>${plural(event.rating_count, 'rating')}</small></div>
          <div><b>${attendees.filter(a => a.checked_in_by).length}</b><small>checked in by QR</small></div>
          <a class="outline-btn" href="checkin.html?event=${event.id}">📷 Open QR scanner</a>
          ${attendees.length ? '<button class="outline-btn" type="button" id="markAllBtn">✓ Mark everyone as attended</button>' : ''}</div>
        ${attendees.length ? `<div class="attendance-list">${attendees.map(a => `<label class="attendee${a.attended ? ' is-in' : ''}">
            <input type="checkbox" data-user="${a.user_id}" ${a.attended ? 'checked' : ''}>
            <span class="attendee-name"><strong>${esc(a.name)}</strong><small>${esc(a.email)} · ${a.amount_pence ? `${CC.ticketLabel(a.ticket_type)} · paid ${money(a.amount_pence)}${a.promo_code ? ` (${esc(a.promo_code)})` : ''}` : 'Free'}</small></span>
            <span class="attendee-rating">${a.checked_in_by ? '<em class="qr-tag">QR ✓</em>' : ''}${a.rating ? '★'.repeat(a.rating) : ''}</span></label>`).join('')}</div>`
          : '<p class="muted">Nobody registered for this event.</p>'}`;
      const update = () => { $('attCount').textContent = box.querySelectorAll('input[data-user]:checked').length; };
      box.querySelectorAll('input[data-user]').forEach(cb => cb.addEventListener('change', async () => {
        cb.disabled = true;
        try {
          await api(`/events/${id}/attendees/${cb.dataset.user}`, { method: 'PUT', body: { attended: cb.checked } });
          cb.closest('.attendee').classList.toggle('is-in', cb.checked);
        } catch (err) { cb.checked = !cb.checked; toast(err.message, 'error'); }
        finally { cb.disabled = false; update(); }
      }));
      $('markAllBtn')?.addEventListener('click', async () => {
        try { toast((await api(`/events/${id}/attendees/all`, { method: 'POST', body: {} })).message, 'success'); await openAttendance(id); }
        catch (err) { toast(err.message, 'error'); }
      });
    } catch (err) { box.innerHTML = `<p class="muted error-text">${esc(err.message)}</p>`; }
  }

  // --- promo codes
  async function openPromo(id) {
    showPanel('promoPanel');
    const box = $('promoContent');
    box.innerHTML = '<p class="muted">Loading promo codes…</p>';
    try {
      const ev = state.organizer.events.find(x => x.id === id);
      const { promo_codes: codes } = await api(`/events/${id}/promo-codes`);
      $('promoTitle').textContent = `Promo codes — ${ev ? ev.name : 'event'}`;
      $('promoIntro').textContent = ev ? `${ev.community_name} · ${formatDate(ev.event_date)} · standard ${money(ev.price_pence)}${ev.early_price_pence != null ? ` · early bird ${money(ev.early_price_pence)}` : ''}. Codes take a percentage off the current price.` : '';
      box.innerHTML = `
        <form class="promo-create" id="promoCreate" novalidate>
          <label>Code <input id="promoCode" maxlength="20" placeholder="e.g. STUDENT20" autocomplete="off"></label>
          <label>% off <input id="promoPercent" type="number" min="5" max="100" step="1" placeholder="20"></label>
          <label>Max uses <span class="optional">(optional)</span><input id="promoMax" type="number" min="1" step="1" placeholder="Unlimited"></label>
          <button class="primary-btn" type="submit">Create code</button>
        </form>
        <p class="form-message" id="promoMessage" role="status"></p>
        ${codes.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Code</th><th class="num">Discount</th><th class="num">Used</th><th class="num">Discount given</th><th></th></tr></thead><tbody>
          ${codes.map(c => `<tr><td><b>${esc(c.code)}</b></td><td class="num">${c.percent_off}%</td><td class="num">${c.uses}${c.max_uses ? ` / ${c.max_uses}` : ''}</td><td class="num">${money(c.discount_given_pence)}</td><td><button class="text-btn danger-link" type="button" data-delete-promo="${c.id}" data-event="${id}">Delete</button></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">No promo codes yet. Create one above and share it, e.g. on social media or with students.</p>'}`;
      $('promoCreate').onsubmit = async e => {
        e.preventDefault();
        try {
          const d = await api(`/events/${id}/promo-codes`, { method: 'POST', body: { code: $('promoCode').value, percent_off: $('promoPercent').value, max_uses: $('promoMax').value } });
          toast(d.message, 'success');
          await loadOrganizer();
          await openPromo(id);
        } catch (err) { setMessage($('promoMessage'), err.message, 'error'); }
      };
    } catch (err) { box.innerHTML = `<p class="muted error-text">${esc(err.message)}</p>`; }
  }

  // --- analytics
  const monthName = key => new Date(`${key}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short' });
  const moneyTick = (p, axis) => axis && p >= 100000 ? `£${(p / 100000).toFixed(p % 100000 ? 1 : 0)}k` : money(p);
  let analyticsTicket = 0;

  async function loadAnalytics() {
    const box = $('analyticsContent');
    const ticket = ++analyticsTicket;
    if (!box.dataset.loaded) box.innerHTML = '<p class="muted">Loading analytics…</p>';
    try {
      const data = await api(`/organizer/analytics?months=${$('analyticsMonths').value}`);
      if (ticket !== analyticsTicket) return;
      box.dataset.loaded = '1';
      renderAnalytics(data);
    } catch (err) { box.innerHTML = `<p class="muted error-text">${esc(err.message)}</p>`; }
  }
  $('analyticsMonths').onchange = loadAnalytics;

  function renderAnalytics(d) {
    const s = d.summary;
    const box = $('analyticsContent');
    const firstMonth = d.monthly[0].month;
    const recent = d.per_event.filter(e => e.event_date.slice(0, 7) >= firstMonth);
    const thisMonth = d.member_growth[d.member_growth.length - 1];
    const upcomingBooked = d.upcoming.reduce((n, e) => n + e.registered, 0);
    const kpi = (label, value, sub) => `<div class="kpi"><small>${label}</small><b>${value}</b><span>${sub}</span></div>`;
    box.innerHTML = `
      <div class="kpi-row">
        ${kpi('Ticket revenue', money(s.revenue_pence), `${money(s.revenue_upcoming_pence)} booked for upcoming events`)}
        ${kpi('Registrations', s.registrations_total, `across ${plural(s.events_total, 'event')}`)}
        ${kpi('Attendance rate', s.attendance_rate == null ? '–' : s.attendance_rate + '%', `${s.attended} of ${s.registrations_past} registered came`)}
        ${kpi('Average rating', s.avg_rating == null ? '–' : '★ ' + s.avg_rating, `from ${plural(s.ratings, 'rating')}`)}
        ${kpi('Memberships', s.members, `+${thisMonth.new_members} this month`)}
        ${kpi('Upcoming events', s.events_upcoming, `${upcomingBooked} places booked`)}
      </div>
      ${d.earnings ? `<section class="viz-card viz-wide earnings-card"><header class="table-head"><div><h4>Your earnings &amp; payouts</h4><p>Community Connect collects ticket payments and keeps a ${d.earnings.fee_percent}% platform fee. After each event, the rest is paid out to you.</p></div></header>
        <div class="kpi-row">
          ${kpi('Ticket sales', money(d.earnings.gross_pence), `− ${money(d.earnings.fee_pence)} platform fee (${d.earnings.fee_percent}%)`)}
          ${kpi('Your earnings', money(d.earnings.net_pence), 'after the platform fee')}
          ${kpi('Paid to you', money(d.earnings.paid_pence), `${money(d.earnings.ready_pence)} ready · ${money(d.earnings.pending_pence)} after upcoming events`)}
        </div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>Event</th><th class="num">Tickets</th><th class="num">Sales</th><th class="num">Platform fee</th><th class="num">You receive</th><th>Status</th></tr></thead>
        <tbody>${d.earnings.payouts.map(p => `<tr><td>${esc(p.event_name)}<br><small class="muted">${esc(formatDate(p.event_date, { short: true }))}</small></td><td class="num">${p.tickets}</td><td class="num">${money(p.gross_pence)}</td><td class="num">−${money(p.fee_pence)}</td><td class="num"><strong>${money(p.net_pence)}</strong></td><td><span class="status-pill st-${p.status}">${{ pending: 'After the event', ready: 'Being paid', paid: 'Paid' }[p.status]}</span>${p.status === 'paid' && p.reference ? `<br><small class="muted">${esc(p.reference)}</small>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No paid ticket sales yet.</td></tr>'}</tbody></table></div></section>` : ''}
      <div class="kpi-row kpi-row-v5">
        ${kpi('QR check-ins', d.qr_checkins || 0, 'tickets scanned at the door')}
        ${kpi('Friend referrals', d.referral_total || 0, `${money(d.referral_revenue_pence || 0)} from referred friends`)}
        ${kpi('On waitlists', d.waitlist_total || 0, 'people waiting for a place')}
      </div>
      ${(d.referrals || []).length ? `<section class="viz-card viz-wide"><header><h4>Top referrers — “bring a friend”</h4><p>Ticket holders whose invite links brought new bookings.</p></header><div class="table-wrap"><table class="data-table"><thead><tr><th>Referrer</th><th>Event</th><th class="num">Friends booked</th><th class="num">Revenue</th></tr></thead><tbody>${d.referrals.map(r => `<tr><td>${esc(r.referrer)}</td><td>${esc(r.event_name)}</td><td class="num">${r.friends}</td><td class="num">${money(r.revenue_pence)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      ${recent.length ? '' : '<div class="empty-inline analytics-empty"><strong>No past events in this period yet</strong><p>Charts fill in once your events have taken place. After an event, open <b>My events → Attendance</b> to record who came.</p></div>'}
      <section class="viz-card viz-wide"><header><h4>Registered vs attended — past events</h4><p>Each pair of bars is one event. The gap shows people who registered but didn't come.</p></header><div id="chartPerEvent"></div></section>
      <div class="viz-grid">
        <section class="viz-card"><header><h4>Ticket revenue by month</h4><p>Money from tickets for events held each month.</p></header><div id="chartRevenue"></div></section>
        <section class="viz-card"><header><h4>Attendance by month</h4><p>Registrations and actual attendance, by event month.</p></header><div id="chartMonthly"></div></section>
        <section class="viz-card"><header><h4>Member growth</h4><p>Total memberships across your communities.</p></header><div id="chartMembers"></div></section>
        <section class="viz-card"><header><h4>Revenue by community</h4><p>All ticket revenue, with each community's attendance rate.</p></header><div id="chartCommunity"></div></section>
      </div>
      <div class="viz-grid">
        <section class="viz-card"><header><h4>Ticket sales by type</h4><p>Revenue from early-bird and standard tickets, with tickets sold.</p></header><div id="chartTicketTypes"></div></section>
        <section class="viz-card"><header><h4>Promo codes used</h4><p>Which codes brought in sales, and the discount given.</p></header><div id="chartPromos"></div></section>
      </div>
      <section class="viz-card viz-wide"><header><h4>Upcoming events — places booked</h4><p>How full each upcoming event is.</p></header><div id="chartUpcoming"></div></section>
      <section class="viz-card viz-wide"><header class="table-head"><div><h4>All past events</h4><p>The data behind the charts.</p></div><button class="outline-btn" type="button" id="exportCsv">⬇ Download CSV</button></header>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>Event</th><th>Date</th><th>Community</th><th class="num">Registered</th><th class="num">Attended</th><th class="num">Rate</th><th class="num">Revenue</th><th class="num">Rating</th><th></th></tr></thead>
        <tbody>${d.per_event.slice().reverse().map(e => `<tr><td>${esc(e.name)}</td><td>${esc(formatDate(e.event_date, { short: true }))}</td><td>${esc(e.community_name)}</td><td class="num">${e.registered}</td><td class="num">${e.attended}</td><td class="num">${e.attendance_rate == null ? '–' : e.attendance_rate + '%'}</td><td class="num">${money(e.revenue_pence)}</td><td class="num">${e.avg_rating ? '★ ' + e.avg_rating : '–'}</td><td><button class="text-btn" type="button" data-repeat="${e.id}">↻ Run again</button></td></tr>`).join('') || '<tr><td colspan="9" class="muted">No past events yet.</td></tr>'}</tbody></table></div></section>`;

    const last = recent.slice($('chartPerEvent').clientWidth < 560 ? -6 : -10);
    if (last.length) {
      CCCharts.bars($('chartPerEvent'), {
        categories: last.map(e => e.name),
        series: [{ name: 'Registered', color: '--series-1', values: last.map(e => e.registered) }, { name: 'Attended', color: '--series-2', values: last.map(e => e.attended) }],
        format: v => String(Math.round(v)), height: 290,
        ariaLabel: `Registered versus attended for ${last.length} past events`,
        tooltipTitle: i => `${last[i].name} · ${formatDate(last[i].event_date, { short: true })}`,
        tooltipExtra: i => `<div class="tip-sub">${last[i].attendance_rate ?? '–'}% attended · ${money(last[i].revenue_pence)}${last[i].avg_rating ? ' · ★ ' + last[i].avg_rating : ''}</div>`
      });
    } else $('chartPerEvent').innerHTML = '<p class="muted viz-empty">No past events in this period.</p>';
    const months = d.monthly.map(m => monthName(m.month));
    CCCharts.bars($('chartRevenue'), {
      categories: months, series: [{ name: 'Revenue', color: '--series-1', values: d.monthly.map(m => m.revenue_pence) }],
      format: moneyTick, ariaLabel: 'Ticket revenue by month',
      tooltipTitle: i => new Date(`${d.monthly[i].month}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }),
      tooltipExtra: i => `<div class="tip-sub">${plural(d.monthly[i].events, 'event')}</div>`
    });
    CCCharts.line($('chartMonthly'), {
      categories: months,
      series: [{ name: 'Registered', color: '--series-1', values: d.monthly.map(m => m.registrations) }, { name: 'Attended', color: '--series-2', values: d.monthly.map(m => m.attended) }],
      format: v => String(Math.round(v)), ariaLabel: 'Registrations and attendance by month',
      tooltipTitle: i => new Date(`${d.monthly[i].month}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
    });
    CCCharts.line($('chartMembers'), {
      categories: months, area: true,
      series: [{ name: 'Members', color: '--series-1', values: d.member_growth.map(m => m.total_members) }],
      format: v => String(Math.round(v)), ariaLabel: 'Total memberships by month',
      tooltipTitle: i => `${new Date(`${d.member_growth[i].month}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })} · +${d.member_growth[i].new_members} new`
    });
    const comm = d.by_community.slice().sort((a, b) => b.revenue_pence - a.revenue_pence);
    if (comm.length) CCCharts.hbars($('chartCommunity'), {
      labels: comm.map(c => c.name), values: comm.map(c => c.revenue_pence), format: p => money(p),
      sub: i => comm[i].attendance_rate == null ? 'no past events' : `${comm[i].attendance_rate}% attend`,
      tooltip: i => `${money(comm[i].revenue_pence)} · ${plural(comm[i].members, 'member')} · ${comm[i].registrations} registrations`,
      ariaLabel: 'Revenue by community'
    }); else $('chartCommunity').innerHTML = '<p class="muted viz-empty">No communities yet.</p>';
    if (d.upcoming.length) CCCharts.hbars($('chartUpcoming'), {
      labels: d.upcoming.map(e => `${e.name} · ${formatDate(e.event_date, { short: true })}`),
      values: d.upcoming.map(e => e.capacity ? e.fill_rate : 0), max: 100,
      format: (v, i) => '', sub: i => d.upcoming[i].capacity ? `${d.upcoming[i].registered}/${d.upcoming[i].capacity} · ${d.upcoming[i].fill_rate}%` : `${d.upcoming[i].registered} booked · no limit`,
      tooltip: i => `${d.upcoming[i].registered} booked${d.upcoming[i].capacity ? ` of ${d.upcoming[i].capacity}` : ''} · ${money(d.upcoming[i].revenue_pence)} booked revenue`,
      ariaLabel: 'Places booked for upcoming events'
    }); else $('chartUpcoming').innerHTML = '<p class="muted viz-empty">No upcoming events. Use “Run again” on a past event to schedule one in one click.</p>';

    const types = (d.sales_by_type || []).filter(t => t.ticket_type !== 'free' || t.tickets);
    if (types.length) CCCharts.hbars($('chartTicketTypes'), {
      labels: types.map(t => CC.ticketLabel(t.ticket_type)), values: types.map(t => t.revenue_pence),
      max: Math.max(1, ...types.map(t => t.revenue_pence)), format: p => money(p),
      sub: i => `${types[i].tickets} tickets${types[i].discount_pence ? ` · ${money(types[i].discount_pence)} promo discount` : ''}`,
      tooltip: i => `${types[i].tickets} tickets · ${money(types[i].revenue_pence)} revenue`, ariaLabel: 'Revenue by ticket type'
    }); else $('chartTicketTypes').innerHTML = '<p class="muted viz-empty">No ticket sales yet.</p>';
    const promos = (d.promo_usage || []).slice(0, 6);
    if (promos.length) CCCharts.hbars($('chartPromos'), {
      labels: promos.map(p => `${p.code} · ${p.event_name}`), values: promos.map(p => p.uses), color: '--series-2',
      format: v => `${v} used`, sub: i => `${money(promos[i].revenue_pence)} sales · −${money(promos[i].discount_pence)}`,
      tooltip: i => `${promos[i].uses} tickets with ${promos[i].code} · ${money(promos[i].revenue_pence)} revenue · ${money(promos[i].discount_pence)} discount`, ariaLabel: 'Promo code usage'
    }); else $('chartPromos').innerHTML = '<p class="muted viz-empty">No promo codes used yet. Create one from My events → Promo codes.</p>';

    $('exportCsv').onclick = () => {
      const rows = [['Event', 'Date', 'Community', 'Registered', 'Attended', 'Attendance %', 'Revenue (GBP)', 'Average rating']]
        .concat(d.per_event.map(e => [e.name, e.event_date, e.community_name, e.registered, e.attended, e.attendance_rate ?? '', (e.revenue_pence / 100).toFixed(2), e.avg_rating ?? '']));
      const csv = rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = 'community-connect-events.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
  }

  function CC_today() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  // ------------------------------------------------------------------ wiring
  $('authForm').addEventListener('submit', submitAuth);
  $('authClose').onclick = closeAuth;
  $('authModal').addEventListener('click', e => { if (e.target === $('authModal')) closeAuth(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('authModal').classList.contains('hidden')) closeAuth(); });

  document.querySelectorAll('a.brand[href="#home"]').forEach(a => { a.onclick = e => { e.preventDefault(); goHome(); }; });
  $('getStartedBtn').onclick = () => openAuth('register');
  const explore = () => openView('participant');
  ['exploreBtn', 'participantCardBtn', 'closingExploreBtn', 'seeAllCommunities'].forEach(id => { $(id).onclick = explore; });
  $('seeAllEvents').onclick = () => openView('participant', { scrollTo: 'eventsSection' });
  $('organizerCardBtn').onclick = () => openView('organizer');
  $('organizerHeroBtn').onclick = () => openView('organizer');
  document.querySelectorAll('[data-preview]').forEach(b => { b.onclick = () => openView(b.dataset.preview); });
  document.querySelectorAll('[data-interest]').forEach(b => {
    b.onclick = () => { state.category = b.dataset.interest; saveSearch(); openView('participant'); };
  });

  window.addEventListener('cc:session-expired', () => { renderHeader(); toast('Your session has ended. Please log in again.'); });
  // Clicking the menu item for the section already open (e.g. "Home" while on home) still takes you to its top.
  document.querySelector('header .top-nav').addEventListener('click', e => {
    const a = e.target.closest('a[href^="index.html#"]');
    if (a && a.getAttribute('href') === `index.html${location.hash}`) { lastRoutedHash = null; setTimeout(route, 0); }
  });

  // ------------------------------------------------------------------ routing & start
  // Hash routes let other pages link straight to a section: #discover, #events, #dashboard, #organizer, #login
  async function route() {
    const hash = location.hash.replace('#', '');
    if (hash === lastRoutedHash) return;
    lastRoutedHash = hash;
    const ORG_PANELS = { 'my-communities': 'manageCommunityPanel', 'my-events': 'organizerEventsPanel', analytics: 'analyticsPanel', 'new-event': 'createEventPanel', 'new-community': 'createCommunityPanel' };
    if (hash === 'discover' || hash === 'participantView') await openView('participant');
    else if (hash === 'events') await openView('participant', { scrollTo: 'eventsSection' });
    else if (hash === 'dashboard') { if (CC.user?.role === 'participant') { location.href = 'me.html'; return; } await openView('organizer'); }
    else if (hash === 'organizer') await openView('organizer');
    else if (ORG_PANELS[hash]) {
      await openView('organizer');
      if (isOrganizer()) { state.organizerPanelChosen = true; showPanel(ORG_PANELS[hash]); }
    }
    else if (hash === 'login') { showSections('home'); loadHomeEvents(); openAuth('login'); }
    else if (hash === 'register') { showSections('home'); loadHomeEvents(); openAuth('register'); }
    else goHome();
    lastRoutedHash = location.hash.replace('#', '');
  }
  window.addEventListener('hashchange', route);

  (async () => {
    renderHeader();
    try { await CC.loadUser(); } catch { /* server unreachable — continue as visitor */ }
    renderHeader();
    await route();
  })();
})();
