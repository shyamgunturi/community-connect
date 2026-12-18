'use strict';
/**
 * v10 tests: one-product events. An event sells ONE product; people choose how many and get one QR code.
 * Three stacking discounts (early bird, quantity per person, volume for everyone), stock and per-person limits,
 * organizer scanning and collection. Run with:  npm test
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
const order = (token, id, quantity) => api('PUT', `/api/events/${id}/order`, { token, body: { quantity } });

before(async () => {
  geo = await startFakeGeocoder();
  dir = tempDir();
  srv = await startServer({ dir, geocoderUrl: geo.url });
  api = client(srv.base);
  S.org = await user('Gina Grower', 'gina10@example.com', 'organizer');
  S.other = await user('Oscar Other', 'oscar10@example.com', 'organizer');
  S.ana = await user('Ana Able', 'ana10@example.com');
  S.ben = await user('Ben Baker', 'ben10@example.com');
  S.cat = await user('Cat Cole', 'cat10@example.com');
  S.community = (await api('POST', '/api/communities', { token: S.org, body: { name: 'Linthorpe Gardeners', category: 'Arts & Hobbies', description: 'Friendly gardening group that meets every Saturday.', town: 'Middlesbrough', latitude: 54.57, longitude: -1.23 } })).body.community.id;
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Spring Plant Sale', event_date: isoDate(10), event_time: '10:00', venue: 'Albert Park' } });
  assert.equal(ev.status, 201, ev.text);
  S.event = ev.body.event.id;
});
after(async () => { await srv?.stop(); await geo?.close(); removeDir(dir); });

test('organizer adds one product with three discounts; the event becomes a product event', async () => {
  const bad = await api('PUT', `/api/events/${S.event}/product`, { token: S.org, body: { name: 'Tomato plant', unit_price: '2',
    time_tiers: [{ name: 'Early bird', until: `${isoDate(2)}T23:59`, percent: 10 }, { name: 'Mid bird', until: `${isoDate(4)}T23:59`, percent: 20 }] } });
  assert.equal(bad.status, 400, 'a later stage cannot give more off than an earlier one');
  assert.equal(bad.body.field, 'time_tiers');
  const notMine = await api('PUT', `/api/events/${S.event}/product`, { token: S.other, body: { name: 'X', unit_price: '1' } });
  assert.equal(notMine.status, 403);
  const r = await api('PUT', `/api/events/${S.event}/product`, { token: S.org, body: {
    name: 'Tomato plant', unit_label: 'plant', details: 'Healthy young tomato plant in a 9 cm pot.', unit_price: '2.00',
    time_tiers: [{ name: 'Early bird', until: `${isoDate(3)}T23:59`, percent: 20 }, { name: 'Mid bird', until: `${isoDate(6)}T23:59`, percent: 10 }],
    qty_tiers: [{ min: 3, percent: 10 }, { min: 6, percent: 20 }], volume_tiers: [{ min: 10, percent: 10 }, { min: 20, percent: 25 }],
    stock: 25, max_per_person: 8, payment_mode: 'collection'
  } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.product.unit_pence, 200);
  const ev = (await api('GET', `/api/events/${S.event}`)).body.event;
  assert.equal(ev.sale_mode, 'product');
  assert.equal(ev.product.name, 'Tomato plant');
  assert.equal(ev.product.now_pence, 160, 'early-bird price shown on cards');
  assert.equal(ev.product.stage.name, 'Early bird');
});

test('ticket booking is blocked for product events', async () => {
  const r = await api('POST', `/api/events/${S.event}/register`, { token: S.ana });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'PRODUCT_EVENT');
});

test('quote: early bird and quantity discounts stack', async () => {
  const d = (await api('GET', `/api/events/${S.event}/product?qty=6`)).body;
  assert.equal(d.current_stage.name, 'Early bird');
  assert.equal(d.quote.time_percent, 20);
  assert.equal(d.quote.qty_percent, 20);
  assert.equal(d.quote.volume_percent, 0);
  assert.equal(d.quote.unit_pence, 128); // 160 x 0.8
  assert.equal(d.quote.total_pence, 768);
});

test('one order = one QR code; changing the quantity keeps the same code; limits are enforced', async () => {
  const a = await order(S.ana, S.event, 3);
  assert.equal(a.status, 201, a.text);
  assert.match(a.body.order.code, /^ord-[a-f0-9]{16}$/);
  assert.equal(a.body.order.unit_pence, 144); // 160 x 0.9
  S.anaCode = a.body.order.code;
  const tooMany = await order(S.ana, S.event, 9);
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.body.error, /up to 8/);
  const upd = await order(S.ana, S.event, 6);
  assert.equal(upd.status, 200);
  assert.equal(upd.body.order.code, S.anaCode);
  assert.equal(upd.body.order.quantity, 6);
  const notParticipant = await order(S.org, S.event, 1);
  assert.equal(notParticipant.status, 403);
});

test('volume discount unlocks for everyone, including earlier buyers', async () => {
  const b = await order(S.ben, S.event, 4); // total 10 → 10% for everyone
  assert.equal(b.status, 201);
  assert.deepEqual(b.body.unlocked, { percent: 10, sold: 10 });
  const ana = (await api('GET', `/api/events/${S.event}/product`, { token: S.ana })).body.my_order;
  assert.equal(ana.stage, 'Early bird', 'the stage you ordered in is locked in');
  assert.equal(ana.volume_percent, 10);
  assert.equal(ana.unit_pence, Math.round(160 * 0.8 * 0.9)); // early + 6 items + group
  const notes = (await api('GET', '/api/notifications', { token: S.ana })).body.notifications;
  assert.ok(notes.some(n => n.type === 'price_drop'), 'earlier buyer told about the price drop');
});

test('stock: orders stop when the product runs out', async () => {
  await order(S.cat, S.event, 8); // 18 of 25
  const over = await order(S.ana, S.event, 8 + 6 > 8 ? 8 : 8); // Ana 6 → 8 would be 20: fine
  assert.equal(over.status, 200);
  const st = (await api('GET', `/api/events/${S.event}/product`)).body.stats;
  assert.equal(st.sold, 20);
  assert.equal(st.volume_percent, 25);
  const dave = await user('Dave Dunn', 'dave10@example.com');
  const r = await order(dave, S.event, 6);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Only 5 left/);
});

test('organizer scans the QR, sees name and quantity, marks collected once; price is locked', async () => {
  const other = await api('GET', `/api/orders/${S.anaCode}`, { token: S.other });
  assert.equal(other.status, 403);
  const scan = await api('GET', `/api/orders/${S.anaCode}`, { token: S.org });
  assert.equal(scan.status, 200);
  assert.equal(scan.body.order.holder_name, 'Ana Able');
  assert.equal(scan.body.order.quantity, 8);
  assert.equal(scan.body.order.status, 'reserved');
  const c = await api('POST', `/api/orders/${S.anaCode}/collect`, { token: S.org });
  assert.equal(c.status, 200);
  assert.equal(c.body.order.status, 'collected');
  assert.equal(c.body.totals.collected_items, 8);
  const again = await api('POST', `/api/orders/${S.anaCode}/collect`, { token: S.org });
  assert.equal(again.body.already, true);
  const change = await order(S.ana, S.event, 2);
  assert.equal(change.status, 400, 'a collected order cannot be changed');
  const list = (await api('GET', `/api/events/${S.event}/orders`, { token: S.org })).body;
  assert.equal(list.totals.orders, 3);
  assert.equal(list.totals.collected_items, 8);
  const mine = (await api('GET', '/api/orders/mine', { token: S.ana })).body.orders;
  assert.equal(mine[0].status, 'collected');
  assert.equal(mine[0].product_name, 'Tomato plant');
});

test('participant can cancel a reserved order; a random code is rejected', async () => {
  const r = await api('DELETE', `/api/events/${S.event}/order`, { token: S.ben });
  assert.equal(r.status, 200);
  const st = (await api('GET', `/api/events/${S.event}/product`)).body.stats;
  assert.equal(st.sold, 16);
  const bad = await api('GET', '/api/orders/ord-0000000000000000', { token: S.org });
  assert.equal(bad.status, 404);
});

test("one community discount: the old members' reward option is now treated as 'Together we save'", async () => {
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Seed Swap', event_date: isoDate(12), event_time: '10:00', venue: 'Albert Park' } });
  const id = ev.body.event.id;
  const r = await api('PUT', `/api/events/${id}/product`, { token: S.org, body: { payment_mode: 'collection',
    name: 'Seed packet', unit_label: 'packet', unit_price: '1.00', community_mode: 'members', member_percent: 10, volume_tiers: [{ min: 50, percent: 20 }] } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.product.community_mode, 'group');
  assert.ok(!r.body.product.member_percent);
  const o = await order(S.cat, id, 5);
  assert.equal(o.status, 201);
  assert.equal(o.body.order.total_pence, 500, 'no hidden reward: discounts only come off the price');
  assert.equal(o.body.order.credits_pence || 0, 0);
});

test('time stages: once a stage ends the next one applies, and after the last one it is the normal price', async () => {
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Compost Day', event_date: isoDate(20), event_time: '10:00', venue: 'Albert Park' } });
  const id = ev.body.event.id;
  const past = `${isoDate(-1)}T09:00`;
  const r = await api('PUT', `/api/events/${id}/product`, { token: S.org, body: { payment_mode: 'collection', name: 'Compost bag', unit_price: '4', community_mode: 'none',
    time_tiers: [{ name: 'Early bird', until: past, percent: 30 }, { name: 'Mid bird', until: `${isoDate(5)}T23:59`, percent: 15 }, { name: 'Late bird', until: `${isoDate(10)}T23:59`, percent: 5 }] } });
  assert.equal(r.status, 200, r.text);
  const d = (await api('GET', `/api/events/${id}/product?qty=1`)).body;
  assert.equal(d.current_stage.name, 'Mid bird');
  assert.equal(d.quote.unit_pence, 340);
  const late = await api('PUT', `/api/events/${id}/product`, { token: S.org, body: { payment_mode: 'collection', name: 'Compost bag', unit_price: '4', time_tiers: [{ name: 'Early bird', until: `${isoDate(25)}T09:00`, percent: 30 }] } });
  assert.equal(late.status, 400, 'a stage cannot end after the event starts');
});

test('together we save: people who collected before a new step unlocked are topped up, so everyone gets the same discount', async () => {
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Choc Night', event_date: isoDate(15), event_time: '18:00', venue: 'Hall' } });
  const id = ev.body.event.id;
  await api('PUT', `/api/events/${id}/product`, { token: S.org, body: { payment_mode: 'collection', name: 'Chocolate', unit_price: '1', community_mode: 'group', volume_tiers: [{ min: 3, percent: 20 }] } });
  const early = await order(S.ana, id, 1);
  const c = await api('POST', `/api/orders/${early.body.order.code}/collect`, { token: S.org, body: { use_credits: false } });
  assert.equal(c.body.cash_pence, 100, 'paid full price before the step unlocked');
  const before = (await api('GET', '/api/credits/mine', { token: S.ana })).body.total_pence;
  const late = await order(S.ben, id, 2); // total 3 → 20% for everyone
  assert.equal(late.body.unlocked.percent, 20);
  assert.equal(late.body.order.unit_pence, 80);
  const after = (await api('GET', '/api/credits/mine', { token: S.ana })).body;
  assert.equal(after.total_pence - before, 20, 'early collector topped up by the 20p difference');
  assert.ok(after.history.some(h => /top-up/i.test(h.reason)));
});

test('credits pay for a ticket in the same community and come back if the booking is released', async () => {
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Garden Talk', event_date: isoDate(16), event_time: '18:00', venue: 'Hall', price: '5' } });
  const id = ev.body.event.id;
  const bal = (await api('GET', '/api/credits/mine', { token: S.ana })).body.total_pence;
  assert.ok(bal > 0);
  const q = await api('GET', `/api/events/${id}/quote`, { token: S.ana });
  assert.equal(q.body.quote.credits_available_pence, Math.min(bal, 500));
  const co = await api('POST', `/api/events/${id}/checkout`, { token: S.ana, body: { use_credits: true } });
  assert.equal(co.status, 201, co.text);
  assert.equal(co.body.quote.credits_used_pence, Math.min(bal, 500));
  assert.equal((await api('GET', '/api/credits/mine', { token: S.ana })).body.total_pence, bal - Math.min(bal, 500));
  if (co.body.checkout_url) {
    const r = await api('DELETE', `/api/events/${id}/register`, { token: S.ana });
    assert.equal(r.status, 200, r.text);
    assert.equal((await api('GET', '/api/credits/mine', { token: S.ana })).body.total_pence, bal, 'credits returned when the place is released');
  }
});

test('header summary: communities, tickets, orders, credits and credits still to come', async () => {
  const s = (await api('GET', '/api/me/summary', { token: S.cat })).body;
  assert.ok(s.communities >= 1);
  assert.equal(typeof s.credits_pence, 'number');
  assert.equal(typeof s.pending_credits_pence, 'number');
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Pot Day', event_date: isoDate(17), event_time: '10:00', venue: 'Hall' } });
  await api('PUT', `/api/events/${ev.body.event.id}/product`, { token: S.org, body: { payment_mode: 'collection', name: 'Pot', unit_price: '2', community_mode: 'none' } });
  await order(S.cat, ev.body.event.id, 5);
  const s2 = (await api('GET', '/api/me/summary', { token: S.cat })).body;
  assert.equal(s2.orders, s.orders + 1);
});

test('pay online when ordering: checkout, commission recorded, order scanned as paid, included in payouts and admin', async () => {
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Choc Class', event_date: isoDate(18), event_time: '11:00', venue: 'Uni' } });
  const id = ev.body.event.id;
  const set = await api('PUT', `/api/events/${id}/product`, { token: S.org, body: { name: 'Chocolate', unit_label: 'chocolate', unit_price: '1', stock: 50, max_per_person: 5,
    community_mode: 'group', volume_tiers: [{ min: 4, percent: 25 }] } });
  assert.equal(set.body.product.payment_mode, 'online', 'online is the default');
  const o = await api('PUT', `/api/events/${id}/order`, { token: S.ben, body: { quantity: 2, use_credits: false } });
  assert.equal(o.status, 201, o.text);
  assert.match(o.body.checkout_url, /^\/checkout\.html\?order=demo_o_/);
  assert.equal(o.body.order.status, 'pending');
  const ref = o.body.checkout_url.split('order=')[1];
  const scanEarly = await api('GET', `/api/orders/${o.body.order.code}`, { token: S.org });
  assert.equal(scanEarly.status, 402, 'an unpaid order cannot be collected');
  const sum = await api('GET', `/api/order-payments/${ref}`, { token: S.ben });
  assert.equal(sum.body.order.amount_pence, 200);
  const bad = await api('POST', `/api/order-payments/demo/${ref}`, { token: S.ben, body: { card_number: '4000 0000 0000 0002', expiry: '12/30', cvc: '123', name: 'Ben' } });
  assert.equal(bad.status, 402);
  const pay = await api('POST', `/api/order-payments/demo/${ref}`, { token: S.ben, body: { card_number: '4242 4242 4242 4242', expiry: '12/30', cvc: '123', name: 'Ben' } });
  assert.equal(pay.status, 200, pay.text);
  assert.equal(pay.body.paid, true);
  const again = await api('PUT', `/api/events/${id}/order`, { token: S.ben, body: { quantity: 3 } });
  assert.equal(again.status, 400, 'a paid order cannot be changed online');
  // Commission: the sale is recorded for the platform (10%) and the organizer.
  const list = (await api('GET', `/api/events/${id}/orders`, { token: S.org })).body;
  assert.equal(list.totals.paid_online_pence, 200);
  assert.equal(list.totals.fee_so_far_pence, 20);
  // Someone else orders 2 → 4 in total → 25% for everyone; Ben already paid, so he gets 50p back as credits.
  const before = (await api('GET', '/api/credits/mine', { token: S.ben })).body.total_pence;
  const o2 = await api('PUT', `/api/events/${id}/order`, { token: S.cat, body: { quantity: 2, use_credits: false } });
  assert.equal(o2.body.unlocked.percent, 25);
  assert.equal(o2.body.order.total_pence, 150);
  assert.equal((await api('GET', '/api/credits/mine', { token: S.ben })).body.total_pence - before, 50);
  // Scanning a paid order: nothing to pay, just hand over.
  const c = await api('POST', `/api/orders/${o.body.order.code}/collect`, { token: S.org });
  assert.equal(c.body.cash_pence, 0);
  assert.match(c.body.message, /Paid online/);
  // Admin sees it in platform revenue.
  const admin = await api('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL || 'admin@communityconnect.local', password: process.env.ADMIN_PASSWORD || 'Admin12345' } });
  if (admin.status === 200) {
    const d = (await api('GET', '/api/admin/overview', { token: admin.body.token })).body;
    assert.ok(d.payouts.some(p => p.event_id === id), 'the product event appears in organizer payouts');
  }
});

test('free item (e.g. a free ticket): confirmed straight away with no payment', async () => {
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Free Talk', event_date: isoDate(19), event_time: '18:00', venue: 'Hall' } });
  const id = ev.body.event.id;
  const r = await api('PUT', `/api/events/${id}/product`, { token: S.org, body: { name: 'Ticket', unit_label: 'ticket', unit_price: '0', max_per_person: 1 } });
  assert.equal(r.status, 200, r.text);
  const o = await api('PUT', `/api/events/${id}/order`, { token: S.ana, body: { quantity: 1 } });
  assert.equal(o.status, 201, o.text);
  assert.equal(o.body.order.status, 'paid');
  assert.equal(o.body.checkout_url, undefined);
});

test('orders stay open while the event is running (until its end time), then close', async () => {
  const Database = require('better-sqlite3');
  const path = require('node:path');
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Live Class Chocolates', event_date: isoDate(3), event_time: '11:00', venue: 'Room 1' } });
  const id = ev.body.event.id;
  assert.equal((await api('PUT', `/api/events/${id}/product`, { token: S.org, body: { name: 'Chocolate bar', unit_label: 'chocolate', unit_price: '1', max_per_person: 5 } })).status, 200);
  const pad = n => String(n).padStart(2, '0');
  const at = mins => { const d = new Date(Date.now() + mins * 60000); return [`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, `${pad(d.getHours())}:${pad(d.getMinutes())}`]; };
  const [day, startedAt] = at(-60);
  const [endDay, endsAt] = at(60);
  if (day !== endDay) return; // too close to midnight to place a same-day running event
  const setTimes = (start, end) => { const db = new Database(path.join(dir, 'test.sqlite')); db.prepare('UPDATE events SET event_date = ?, event_time = ?, end_time = ? WHERE id = ?').run(day, start, end, id); db.close(); };
  setTimes(startedAt, endsAt);
  const running = (await api('GET', `/api/events/${id}`)).body.event;
  assert.equal(running.has_started, true);
  assert.equal(running.is_over, false);
  assert.ok((await api('GET', '/api/events/public')).body.events.some(e => e.id === id), 'still listed while it is running');
  const o = await order(S.ben, id, 2);
  assert.equal(o.status, 201, `can order during the event: ${o.text}`);
  // After the end time, orders close.
  const [, endedAt] = at(-1);
  setTimes(startedAt, endedAt);
  const late = await order(S.cat, id, 1);
  assert.equal(late.status, 400);
  assert.match(late.body.error, /ended/);
});

test('community discount: everyone gets a base % from the first order, and milestones give more', async () => {
  const ev = await api('POST', '/api/events', { token: S.org, body: { community_id: S.community, name: 'Coin Day', event_date: isoDate(9), event_time: '11:00', venue: 'Room 2' } });
  const id = ev.body.event.id;
  const bad = await api('PUT', `/api/events/${id}/product`, { token: S.org, body: { name: 'Coin', unit_price: '1', community_percent: 10, volume_tiers: [{ min: 3, percent: 5 }] } });
  assert.equal(bad.status, 400, 'a milestone must beat the everyone discount');
  const r = await api('PUT', `/api/events/${id}/product`, { token: S.org, body: { name: 'Coin', unit_price: '1', community_percent: 5, volume_tiers: [{ min: 3, percent: 20 }] } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.product.community_percent, 5);
  const first = await order(S.ben, id, 1);
  assert.equal(first.status, 201, first.text);
  assert.equal(first.body.order.total_pence, 95, 'the very first order already gets 5% off');
  const second = await order(S.cat, id, 2);
  assert.equal(second.body.order.total_pence, 160, 'reaching the milestone gives everyone 20% off');
});
