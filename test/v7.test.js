'use strict';
/**
 * v7 tests: admin moderation (reports, hiding events, suspending accounts, audit log),
 * "For you" event suggestions, add-to-calendar links/file, and the installable app files. Run with:  npm test
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startFakeGeocoder, startServer, client, tempDir, removeDir, isoDate } = require('./helpers');

let geo, dir, srv, api;
const S = {};

async function user(name, email, role = 'participant') {
  const r = await api('POST', '/api/auth/register', { body: { name, email, password: 'Passw0rd99', role } });
  assert.equal(r.status, 201, r.text);
  return r.body.token;
}
const login = async (email, password = 'Passw0rd99') => api('POST', '/api/auth/login', { body: { email, password } });
const community = async (token, name, category, town, lat, lon) => (await api('POST', '/api/communities', { token, body: { name, category, description: `${name} meets every week for friendly sessions.`, town, latitude: lat, longitude: lon } })).body.community.id;
const event = async (token, community_id, name, days, extra = {}) => {
  const r = await api('POST', '/api/events', { token, body: { community_id, name, event_date: isoDate(days), event_time: '18:30', venue: 'Main Hall', price: 0, ...extra } });
  assert.equal(r.status, 201, r.text);
  return r.body.event.id;
};
const publicIds = async (token) => (await api('GET', '/api/events/public', { token })).body.events.map(e => e.id);

before(async () => {
  geo = await startFakeGeocoder();
  dir = tempDir();
  srv = await startServer({ dir, geocoderUrl: geo.url });
  api = client(srv.base);
  S.admin = (await login('admin@communityconnect.local', 'Admin12345')).body.token;
  S.olivia = await user('Olivia Organizer', 'olivia7@example.com', 'organizer');
  S.mark = await user('Mark Maker', 'mark7@example.com', 'organizer');
  S.ana = await user('Ana Able', 'ana7@example.com');
  S.ben = await user('Ben Baker', 'ben7@example.com');
  // Olivia runs a tech group in Middlesbrough; Mark runs a running club in Middlesbrough and a book club in London.
  S.tech = await community(S.olivia, 'Boro Coders', 'Technology', 'Middlesbrough', 54.57, -1.23);
  S.run = await community(S.mark, 'Riverside Runners', 'Sports & Fitness', 'Middlesbrough', 54.58, -1.22);
  S.books = await community(S.mark, 'London Readers', 'Arts & Hobbies', 'London', 51.507, -0.127);
  S.techTalk = await event(S.olivia, S.tech, 'Intro to APIs', 5);
  S.techHack = await event(S.olivia, S.tech, 'Mini Hackathon', 9);
  S.runEvent = await event(S.mark, S.run, 'Parkrun Social', 4);
  S.bookEvent = await event(S.mark, S.books, 'Book Swap', 6);
  S.ids = await api('GET', '/api/auth/me', { token: S.mark });
  S.markId = S.ids.body.user.id;
});
after(async () => { await srv?.stop(); await geo?.close(); removeDir(dir); });

// ---------------------------------------------------------------- reports
test('participants and organizers can report an event once; reasons are validated', async () => {
  assert.equal((await api('POST', `/api/events/${S.runEvent}/report`, { body: { reason: 'spam' } })).status, 401, 'login needed');
  assert.equal((await api('POST', `/api/events/${S.runEvent}/report`, { token: S.ana, body: { reason: 'nonsense' } })).status, 400);
  const needDetails = await api('POST', `/api/events/${S.runEvent}/report`, { token: S.ana, body: { reason: 'other' } });
  assert.equal(needDetails.status, 400);
  assert.equal(needDetails.body.field, 'details');
  const ok = await api('POST', `/api/events/${S.runEvent}/report`, { token: S.ana, body: { reason: 'misleading', details: 'Wrong meeting point.' } });
  assert.equal(ok.status, 201, ok.text);
  assert.match(ok.body.message, /Community Connect team/);
  assert.equal((await api('POST', `/api/events/${S.runEvent}/report`, { token: S.ana, body: { reason: 'spam' } })).status, 409, 'one open report each');
  assert.equal((await api('POST', `/api/events/${S.runEvent}/report`, { token: S.mark, body: { reason: 'spam' } })).status, 400, 'not your own event');
  assert.equal((await api('POST', `/api/events/${S.runEvent}/report`, { token: S.olivia, body: { reason: 'scam' } })).status, 201, 'another organizer may report');
  assert.equal((await api('POST', `/api/events/${S.runEvent}/report`, { token: S.admin, body: { reason: 'scam' } })).status, 403);
  assert.equal((await api('POST', `/api/events/${S.bookEvent}/report`, { token: S.ben, body: { reason: 'spam' } })).status, 201);
});

test('moderation queue is admin-only and lists open reports with their event and organizer', async () => {
  assert.equal((await api('GET', '/api/admin/moderation', { token: S.olivia })).status, 403);
  assert.equal((await api('GET', '/api/admin/moderation')).status, 401);
  const m = await api('GET', '/api/admin/moderation', { token: S.admin });
  assert.equal(m.status, 200, m.text);
  const mine = m.body.reports.filter(r => [S.runEvent, S.bookEvent].includes(r.event_id));
  assert.equal(mine.length, 3);
  const r = mine.find(x => x.event_id === S.runEvent && x.reason === 'misleading');
  assert.equal(r.status, 'open');
  assert.equal(r.event_name, 'Parkrun Social');
  assert.equal(r.organizer_name, 'Mark Maker');
  assert.equal(r.reporter_name, 'Ana Able');
  assert.equal(r.reason_label, 'Wrong or misleading details');
  assert.equal(r.open_for_event, 2);
  assert.ok(m.body.counts.open_reports >= 3);
  const ov = await api('GET', '/api/admin/overview', { token: S.admin });
  assert.equal(ov.body.summary.open_reports, m.body.counts.open_reports);
  S.reportDismiss = m.body.reports.find(x => x.event_id === S.bookEvent).id;
  S.reportHide = r.id;
});

test('admin can dismiss a report; the reporter is told and it cannot be resolved twice', async () => {
  assert.equal((await api('POST', `/api/admin/reports/${S.reportDismiss}/resolve`, { token: S.admin, body: { action: 'explode' } })).status, 400);
  const d = await api('POST', `/api/admin/reports/${S.reportDismiss}/resolve`, { token: S.admin, body: { action: 'dismiss', note: 'Checked with organizer' } });
  assert.equal(d.status, 200, d.text);
  assert.equal((await api('POST', `/api/admin/reports/${S.reportDismiss}/resolve`, { token: S.admin, body: { action: 'dismiss' } })).status, 409);
  const n = await api('GET', '/api/notifications', { token: S.ben });
  assert.ok(n.body.notifications.some(x => x.title === 'We reviewed your report'));
  assert.ok((await publicIds()).includes(S.bookEvent), 'dismissed: event stays public');
});

// ---------------------------------------------------------------- hiding events
test('hiding an event from a report removes it from public lists, blocks booking and closes all its reports', async () => {
  // Ben books before the event is hidden; his ticket must stay valid.
  await api('POST', `/api/communities/${S.run}/join`, { token: S.ben });
  assert.equal((await api('POST', `/api/events/${S.runEvent}/register`, { token: S.ben })).status, 201);
  await api('POST', `/api/communities/${S.run}/join`, { token: S.ana });

  const h = await api('POST', `/api/admin/reports/${S.reportHide}/resolve`, { token: S.admin, body: { action: 'hide_event', note: 'Venue details are wrong' } });
  assert.equal(h.status, 200, h.text);
  assert.match(h.body.message, /2 reports/);
  assert.ok(!(await publicIds()).includes(S.runEvent));
  assert.ok(!(await api('GET', '/api/events/trending')).body.trending.some(e => e.id === S.runEvent));
  assert.ok(!(await api('GET', `/api/communities/${S.run}`)).body.events.some(e => e.id === S.runEvent));
  assert.equal((await api('GET', `/api/events/${S.runEvent}`)).status, 404, 'public cannot open it');
  const asHolder = await api('GET', `/api/events/${S.runEvent}`, { token: S.ben });
  assert.equal(asHolder.status, 200, 'ticket holder can still see it');
  assert.equal(asHolder.body.event.under_review, true);
  assert.equal(asHolder.body.event.hidden_reason, undefined, 'reason only shown to the organizer');
  const asOwner = await api('GET', `/api/events/${S.runEvent}`, { token: S.mark });
  assert.equal(asOwner.body.event.hidden_reason, 'Venue details are wrong');
  const book = await api('POST', `/api/events/${S.runEvent}/register`, { token: S.ana });
  assert.equal(book.status, 403);
  assert.equal(book.body.code, 'UNDER_REVIEW');
  assert.equal((await api('GET', `/api/events/${S.runEvent}/calendar.ics`)).status, 404);
  assert.ok((await api('GET', '/api/notifications', { token: S.mark })).body.notifications.some(x => /has been hidden/.test(x.title)), 'organizer told');
  assert.ok((await api('GET', '/api/notifications', { token: S.olivia })).body.notifications.some(x => /took action/.test(x.title)), 'second reporter told too');
  const m = (await api('GET', '/api/admin/moderation', { token: S.admin })).body;
  assert.ok(m.hidden_events.some(e => e.id === S.runEvent && e.tickets === 1));
  assert.ok(m.reports.filter(r => r.event_id === S.runEvent).every(r => r.status === 'actioned'));
  assert.equal((await api('POST', `/api/admin/events/${S.runEvent}/hide`, { token: S.admin, body: { reason: 'again' } })).status, 409);
});

test('unhiding brings the event back; hide needs a reason; only admins can do either', async () => {
  assert.equal((await api('POST', `/api/admin/events/${S.runEvent}/unhide`, { token: S.mark })).status, 403);
  const u = await api('POST', `/api/admin/events/${S.runEvent}/unhide`, { token: S.admin, body: {} });
  assert.equal(u.status, 200, u.text);
  assert.ok((await publicIds()).includes(S.runEvent));
  assert.equal((await api('POST', `/api/events/${S.runEvent}/register`, { token: S.ana })).status, 201);
  assert.equal((await api('POST', `/api/admin/events/${S.techHack}/hide`, { token: S.admin, body: {} })).status, 400, 'reason required');
  const h = await api('POST', `/api/admin/events/${S.techHack}/hide`, { token: S.admin, body: { reason: 'Duplicate listing' } });
  assert.equal(h.status, 200, h.text);
  assert.ok(!(await publicIds()).includes(S.techHack));
  await api('POST', `/api/admin/events/${S.techHack}/unhide`, { token: S.admin, body: {} });
});

// ---------------------------------------------------------------- suspending accounts
test('suspending an organizer blocks their login and hides all their communities and events; tickets stay valid', async () => {
  assert.equal((await api('POST', `/api/admin/users/${S.markId}/suspend`, { token: S.admin, body: { reason: 'x' } })).status, 400, 'reason too short');
  const s = await api('POST', `/api/admin/users/${S.markId}/suspend`, { token: S.admin, body: { reason: 'Repeated misleading events' } });
  assert.equal(s.status, 200, s.text);
  assert.match(s.body.message, /hidden from the public/);
  const l = await login('mark7@example.com');
  assert.equal(l.status, 403);
  assert.equal(l.body.code, 'ACCOUNT_SUSPENDED');
  const old = await api('GET', '/api/auth/me', { token: S.mark });
  assert.equal(old.status, 403, 'existing sessions stop working too');
  const ids = await publicIds();
  assert.ok(!ids.includes(S.runEvent) && !ids.includes(S.bookEvent));
  const comms = (await api('GET', '/api/communities')).body.communities.map(c => c.id);
  assert.ok(!comms.includes(S.run) && !comms.includes(S.books) && comms.includes(S.tech));
  assert.equal((await api('GET', `/api/communities/${S.run}`)).status, 404);
  const ticket = (await api('GET', '/api/participant/events', { token: S.ben })).body.events.find(e => e.id === S.runEvent);
  assert.ok(ticket && ticket.my_ticket.ticket_code, 'ticket still in My events with its QR code');
  assert.equal(ticket.under_review, true);
  const users = (await api('GET', '/api/admin/users?status=suspended', { token: S.admin })).body.users;
  assert.deepEqual(users.map(u => u.email), ['mark7@example.com']);
  assert.equal((await api('POST', `/api/admin/users/${S.markId}/suspend`, { token: S.admin, body: { reason: 'again please' } })).status, 409);
});

test('restoring the account lets them log in again and their events come back; actions are logged', async () => {
  const r = await api('POST', `/api/admin/users/${S.markId}/unsuspend`, { token: S.admin, body: {} });
  assert.equal(r.status, 200, r.text);
  const l = await login('mark7@example.com');
  assert.equal(l.status, 200);
  S.mark = l.body.token;
  assert.ok((await publicIds()).includes(S.bookEvent));
  assert.ok((await api('GET', '/api/notifications', { token: S.mark })).body.notifications.some(n => n.title === 'Your account has been restored'));
  const log = (await api('GET', '/api/admin/moderation', { token: S.admin })).body.log.map(x => x.action);
  for (const a of ['dismiss_report', 'hide_event', 'unhide_event', 'suspend_user', 'unsuspend_user']) assert.ok(log.includes(a), a);
  const search = (await api('GET', '/api/admin/users?q=ana7', { token: S.admin })).body.users;
  assert.equal(search.length, 1);
  assert.equal(search[0].name, 'Ana Able');
  assert.equal((await api('GET', '/api/admin/users', { token: S.ana })).status, 403);
});

// ---------------------------------------------------------------- For you
test('For you: picks from joined communities, liked categories and nearby places, with reasons', async () => {
  assert.equal((await api('GET', '/api/events/for-you', { token: S.olivia })).status, 403, 'participants only');
  const fresh = await user('Cara New', 'cara7@example.com');
  const none = await api('GET', '/api/events/for-you', { token: fresh });
  assert.equal(none.status, 200);
  assert.equal(none.body.personalised, false);
  assert.ok(none.body.events.length > 0, 'falls back to popular events');
  // Cara joins the Middlesbrough tech group.
  await api('POST', `/api/communities/${S.tech}/join`, { token: fresh });
  const fy = await api('GET', '/api/events/for-you', { token: fresh });
  assert.equal(fy.body.personalised, true);
  const ids = fy.body.events.map(e => e.id);
  assert.equal(ids[0] === S.techTalk || ids[0] === S.techHack, true, 'joined community first');
  const talk = fy.body.events.find(e => e.id === S.techTalk);
  assert.ok(talk.reasons.some(r => /which you joined/.test(r)));
  const run = fy.body.events.find(e => e.id === S.runEvent);
  if (run) assert.ok(run.reasons.some(r => /mile/.test(r)), 'nearby event says how far');
  assert.ok(ids.indexOf(S.runEvent) === -1 || ids.indexOf(S.runEvent) < (ids.indexOf(S.bookEvent) === -1 ? 99 : ids.indexOf(S.bookEvent)), 'nearby beats London');
  // Booked and hidden events are left out.
  assert.equal((await api('POST', `/api/events/${S.techTalk}/register`, { token: fresh })).status, 201);
  await api('POST', `/api/admin/events/${S.techHack}/hide`, { token: S.admin, body: { reason: 'Checking details' } });
  const after = (await api('GET', '/api/events/for-you', { token: fresh })).body.events.map(e => e.id);
  assert.ok(!after.includes(S.techTalk), 'already booked');
  assert.ok(!after.includes(S.techHack), 'hidden');
  await api('POST', `/api/admin/events/${S.techHack}/unhide`, { token: S.admin, body: {} });
});

// ---------------------------------------------------------------- calendar
test('add to calendar: UK time zone in the .ics file and ready-made Google / Outlook links', async () => {
  const ics = await (await fetch(`${srv.base}/api/events/${S.techTalk}/calendar.ics`)).text();
  assert.match(ics, /DTSTART;TZID=Europe\/London:\d{8}T183000/);
  assert.match(ics, /DTEND;TZID=Europe\/London:\d{8}T203000/);
  assert.match(ics, /BEGIN:VTIMEZONE[\s\S]*TZID:Europe\/London[\s\S]*END:VTIMEZONE/);
  assert.match(ics, /TRIGGER:-PT2H/);
  assert.ok(ics.split('\r\n').every(l => Buffer.byteLength(l) <= 75), 'lines folded');
  const links = await api('GET', `/api/events/${S.techTalk}/calendar-links`);
  assert.equal(links.status, 200);
  const g = new URL(links.body.google);
  assert.equal(g.hostname, 'calendar.google.com');
  assert.equal(g.searchParams.get('ctz'), 'Europe/London');
  assert.match(g.searchParams.get('dates'), /^\d{8}T183000\/\d{8}T203000$/);
  assert.equal(g.searchParams.get('text'), 'Intro to APIs');
  const o = new URL(links.body.outlook);
  assert.equal(o.hostname, 'outlook.live.com');
  assert.match(o.searchParams.get('startdt'), /T18:30:00$/);
  assert.equal(links.body.ics, `/api/events/${S.techTalk}/calendar.ics`);
});

// ---------------------------------------------------------------- installable app
test('installable app: manifest, icons, service worker and offline tickets page are served', async () => {
  const m = await fetch(`${srv.base}/manifest.webmanifest`);
  assert.equal(m.status, 200);
  const manifest = await m.json();
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some(i => i.sizes === '512x512'));
  for (const i of manifest.icons) assert.equal((await fetch(new URL(i.src, srv.base))).status, 200, i.src);
  const sw = await fetch(`${srv.base}/sw.js`);
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type'), /javascript/);
  const code = await sw.text();
  assert.match(code, /tickets\.html/);
  assert.equal((await fetch(`${srv.base}/tickets.html`)).status, 200);
  assert.equal((await fetch(`${srv.base}/offline.html`)).status, 200);
});
