/* Platform admin dashboard: admin.html — people, activity, money (commission) and organizer payouts. */
(function () {
  'use strict';
  const { api, esc, money, plural, formatDate, toast, setMessage } = CC;
  const $ = id => document.getElementById(id);
  let data = null, filter = 'all';

  const monthName = k => new Date(`${k}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short' });
  const monthLong = k => new Date(`${k}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const moneyTick = p => p >= 100000 ? `£${+(p / 100000).toFixed(1)}k` : `£${Math.round(p / 100)}`;
  const when = sql => sql ? new Date(`${String(sql).replace(' ', 'T')}Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const kpi = (label, value, sub, cls = '') => `<div class="kpi ${cls}"><small>${label}</small><b>${value}</b><span>${sub}</span></div>`;
  const STATUS = { pending: ['Pending', 'st-pending', 'Event not held yet — money is held'], ready: ['Ready to pay', 'st-ready', 'Event finished — pay the organizer'], paid: ['Paid', 'st-paid', 'Sent to the organizer'] };

  function render() {
    const d = data, s = d.summary, fee = d.fee_percent;
    $('adminSub').textContent = `Platform fee ${fee}% of every paid ticket · ${d.payment_mode === 'stripe' ? 'Stripe payments' : 'demo payments (no real money)'} · updated ${new Date(d.generated_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    const ex = 1000, exFee = Math.round(ex * fee / 100);
    $('modBadge').textContent = s.open_reports ? String(s.open_reports) : '';
    $('adminContent').innerHTML = `
      ${s.open_reports ? `<div class="mod-alert" role="status"><span>🛡️ <strong>${plural(s.open_reports, 'report')} waiting for a decision</strong>${s.hidden_events ? ` · ${plural(s.hidden_events, 'event')} hidden` : ''}${s.suspended_users ? ` · ${plural(s.suspended_users, 'account')} suspended` : ''}</span><button class="primary-btn" type="button" data-admin-tab="moderation">Review reports</button></div>` : ''}
      <div class="money-flow" aria-label="How the money flows">
        <div><b>1</b><span><strong>Customer pays ${money(ex)}</strong><small>to Community Connect at checkout</small></span></div>
        <i aria-hidden="true">→</i>
        <div><b>2</b><span><strong>We hold it until the event</strong><small>cancelled? everyone is refunded</small></span></div>
        <i aria-hidden="true">→</i>
        <div><b>3</b><span><strong>We keep ${fee}% = ${money(exFee)}</strong><small>platform fee (our revenue)</small></span></div>
        <i aria-hidden="true">→</i>
        <div><b>4</b><span><strong>Organizer gets ${money(ex - exFee)}</strong><small>paid out after the event</small></span></div>
      </div>

      <h2 class="admin-h">Money</h2>
      <div class="kpi-row">
        ${kpi('Platform revenue', money(s.platform_revenue_pence), `our ${fee}% fee on ${plural(s.paid_tickets, 'paid ticket')}`, 'kpi-hero')}
        ${kpi('Ticket sales (gross)', money(s.gross_pence), 'everything customers paid')}
        ${kpi('Ready to pay organizers', money(s.payouts_ready_pence), `${plural(d.payout_totals.ready.count, 'finished event')}`)}
        ${kpi('Held for upcoming events', money(s.payouts_pending_pence), 'paid out after each event')}
        ${kpi('Paid out to organizers', money(s.payouts_paid_pence), `${plural(d.payout_totals.paid.count, 'payout')}`)}
        ${kpi('Refunded', money(s.refunded_pence), `${plural(s.refunded_tickets, 'ticket')} from cancelled events`)}
      </div>
      <h2 class="admin-h">People &amp; activity</h2>
      <div class="kpi-row">
        ${kpi('Participants', s.participants, `+${d.monthly[d.monthly.length - 1].new_participants} this month`)}
        ${kpi('Organizers', s.organizers, `+${d.monthly[d.monthly.length - 1].new_organizers} this month`)}
        ${kpi('Communities', s.communities, 'published')}
        ${kpi('Events', s.events, `${s.events_upcoming} upcoming${s.events_cancelled ? ` · ${s.events_cancelled} cancelled` : ''}`)}
        ${kpi('Tickets', s.paid_tickets + s.free_tickets, `${s.paid_tickets} paid · ${s.free_tickets} free`)}
        ${kpi('Attendance rate', s.attendance_rate == null ? '–' : s.attendance_rate + '%', 'of people who booked, came')}
      </div>

      <div class="viz-grid">
        <section class="viz-card"><header><h4>Ticket money by month — our fee vs organizers' share</h4><p>Each month's paid ticket sales, split into the platform fee and what organizers receive.</p></header><div id="chartSplit"></div></section>
        <section class="viz-card"><header><h4>Platform growth</h4><p>Total participant and organizer accounts.</p></header><div id="chartUsers"></div></section>
      </div>
      <div class="viz-grid">
        <section class="viz-card"><header><h4>Top organizers by ticket sales</h4><p>Gross sales, with the fee we earned from each.</p></header><div id="chartOrganizers"></div></section>
        <section class="viz-card"><header><h4>Biggest communities</h4><p>By members.</p></header><div id="chartCommunities"></div></section>
      </div>

      <section class="viz-card viz-wide" id="payoutsCard"><header class="table-head"><div><h4>Organizer payouts</h4><p>After an event, its takings minus the platform fee are owed to the organizer. Pay them, then mark the payout as paid.</p></div>
        <div class="promo-tabs" role="tablist" aria-label="Filter payouts">${['all', 'ready', 'pending', 'paid'].map(f => `<button type="button" class="promo-tab${filter === f ? ' active' : ''}" data-filter="${f}">${f === 'all' ? 'All' : STATUS[f][0]} <span class="tab-count">${f === 'all' ? d.payouts.length : d.payout_totals[f].count}</span></button>`).join('')}</div></header>
        <div class="table-wrap"><table class="data-table payouts-table"><thead><tr><th>Event</th><th>Organizer</th><th class="num">Tickets</th><th class="num">Gross</th><th class="num">Fee (${fee}%)</th><th class="num">To organizer</th><th>Status</th><th></th></tr></thead>
        <tbody id="payoutRows"></tbody></table></div></section>

      <div class="viz-grid">
        <section class="viz-card"><header><h4>Organizers</h4><p>Sales, our fee and what has been paid out.</p></header>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>Organizer</th><th class="num">Events</th><th class="num">Tickets</th><th class="num">Gross</th><th class="num">Our fee</th><th class="num">Paid out</th></tr></thead>
          <tbody>${d.top_organizers.map(o => `<tr><td><strong>${esc(o.name)}</strong><br><small class="muted">${esc(o.email)}</small></td><td class="num">${o.events}</td><td class="num">${o.tickets}</td><td class="num">${money(o.gross_pence)}</td><td class="num">${money(o.fee_pence)}</td><td class="num">${money(o.paid_out_pence)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No organizers yet.</td></tr>'}</tbody></table></div></section>
        <section class="viz-card"><header><h4>Newest sign-ups</h4><p>The latest accounts on the platform.</p></header>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>Name</th><th>Type</th><th>Joined</th></tr></thead>
          <tbody>${d.recent_users.map(u => `<tr><td><strong>${esc(u.name)}</strong><br><small class="muted">${esc(u.email)}</small></td><td><span class="role-pill role-${esc(u.role)}">${esc(u.role)}</span></td><td>${esc(when(u.created_at))}</td></tr>`).join('')}</tbody></table></div></section>
      </div>`;
    renderPayouts();
    drawCharts();
  }

  function renderPayouts() {
    const rows = data.payouts.filter(p => filter === 'all' || p.status === filter);
    $('payoutRows').innerHTML = rows.map(p => {
      const [label, cls, hint] = STATUS[p.status];
      return `<tr class="payout-${p.status}"><td><a href="event.html?id=${p.event_id}">${esc(p.event_name)}</a><br><small class="muted">${esc(p.community_name)} · ${esc(formatDate(p.event_date, { short: true }))}</small></td>
        <td>${esc(p.organizer_name)}</td><td class="num">${p.tickets}</td><td class="num">${money(p.gross_pence)}</td><td class="num fee-cell">${money(p.fee_pence)}</td><td class="num"><strong>${money(p.net_pence)}</strong></td>
        <td><span class="status-pill ${cls}" title="${esc(hint)}">${label}</span>${p.status === 'paid' ? `<br><small class="muted">${esc(when(p.paid_at))} · ${esc(p.reference || '')}</small>` : ''}</td>
        <td>${p.status === 'ready' ? `<form class="pay-form" data-pay="${p.id}"><input name="reference" maxlength="60" placeholder="Bank ref (optional)" aria-label="Payment reference"><button class="primary-btn" type="submit">Mark as paid</button></form>` : ''}</td></tr>`;
    }).join('') || `<tr><td colspan="8" class="muted">No ${filter === 'all' ? '' : STATUS[filter][0].toLowerCase() + ' '}payouts.</td></tr>`;
  }

  function drawCharts() {
    const d = data, m = d.monthly, cats = m.map(x => monthName(x.month));
    CCCharts.bars($('chartSplit'), {
      categories: cats,
      series: [{ name: 'Platform fee (ours)', color: '--series-1', values: m.map(x => x.fee_pence) }, { name: 'Organizers’ share', color: '--series-2', values: m.map(x => x.gross_pence - x.fee_pence) }],
      format: moneyTick, ariaLabel: 'Platform fee and organizer share by month',
      tooltipTitle: i => monthLong(m[i].month), tooltipExtra: i => `<div class="tip-sub">${plural(m[i].tickets, 'paid ticket')} · ${money(m[i].gross_pence)} gross</div>`
    });
    CCCharts.line($('chartUsers'), {
      categories: cats,
      series: [{ name: 'Participants', color: '--series-1', values: m.map(x => x.total_participants) }, { name: 'Organizers', color: '--series-2', values: m.map(x => x.total_organizers) }],
      format: v => String(Math.round(v)), ariaLabel: 'Accounts over time',
      tooltipTitle: i => `${monthLong(m[i].month)} · +${m[i].new_participants} participants, +${m[i].new_organizers} organizers`
    });
    const org = d.top_organizers.filter(o => o.gross_pence > 0).slice(0, 6);
    if (org.length) CCCharts.hbars($('chartOrganizers'), {
      labels: org.map(o => o.name), values: org.map(o => o.gross_pence), format: p => money(p),
      sub: i => `${money(org[i].fee_pence)} fee`, tooltip: i => `${money(org[i].gross_pence)} sales · ${money(org[i].fee_pence)} platform fee · ${org[i].tickets} tickets`, ariaLabel: 'Top organizers by ticket sales'
    }); else $('chartOrganizers').innerHTML = '<p class="muted viz-empty">No paid ticket sales yet.</p>';
    const com = d.top_communities.slice(0, 6);
    if (com.length) CCCharts.hbars($('chartCommunities'), {
      labels: com.map(c => c.name), values: com.map(c => c.members), format: v => String(v), color: '--series-2',
      sub: i => `${com[i].town} · ${money(com[i].gross_pence)}`, tooltip: i => `${plural(com[i].members, 'member')} · ${plural(com[i].events, 'event')} · organizer ${com[i].organizer_name}`, ariaLabel: 'Biggest communities by members'
    }); else $('chartCommunities').innerHTML = '<p class="muted viz-empty">No communities yet.</p>';
  }

  async function load() {
    try {
      data = await api(`/admin/overview?months=${$('adminMonths').value}`);
      render();
    } catch (err) {
      if (err.status === 401 || err.status === 403) return showLogin(err.status === 403 ? 'This account is not the platform admin.' : '');
      $('adminContent').innerHTML = `<div class="empty-inline error-inline"><strong>The dashboard could not be loaded</strong><p>${esc(err.message)}</p></div>`;
    }
  }

  function showLogin(message) {
    $('adminApp').classList.add('hidden');
    $('adminLogin').classList.remove('hidden');
    setMessage($('adLoginMsg'), message || '', message ? 'error' : 'info');
    $('adEmail').focus();
  }
  async function start() {
    try { await CC.loadUser(); } catch { /* offline */ }
    Detail.renderAccount(start);
    if (!CC.user || CC.user.role !== 'admin') return showLogin(CC.user ? `You are logged in as ${CC.user.role === 'organizer' ? 'an organizer' : 'a participant'}. Log in with the admin account.` : '');
    $('adminLogin').classList.add('hidden');
    $('adminApp').classList.remove('hidden');
    if (location.hash === '#moderation') { showTab('moderation'); load(); } else await load();
  }

  $('adminLoginForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('adLoginBtn').disabled = true;
    setMessage($('adLoginMsg'), 'Signing in…');
    try {
      const d = await api('/auth/login', { method: 'POST', body: { email: $('adEmail').value.trim(), password: $('adPassword').value } });
      if (d.user.role !== 'admin') { setMessage($('adLoginMsg'), 'That is not the admin account.', 'error'); return; }
      CC.setSession(d.token, d.user);
      $('adminLoginForm').reset();
      await start();
    } catch (err) { setMessage($('adLoginMsg'), err.message, 'error'); }
    finally { $('adLoginBtn').disabled = false; }
  });
  $('adminMonths').onchange = load;
  $('adminContent').addEventListener('click', e => {
    const t = e.target.closest('[data-admin-tab]');
    if (t) return showTab(t.dataset.adminTab);
    const f = e.target.closest('[data-filter]');
    if (!f) return;
    filter = f.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach(b => b.classList.toggle('active', b.dataset.filter === filter));
    renderPayouts();
  });
  $('adminContent').addEventListener('submit', async e => {
    const form = e.target.closest('[data-pay]');
    if (!form) return;
    e.preventDefault();
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      const d = await api(`/admin/payouts/${form.dataset.pay}/pay`, { method: 'POST', body: { reference: form.reference.value.trim() } });
      toast(d.message, 'success');
      await load();
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
  });
  // ------------------------------------------------------------------ moderation
  let mod = null, tab = 'overview', userQuery = { q: '', role: '' }, openSuspend = null;
  const agoText = sql => {
    if (!sql) return '';
    const s = Math.max(0, (Date.now() - new Date(`${String(sql).replace(' ', 'T')}Z`).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return when(sql);
  };
  const LOG = { hide_event: ['🙈', 'Hid event'], unhide_event: ['👁️', 'Made visible again'], suspend_user: ['⛔', 'Suspended'], unsuspend_user: ['✅', 'Restored account'], dismiss_report: ['🗂️', 'Dismissed a report about'] };

  function reportCard(r) {
    return `<article class="report-card" data-report-card="${r.id}">
      <div class="report-main">
        <span class="reason-pill reason-${esc(r.reason)}">${esc(r.reason_label)}</span>
        <h5><a href="event.html?id=${r.event_id}" target="_blank" rel="noopener">${esc(r.event_name)}</a></h5>
        <small class="muted">${esc(r.community_name)} · ${esc(formatDate(r.event_date, { short: true }))} · organizer <strong>${esc(r.organizer_name)}</strong> (${esc(r.organizer_email)})${r.event_hidden_at ? ' · <b class="flag">event hidden</b>' : ''}${r.organizer_suspended_at ? ' · <b class="flag">organizer suspended</b>' : ''}</small>
        ${r.details ? `<blockquote>“${esc(r.details)}”</blockquote>` : ''}
        <small class="muted">Reported by ${esc(r.reporter_name)} · ${esc(agoText(r.created_at))}${r.open_for_event > 1 ? ` · <strong class="flag">${r.open_for_event} open reports about this event</strong>` : ''}</small>
      </div>
      <form class="report-actions" data-resolve="${r.id}" novalidate>
        <input name="note" maxlength="300" placeholder="Note or reason (the organizer sees it if you hide the event)" aria-label="Note or reason">
        <div class="report-btns">
          <button class="primary-btn danger-btn" type="button" data-action="hide_event"${r.event_hidden_at ? ' disabled' : ''}>Hide event</button>
          <button class="outline-btn" type="button" data-action="suspend_organizer"${r.organizer_suspended_at ? ' disabled' : ''}>Suspend organizer</button>
          <button class="text-btn" type="button" data-action="dismiss">Dismiss</button>
        </div>
      </form>
    </article>`;
  }

  function renderModeration() {
    const m = mod, c = m.counts;
    const open = m.reports.filter(r => r.status === 'open');
    const closed = m.reports.filter(r => r.status !== 'open').slice(0, 12);
    $('modBadge').textContent = c.open_reports ? String(c.open_reports) : '';
    $('moderationContent').innerHTML = `
      <div class="kpi-row kpi-row-3">
        ${kpi('Open reports', c.open_reports, 'waiting for a decision', c.open_reports ? 'kpi-alert' : '')}
        ${kpi('Hidden events', c.hidden_events, 'not shown to the public')}
        ${kpi('Suspended accounts', c.suspended_users, 'cannot log in')}
      </div>
      <section class="viz-card viz-wide"><header><h4>Reports</h4><p>Anyone with an account can report an event from its page. Hide the event, suspend its organizer or dismiss the report. The person who reported it is told the outcome.</p></header>
        <div class="report-list" id="reportList">${open.map(reportCard).join('') || '<div class="empty-inline"><strong>No open reports 🎉</strong><p>New reports appear here.</p></div>'}</div>
        ${closed.length ? `<details class="closed-reports"><summary>Recently dealt with (${closed.length})</summary><div class="table-wrap"><table class="data-table"><thead><tr><th>Event</th><th>Reason</th><th>Outcome</th><th>When</th></tr></thead><tbody>
          ${closed.map(r => `<tr><td>${esc(r.event_name)}<br><small class="muted">reported by ${esc(r.reporter_name)}</small></td><td>${esc(r.reason_label)}</td><td><span class="status-pill ${r.status === 'dismissed' ? 'st-pending' : 'st-ready'}">${esc(r.outcome || r.status)}</span>${r.admin_note ? `<br><small class="muted">${esc(r.admin_note)}</small>` : ''}</td><td>${esc(agoText(r.resolved_at))}</td></tr>`).join('')}
        </tbody></table></div></details>` : ''}
      </section>
      <section class="viz-card viz-wide"><header><h4>Accounts</h4><p>Suspended people cannot log in. A suspended organizer's communities and events are hidden; tickets already sold stay valid.</p></header>
          <form class="mod-search" id="userSearch" role="search"><input name="q" maxlength="80" placeholder="Search name or email" aria-label="Search name or email" value="${esc(userQuery.q)}">
            <select name="role" aria-label="Account type"><option value="">Everyone</option><option value="participant"${userQuery.role === 'participant' ? ' selected' : ''}>Participants</option><option value="organizer"${userQuery.role === 'organizer' ? ' selected' : ''}>Organizers</option></select>
            <button class="outline-btn" type="submit">Search</button></form>
          <div class="table-wrap"><table class="data-table users-table"><thead><tr><th>Person</th><th>Type</th><th>Status</th><th></th></tr></thead><tbody id="userRows"><tr><td colspan="4" class="muted">Loading…</td></tr></tbody></table></div>
          <p class="muted" id="userCount"></p>
        </section>
        <section class="viz-card viz-wide"><header><h4>Hidden events</h4><p>Not shown to the public and not taking bookings. Ticket holders can still open them.</p></header>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>Event</th><th>Reason</th><th class="num">Tickets</th><th></th></tr></thead><tbody>
          ${m.hidden_events.map(e => `<tr><td><a href="event.html?id=${e.id}" target="_blank" rel="noopener">${esc(e.name)}</a><br><small class="muted">${esc(e.organizer_name)} · ${esc(formatDate(e.event_date, { short: true }))} · hidden ${esc(agoText(e.hidden_at))}</small></td><td>${esc(e.hidden_reason || '')}</td><td class="num">${e.tickets}</td><td><button class="outline-btn" type="button" data-unhide="${e.id}">Make visible</button></td></tr>`).join('') || '<tr><td colspan="4" class="muted">No hidden events.</td></tr>'}
          </tbody></table></div>
        </section>
      <section class="viz-card viz-wide"><header><h4>Moderation log</h4><p>Every moderation action is recorded with who did it and why.</p></header>
        <ul class="mod-log">${m.log.map(l => { const [ic, verb] = LOG[l.action] || ['•', l.action]; return `<li><span class="log-ico" aria-hidden="true">${ic}</span><span>${esc(verb)} <strong>${esc(l.target_label)}</strong>${l.reason ? ` <small class="muted">— ${esc(l.reason)}</small>` : ''}</span><time>${esc(agoText(l.created_at))}${l.admin_name ? ` · ${esc(l.admin_name)}` : ''}</time></li>`; }).join('') || '<li class="muted">No moderation actions yet.</li>'}</ul>
      </section>`;
    loadUsers();
  }

  async function loadUsers() {
    const qs = new URLSearchParams();
    if (userQuery.q) qs.set('q', userQuery.q);
    if (userQuery.role) qs.set('role', userQuery.role);
    qs.set('limit', '12');
    try {
      const { users, total } = await api(`/admin/users?${qs}`);
      $('userCount').textContent = total > users.length ? `Showing ${users.length} of ${total} accounts (suspended first, then newest). Search to find someone.` : '';
      $('userRows').innerHTML = users.map(u => `<tr class="${u.suspended_at ? 'is-suspended' : ''}"><td><strong>${esc(u.name)}</strong><br><small class="muted">${esc(u.email)}${u.role === 'organizer' ? ` · ${plural(u.communities, 'community', 'communities')}` : ` · ${plural(u.tickets, 'ticket')}`}${u.reports_against ? ` · <b class="flag">${plural(u.reports_against, 'report')}</b>` : ''}</small></td>
          <td><span class="role-pill role-${esc(u.role)}">${esc(u.role)}</span></td>
          <td>${u.suspended_at ? `<span class="status-pill st-suspended" title="${esc(u.suspended_reason || '')}">Suspended</span><br><small class="muted">${esc(u.suspended_reason || '')}</small>` : '<span class="status-pill st-paid">Active</span>'}</td>
          <td>${u.suspended_at ? `<button class="outline-btn" type="button" data-unsuspend="${u.id}">Restore</button>` : `<button class="text-btn danger-link" type="button" data-suspend-open="${u.id}">Suspend</button>`}</td></tr>
          ${openSuspend === u.id ? `<tr class="suspend-row"><td colspan="4"><form class="suspend-form" data-suspend="${u.id}" novalidate><input name="reason" maxlength="300" placeholder="Reason (required) — e.g. repeated misleading events" aria-label="Reason for suspending ${esc(u.name)}"><button class="primary-btn danger-btn" type="submit">Suspend ${esc(u.name.split(' ')[0])}</button><button class="text-btn" type="button" data-suspend-cancel>Cancel</button></form></td></tr>` : ''}`).join('')
        || '<tr><td colspan="4" class="muted">No accounts match.</td></tr>';
      $('userRows').querySelector('.suspend-form input')?.focus();
    } catch (err) { $('userRows').innerHTML = `<tr><td colspan="4" class="muted">${esc(err.message)}</td></tr>`; }
  }

  async function loadModeration() {
    try { mod = await api('/admin/moderation'); renderModeration(); }
    catch (err) {
      if (err.status === 401 || err.status === 403) return showLogin('');
      $('moderationContent').innerHTML = `<div class="empty-inline error-inline"><strong>Moderation could not be loaded</strong><p>${esc(err.message)}</p></div>`;
    }
  }

  function showTab(name) {
    tab = name;
    document.querySelectorAll('[data-admin-tab].admin-tab').forEach(b => { const on = b.dataset.adminTab === name; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
    $('adminContent').classList.toggle('hidden', name !== 'overview');
    $('adminRange').classList.toggle('hidden', name !== 'overview');
    $('moderationContent').classList.toggle('hidden', name !== 'moderation');
    try { history.replaceState(null, '', name === 'moderation' ? '#moderation' : location.pathname); } catch { /* ignore */ }
    if (name === 'moderation') loadModeration(); else load();
  }

  async function modAction(btn, fn) {
    btn.disabled = true;
    try {
      const d = await fn();
      toast(d.message, 'success');
      data = null;
      await loadModeration();
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
  }

  $('moderationContent').addEventListener('click', e => {
    const act = e.target.closest('[data-action]');
    if (act) {
      const form = act.closest('[data-resolve]');
      const note = form.note.value.trim();
      if (act.dataset.action === 'suspend_organizer' && !confirm('Suspend this organizer? They will not be able to log in, and all their communities and events will be hidden.')) return;
      return modAction(act, () => api(`/admin/reports/${form.dataset.resolve}/resolve`, { method: 'POST', body: { action: act.dataset.action, note } }));
    }
    const un = e.target.closest('[data-unhide]');
    if (un) return modAction(un, () => api(`/admin/events/${un.dataset.unhide}/unhide`, { method: 'POST', body: {} }));
    const rs = e.target.closest('[data-unsuspend]');
    if (rs) return modAction(rs, () => api(`/admin/users/${rs.dataset.unsuspend}/unsuspend`, { method: 'POST', body: {} }));
    const so = e.target.closest('[data-suspend-open]');
    if (so) { openSuspend = Number(so.dataset.suspendOpen); return loadUsers(); }
    if (e.target.closest('[data-suspend-cancel]')) { openSuspend = null; return loadUsers(); }
  });
  $('moderationContent').addEventListener('submit', e => {
    const search = e.target.closest('#userSearch');
    if (search) { e.preventDefault(); userQuery = { q: search.q.value.trim(), role: search.role.value }; openSuspend = null; return loadUsers(); }
    const sf = e.target.closest('[data-suspend]');
    if (sf) {
      e.preventDefault();
      const reason = sf.reason.value.trim();
      if (reason.length < 3) { toast('Write a short reason (at least 3 characters).', 'error'); sf.reason.focus(); return; }
      openSuspend = null;
      return modAction(sf.querySelector('button[type=submit]'), () => api(`/admin/users/${sf.dataset.suspend}/suspend`, { method: 'POST', body: { reason } }));
    }
    const rf = e.target.closest('[data-resolve]');
    if (rf) e.preventDefault();
  });
  document.querySelector('.admin-tabs').addEventListener('click', e => { const b = e.target.closest('[data-admin-tab]'); if (b) showTab(b.dataset.adminTab); });
  window.addEventListener('hashchange', () => { if (location.hash === '#moderation' && CC.user?.role === 'admin' && tab !== 'moderation') showTab('moderation'); });
  window.addEventListener('resize', CC.debounce(() => { if (data && tab === 'overview') drawCharts(); }, 250));
  start();
})();
