/* Community Connect v8 — one menu per kind of user, on every page.
 *  Visitor:     Home · Explore · Events · For organizers
 *  Participant: Home · Explore · Events · My communities · My tickets   (nothing for organizers)
 *  Organizer:   Dashboard · My communities · My events · Scan tickets · Analytics   (nothing for participants)
 *  Admin:       Admin dashboard · Moderation
 */
(function () {
  'use strict';
  const MENUS = {
    visitor: [
      ['index.html#home', 'Home', 'home'], ['index.html#discover', 'Explore', 'discover'], ['index.html#events', 'Events', 'events'],
      ['index.html#organizer', 'For organizers', 'organizer']
    ],
    participant: [
      ['index.html#home', 'Home', 'home'], ['index.html#discover', 'Explore', 'discover'], ['index.html#events', 'Events', 'events'],
      ['me.html#communities', 'My communities', 'me'], ['tickets.html', 'My tickets', 'tickets']
    ],
    organizer: [
      ['index.html#organizer', 'Dashboard', 'organizer'], ['index.html#my-communities', 'My communities', 'my-communities'],
      ['index.html#my-events', 'My events', 'my-events'], ['checkin.html', 'Scan tickets', 'checkin'], ['index.html#analytics', 'Analytics', 'analytics']
    ],
    admin: [['admin.html', 'Admin dashboard', 'admin'], ['admin.html#moderation', 'Moderation', 'moderation']]
  };

  const role = () => CC.user?.role || 'visitor';

  /** Which menu item matches the page we are on. */
  function currentKey() {
    const page = location.pathname.split('/').pop() || 'index.html';
    const hash = location.hash.replace('#', '');
    if (page === 'me.html' || page === 'my-community.html') return 'me';
    if (page === 'tickets.html' || page === 'going.html' || page === 'payment.html') return 'tickets';
    if (page === 'checkin.html') return 'checkin';
    if (page === 'admin.html') return hash === 'moderation' ? 'moderation' : 'admin';
    if (page === 'community.html') return role() === 'organizer' ? 'my-communities' : 'discover';
    if (page === 'event.html' || page === 'checkout.html') return role() === 'organizer' ? 'my-events' : 'events';
    if (page === 'index.html' || page === '') {
      if (['discover', 'participantView'].includes(hash)) return 'discover';
      if (hash === 'events') return 'events';
      if (['organizer', 'my-communities', 'my-events', 'analytics', 'new-event', 'new-community'].includes(hash)) return role() === 'organizer' ? (['new-event', 'new-community'].includes(hash) ? 'organizer' : hash) : 'organizer';
      return role() === 'organizer' ? 'organizer' : 'home';
    }
    return '';
  }

  function render() {
    const nav = document.querySelector('header .top-nav');
    if (!nav) return;
    const items = MENUS[role()] || MENUS.visitor;
    const here = currentKey();
    nav.innerHTML = items.map(([href, label, key]) => `<a href="${href}" data-nav="${key}"${key === here ? ' class="active" aria-current="page"' : ''}>${label}</a>`).join('');
    document.body.dataset.role = role();
  }

  window.addEventListener('cc:user', render);
  window.addEventListener('cc:session-expired', render);
  window.addEventListener('hashchange', render);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render); else render();

  CC.renderMenu = render;
})();
