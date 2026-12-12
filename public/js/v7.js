/* Community Connect v7 — shared on every page:
 *  - "Add to calendar" menu (Google Calendar, Outlook, Apple / other via .ics)
 *  - "Report this event" form (goes to the admin's moderation queue)
 *  - installable app: service worker, install banner / help, and tickets saved on this device for offline use
 */
(function () {
  'use strict';
  const { api, esc, toast } = CC;

  // ---------- add to calendar ----------
  const pad = n => String(n).padStart(2, '0');
  /** Start and end (2 hours later) as UK wall-clock time, e.g. 20261201T183000. */
  function eventTimes(e) {
    const [y, mo, d] = e.event_date.split('-').map(Number);
    const [h, mi] = e.event_time.split(':').map(Number);
    const [eh, emi] = e.end_time ? e.end_time.split(':').map(Number) : [h + 2, mi]; // the organizer's end time (older events: 2 hours)
    const end = new Date(Date.UTC(y, mo - 1, d, eh, emi));
    const f = (Y, M, D, H, Mi) => `${Y}${pad(M)}${pad(D)}T${pad(H)}${pad(Mi)}00`;
    return { start: f(y, mo, d, h, mi), end: f(end.getUTCFullYear(), end.getUTCMonth() + 1, end.getUTCDate(), end.getUTCHours(), end.getUTCMinutes()) };
  }
  function calendarLinks(e) {
    const { start, end } = eventTimes(e);
    const place = e.community_town && !String(e.venue).toLowerCase().includes(String(e.community_town).toLowerCase()) ? `${e.venue}, ${e.community_town}` : e.venue;
    const page = `${location.origin}/event.html?id=${e.id}`;
    const details = `${e.community_name || ''}${e.description ? ' — ' + String(e.description).slice(0, 400) : ''}\n\nEvent page and ticket: ${page}`;
    const iso = t => `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(9, 11)}:${t.slice(11, 13)}:00`;
    const qs = o => new URLSearchParams(o).toString();
    return {
      google: `https://calendar.google.com/calendar/render?${qs({ action: 'TEMPLATE', text: e.name, dates: `${start}/${end}`, ctz: 'Europe/London', location: place, details })}`,
      outlook: `https://outlook.live.com/calendar/0/deeplink/compose?${qs({ path: '/calendar/action/compose', rru: 'addevent', subject: e.name, startdt: iso(start), enddt: iso(end), location: place, body: details })}`,
      ics: `/api/events/${e.id}/calendar.ics`
    };
  }
  function calendarMenu(e, { label = '📅 Add to calendar', cls = '' } = {}) {
    const l = calendarLinks(e);
    return `<details class="cal-menu ${cls}"><summary class="outline-btn">${label}</summary>
      <div class="cal-list" role="menu" aria-label="Add to calendar">
        <a role="menuitem" href="${esc(l.google)}" target="_blank" rel="noopener"><span class="cal-ico cal-g" aria-hidden="true">G</span>Google Calendar</a>
        <a role="menuitem" href="${esc(l.outlook)}" target="_blank" rel="noopener"><span class="cal-ico cal-o" aria-hidden="true">O</span>Outlook</a>
        <a role="menuitem" href="${esc(l.ics)}" download><span class="cal-ico cal-a" aria-hidden="true"></span>Apple Calendar / other (.ics)</a>
      </div></details>`;
  }
  // Close an open calendar menu when clicking elsewhere or choosing an option.
  document.addEventListener('click', ev => {
    document.querySelectorAll('details.cal-menu[open]').forEach(d => { if (!d.contains(ev.target) || ev.target.closest('.cal-list a')) d.open = false; });
  });

  // ---------- modal helper ----------
  let lastFocus = null;
  function modal(html, label) {
    closeModal();
    lastFocus = document.activeElement;
    const wrap = document.createElement('div');
    wrap.className = 'ticket-modal cc-modal'; wrap.id = 'ccModal';
    wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true'); wrap.setAttribute('aria-label', label);
    wrap.innerHTML = `<div class="ticket-modal-card cc-modal-card"><button class="auth-close" type="button" data-modal-close aria-label="Close">×</button>${html}</div>`;
    document.body.appendChild(wrap);
    document.body.classList.add('modal-open');
    wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('[data-modal-close]')) closeModal(); });
    return wrap;
  }
  function closeModal() {
    const m = document.getElementById('ccModal');
    if (!m) return;
    m.remove(); document.body.classList.remove('modal-open');
    lastFocus?.focus?.();
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

  // ---------- report an event ----------
  const REASONS = [
    ['spam', 'Spam or fake event'], ['misleading', 'Wrong or misleading details'], ['inappropriate', 'Offensive or inappropriate'],
    ['scam', 'Looks like a scam'], ['safety', 'Safety concern'], ['other', 'Something else']
  ];
  function openReport(e) {
    if (!CC.user) { toast('Log in to report an event.', 'error'); return; }
    const m = modal(`<p class="eyebrow">REPORT THIS EVENT</p><h2 class="cc-modal-title">What's wrong with “${esc(e.name)}”?</h2>
      <p class="muted">Your report goes to the Community Connect team, not the organizer. We'll let you know what happens.</p>
      <form id="reportForm" class="report-form" novalidate>
        <fieldset><legend class="sr-only">Reason</legend>${REASONS.map(([v, l]) => `<label class="report-reason"><input type="radio" name="reason" value="${v}"> ${l}</label>`).join('')}</fieldset>
        <label class="report-details"><span>Tell us more <span class="optional" id="detailsHint">(optional)</span></span><textarea name="details" rows="3" maxlength="500" placeholder="For example: the venue address is wrong"></textarea></label>
        <p class="form-message" id="reportMsg" role="alert"></p>
        <div class="detail-actions"><button class="primary-btn" type="submit" id="reportSend">Send report</button><button class="outline-btn" type="button" data-modal-close>Cancel</button></div>
      </form>`, 'Report this event');
    const form = m.querySelector('#reportForm');
    form.addEventListener('change', () => { m.querySelector('#detailsHint').textContent = form.reason.value === 'other' ? '(required)' : '(optional)'; });
    m.querySelector('input[name=reason]').focus();
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      const msg = m.querySelector('#reportMsg');
      if (!form.reason.value) { CC.setMessage(msg, 'Choose a reason.', 'error'); return; }
      const btn = m.querySelector('#reportSend');
      btn.disabled = true;
      try {
        const d = await api(`/events/${e.id}/report`, { method: 'POST', body: { reason: form.reason.value, details: form.details.value } });
        m.querySelector('.cc-modal-card').innerHTML = `<p class="offline-icon" aria-hidden="true">✓</p><h2 class="cc-modal-title">Report sent</h2><p class="muted">${esc(d.message)}</p><div class="detail-actions"><button class="primary-btn" type="button" data-modal-close>Close</button></div>`;
        m.querySelector('[data-modal-close]').focus();
      } catch (err) {
        CC.setMessage(msg, err.message, 'error');
        btn.disabled = err.code === 'ALREADY_REPORTED';
      }
    });
  }

  // ---------- tickets saved on this device (offline) ----------
  const TKEY = 'cc_offline_tickets';
  function saveTickets(events, user) {
    if (!user) return;
    const keep = (events || []).filter(e => !e.is_past && !e.is_cancelled && e.my_ticket && e.my_ticket.ticket_code)
      .map(e => ({ id: e.id, name: e.name, community_name: e.community_name, community_town: e.community_town, event_date: e.event_date, event_time: e.event_time, end_time: e.end_time,
        venue: e.venue, description: '', ticket: { code: e.my_ticket.ticket_code, type: e.my_ticket.ticket_type, amount: e.my_ticket.amount_pence, checked_in: e.my_ticket.checked_in },
        under_review: !!e.under_review }));
    try { localStorage.setItem(TKEY, JSON.stringify({ user: { id: user.id, name: user.name }, saved_at: new Date().toISOString(), events: keep })); } catch { /* storage full or off */ }
  }
  function savedTickets() { try { return JSON.parse(localStorage.getItem(TKEY) || 'null'); } catch { return null; } }
  function clearSavedTickets() { try { localStorage.removeItem(TKEY); localStorage.removeItem('cc_offline_orders'); } catch { /* storage off */ } }
  // Logging out (or a session ending) removes tickets saved on this device.
  window.addEventListener('cc:session', () => { if (!CC.token) clearSavedTickets(); });
  window.addEventListener('cc:session-expired', clearSavedTickets);

  // ---------- installable app ----------
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => { /* not supported here */ }));
  }
  let deferredPrompt = null;
  const DISMISS_KEY = 'cc_install_dismissed';
  const recentlyDismissed = () => { try { return Date.now() - Number(localStorage.getItem(DISMISS_KEY) || 0) < 14 * 86400e3; } catch { return false; } };
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredPrompt = e;
    if (!standalone() && !recentlyDismissed() && !navigator.webdriver) showInstallBanner();
  });
  window.addEventListener('appinstalled', () => { deferredPrompt = null; document.getElementById('installBanner')?.remove(); toast('Community Connect is installed. Your tickets now work offline.', 'success'); });

  function showInstallBanner() {
    if (document.getElementById('installBanner')) return;
    const b = document.createElement('div');
    b.id = 'installBanner'; b.className = 'install-banner'; b.setAttribute('role', 'region'); b.setAttribute('aria-label', 'Install the app');
    b.innerHTML = `<img src="/icons/icon-192.png" alt="" width="40" height="40"><div><strong>Install Community Connect</strong><small>Open it from your home screen. Your tickets work with no signal.</small></div>
      <button class="primary-btn" type="button" data-install>Install</button><button class="text-btn" type="button" data-install-dismiss>Not now</button>`;
    document.body.appendChild(b);
    b.querySelector('[data-install]').onclick = install;
    b.querySelector('[data-install-dismiss]').onclick = () => { try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* ignore */ } b.remove(); };
  }
  async function install() {
    if (!deferredPrompt) return installHelp();
    deferredPrompt.prompt();
    try { await deferredPrompt.userChoice; } catch { /* ignore */ }
    deferredPrompt = null;
    document.getElementById('installBanner')?.remove();
  }
  function installHelp() {
    if (deferredPrompt) return install();
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    modal(`<p class="eyebrow">INSTALL THE APP</p><h2 class="cc-modal-title">${standalone() ? 'You are using the app ✓' : 'Add Community Connect to your home screen'}</h2>
      ${standalone() ? '<p class="muted">Community Connect is already installed on this device.</p>' : `<ol class="install-steps">
        ${ios ? '<li>Tap the <strong>Share</strong> button <span aria-hidden="true">⎋</span> at the bottom of Safari.</li><li>Scroll down and tap <strong>Add to Home Screen</strong>.</li><li>Tap <strong>Add</strong>.</li>'
          : '<li>Open the browser menu <strong>⋮</strong> (top right in Chrome).</li><li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li><li>Confirm with <strong>Install</strong>.</li>'}
      </ol><p class="muted">Then open <a href="/tickets.html">My tickets</a> once with a connection — after that your QR tickets open even with no signal.</p>`}
      <div class="detail-actions"><button class="primary-btn" type="button" data-modal-close>Got it</button></div>`, 'Install the app');
  }
  document.addEventListener('click', e => {
    const h = e.target.closest('[data-install-help]');
    if (h) { e.preventDefault(); installHelp(); }
  });
  // "Install the app" and "My tickets" links in every page footer.
  function footerLinks() {
    const f = document.querySelector('body > footer');
    if (!f || f.querySelector('.app-links')) return;
    const p = document.createElement('p');
    p.className = 'app-links';
    p.innerHTML = '<a href="/tickets.html">🎟 My tickets</a><button type="button" class="text-btn" data-install-help>📲 Install the app</button>';
    f.appendChild(p);
  }
  // A small bar while offline: saved pages still open, and tickets always work.
  function offlineBar() {
    let bar = document.getElementById('offlineBar');
    if (navigator.onLine) { bar?.remove(); return; }
    if (bar) return;
    bar = document.createElement('div');
    bar.id = 'offlineBar'; bar.className = 'offline-bar'; bar.setAttribute('role', 'status');
    bar.innerHTML = location.pathname.endsWith('tickets.html') ? 'You are offline. Your saved tickets still work.' : 'You are offline. <a href="/tickets.html">🎟 My tickets</a> still work.';
    document.body.prepend(bar);
  }
  window.addEventListener('online', offlineBar);
  window.addEventListener('offline', offlineBar);
  const ready = () => { footerLinks(); offlineBar(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();

  Object.assign(CC, { calendarLinks, calendarMenu, openReport, modal, closeModal, saveTickets, savedTickets, clearSavedTickets, installHelp, isStandalone: standalone });
})();
