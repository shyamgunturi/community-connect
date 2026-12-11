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
    // Participants' own things (communities, tickets, orders, credits) live in the "Your space" bar under the header.
    participant: [
      ['index.html#home', 'Home', 'home'], ['index.html#discover', 'Explore', 'discover'], ['index.html#events', 'Events', 'events']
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
    renderMyBar();
  }

  // ---------- "Your space": one clear bar with the participant's communities, tickets, orders and credits ----------
  const SKEY = 'cc_summary';
  const cached = () => { try { return JSON.parse(sessionStorage.getItem(SKEY) || 'null'); } catch { return null; } };
  const money = p => `£${((p || 0) / 100).toFixed(2).replace(/\.00$/, '')}`;
  function paintMyBar(sum) {
    const header = document.querySelector('header.site-header');
    let bar = document.getElementById('myBar');
    let chip = document.getElementById('creditChip');
    if (role() !== 'participant' || !header) { bar?.remove(); chip?.remove(); document.body.classList.remove('has-mybar'); return; }
    if (!bar) { bar = document.createElement('nav'); bar.id = 'myBar'; bar.className = 'my-bar'; bar.setAttribute('aria-label', 'Your space'); header.after(bar); }
    const page = location.pathname.split('/').pop();
    const here = page === 'tickets.html' ? (location.hash === '#ordersList' ? 'orders' : 'tickets') : page === 'me.html' ? (location.hash === '#credits' ? 'credits' : location.hash === '#communities' ? 'communities' : 'me') : page === 'my-community.html' ? 'communities' : '';
    const n = k => (sum && sum[k] != null ? `<b class="mb-count">${sum[k]}</b>` : '');
    const credit = sum ? `${money(sum.credits_pence)}${sum.pending_credits_pence ? ` <small>+${money(sum.pending_credits_pence)} coming</small>` : ''}` : '…';
    bar.innerHTML = `<div class="my-bar-inner"><span class="mb-label">Your space</span>
      <a href="me.html" class="mb-item${here === 'me' ? ' is-on' : ''}">👤 My page</a>
      <a href="me.html#communities" class="mb-item${here === 'communities' ? ' is-on' : ''}">🏘️ My communities ${n('communities')}</a>
      <a href="tickets.html" class="mb-item${here === 'tickets' ? ' is-on' : ''}">🎟️ My tickets ${n('tickets')}</a>
      <a href="tickets.html#ordersList" class="mb-item${here === 'orders' ? ' is-on' : ''}">🛍️ My orders ${n('orders')}</a>
      <a href="me.html#credits" class="mb-item mb-credits${here === 'credits' ? ' is-on' : ''}">💳 Credits <b>${credit}</b></a></div>`;
    document.body.classList.add('has-mybar');
    // A credits badge right next to the bell, so a new balance is impossible to miss.
    const account = header.querySelector('.header-account');
    if (!chip) { chip = document.createElement('a'); chip.id = 'creditChip'; chip.className = 'credit-chip'; chip.href = 'me.html#credits'; }
    if (account && chip.parentNode !== header) header.insertBefore(chip, document.getElementById('ccBell') || account);
    chip.innerHTML = `<span aria-hidden="true">💳</span> ${sum ? money(sum.credits_pence) : '…'}`;
    chip.setAttribute('aria-label', sum ? `Community Credits: ${money(sum.credits_pence)}${sum.pending_credits_pence ? `, ${money(sum.pending_credits_pence)} more coming` : ''}` : 'Community Credits');
    chip.classList.toggle('has-credits', !!(sum && sum.credits_pence > 0));
  }
  let loading = null;
  function renderMyBar() {
    if (role() !== 'participant') return paintMyBar(null);
    paintMyBar(cached());
    if (loading) return;
    loading = CC.api('/me/summary').then(sum => { try { sessionStorage.setItem(SKEY, JSON.stringify(sum)); } catch { /* storage off */ } paintMyBar(sum); })
      .catch(() => {}).finally(() => { loading = null; });
  }
  /** Call after anything that changes counts or credits (joining, booking, ordering). */
  CC.refreshSummary = () => { try { sessionStorage.removeItem(SKEY); } catch { /* ignore */ } renderMyBar(); };
  window.addEventListener('cc:user', () => { try { sessionStorage.removeItem(SKEY); } catch { /* ignore */ } });

  window.addEventListener('cc:user', render);
  window.addEventListener('cc:session-expired', render);
  window.addEventListener('hashchange', render);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render); else render();

  CC.renderMenu = render;
})();

/* Celebration: a short burst of confetti (skipped for people who ask for reduced motion). */
(function () {
  'use strict';
  CC.celebrate = function (ms = 3200) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const cv = document.createElement('canvas');
    cv.className = 'confetti-canvas'; cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
    const ctx = cv.getContext('2d');
    const fit = () => { cv.width = innerWidth * devicePixelRatio; cv.height = innerHeight * devicePixelRatio; ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0); };
    fit();
    const colors = ['#176b62', '#f1a45d', '#f6d365', '#2fae6b', '#e85d75', '#5b8def'];
    const pieces = Array.from({ length: 170 }, (_, i) => ({
      x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.3, y: innerHeight * 0.35,
      vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 13 - 4, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
      w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, c: colors[i % colors.length]
    }));
    const start = performance.now();
    (function frame(t) {
      const age = t - start;
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      ctx.globalAlpha = Math.max(0, 1 - Math.max(0, age - ms + 800) / 800);
      for (const p of pieces) {
        p.vy += 0.32; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
      }
      if (age < ms) requestAnimationFrame(frame); else cv.remove();
    })(start);
  };
})();
