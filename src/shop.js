'use strict';
/**
 * One-product events ("Community e-Shop").
 *
 * An organizer runs an event around ONE product (chocolates, race medals, gift bags...).
 * A participant chooses how many they want and gets ONE QR code for the whole order.
 * At the event the organizer scans it, sees "Priya - 3 boxes", hands them over and marks it collected.
 *
 * Discounts (the organizer chooses which to use):
 *   1. Timeline  - up to three time stages (e.g. Early bird 25% → Mid bird 15% → Late bird 5% → normal price).
 *                  The stage you order in is locked in for your order.
 *   2. Quantity  - the more YOU buy, the bigger your % off.
 *   3. Community - the organizer picks ONE of:
 *        "group"   Together we save: the more EVERYONE orders in total, the bigger the % off for everyone.
 *        "members" Members' reward: every member of the community earns the same % back as credits on every order,
 *                  from the very first item (the professor's Clubcard idea).
 * The organizer also chooses how discounts are given ("reward_as"):
 *        "price"   taken off the price now;
 *        "credits" everyone pays the normal price and the discounts come back as Community Credits.
 * Community Credits belong to one community and can be spent on later orders in that community when collecting.
 *
 * Orders are reservations: people pay when they collect, and the price is fixed at that moment.
 */
const crypto = require('crypto');

module.exports = function registerShop(app, ctx) {
  const { db, v, HttpError, requireAuth, optionalAuth, requireRole, notify, today, now } = ctx;

  // ---------- reading ----------
  const productStmt = db.prepare('SELECT * FROM event_products WHERE event_id = ?');
  const eventStmt = db.prepare(`SELECT e.*, c.owner_id, c.name AS community_name, c.id AS cid, u.name AS organizer_name,
      (SELECT su.suspended_at FROM users su WHERE su.id = c.owner_id) AS owner_suspended_at
    FROM events e JOIN communities c ON c.id = e.community_id JOIN users u ON u.id = c.owner_id WHERE e.id = ?`);
  const soldStmt = db.prepare("SELECT COALESCE(SUM(quantity), 0) AS sold, COUNT(*) AS buyers FROM product_orders WHERE event_id = ? AND status IN ('reserved', 'collected')");
  const myOrderStmt = db.prepare("SELECT * FROM product_orders WHERE event_id = ? AND user_id = ? AND status IN ('reserved', 'collected')");
  const balanceStmt = db.prepare('SELECT COALESCE(SUM(amount_pence), 0) AS b FROM credits WHERE user_id = ? AND community_id = ?');
  const balance = (uid, cid) => (uid ? balanceStmt.get(uid, cid).b : 0);

  const parseJson = (s, fallback) => { try { const x = JSON.parse(s || ''); return Array.isArray(x) ? x : fallback; } catch { return fallback; } };
  const nowLocal = () => `${today()}T${now()}`;
  const best = (tiers, n) => tiers.filter(t => n >= t.min).reduce((a, t) => (t.percent > a ? t.percent : a), 0);

  function productOf(eventId) {
    const p = productStmt.get(eventId);
    if (!p) return null;
    return {
      event_id: p.event_id, name: p.name, details: p.details || '', images: parseJson(p.images, []),
      unit_pence: p.unit_pence, unit_label: p.unit_label || 'item',
      time_tiers: parseJson(p.time_tiers, []).sort((a, b) => a.until.localeCompare(b.until)),
      qty_tiers: parseJson(p.qty_tiers, []).sort((a, b) => a.min - b.min),
      community_mode: p.community_mode || 'group',
      volume_tiers: parseJson(p.volume_tiers, []).sort((a, b) => a.min - b.min),
      member_percent: p.member_percent || 0,
      reward_as: p.reward_as === 'credits' ? 'credits' : 'price',
      stock: p.stock ?? null, max_per_person: p.max_per_person ?? null, cost_pence: p.cost_pence ?? null
    };
  }
  /** The time stage running right now, or null when only the normal price is left. */
  const currentStage = p => p.time_tiers.find(t => nowLocal() <= t.until) || null;

  /**
   * The price for `qty` items when everyone else together has `others` items.
   * `timePercent` is the stage locked into an existing order, or the current stage for a new one.
   */
  function quote(p, qty, others, timePercent, stageName) {
    const qtyPercent = best(p.qty_tiers, qty);
    const groupPercent = p.community_mode === 'group' ? best(p.volume_tiers, others + qty) : 0;
    const full = p.unit_pence * qty;
    const discountedUnit = Math.round(p.unit_pence * (100 - timePercent) / 100 * (100 - qtyPercent) / 100 * (100 - groupPercent) / 100);
    const discounted = discountedUnit * qty;
    const asCredits = p.reward_as === 'credits';
    const pay = asCredits ? full : discounted;
    const memberPercent = p.community_mode === 'members' ? p.member_percent : 0;
    const memberCredits = Math.round(pay * memberPercent / 100);
    const credits = (asCredits ? full - discounted : 0) + memberCredits;
    return {
      quantity: qty, time_percent: timePercent, time_stage: stageName || null, qty_percent: qtyPercent, group_percent: groupPercent,
      volume_percent: groupPercent, member_percent: memberPercent, reward_as: p.reward_as,
      unit_pence: asCredits ? p.unit_pence : discountedUnit, total_pence: pay, full_price_pence: full,
      saving_pence: full - pay, credits_pence: credits, value_pence: full - pay + credits
    };
  }
  const quoteNew = (p, qty, others) => { const st = currentStage(p); return quote(p, qty, others, st ? st.percent : 0, st ? st.name : null); };

  function stats(p) {
    const { sold, buyers } = soldStmt.get(p.event_id);
    const group = p.community_mode === 'group';
    const current = group ? best(p.volume_tiers, sold) : 0;
    const nextTier = group ? p.volume_tiers.find(t => t.min > sold) || null : null;
    return {
      sold, buyers, stock: p.stock, left: p.stock != null ? Math.max(0, p.stock - sold) : null, sold_out: p.stock != null && sold >= p.stock,
      volume_percent: current,
      next_volume: nextTier ? { min: nextTier.min, percent: nextTier.percent, remaining: nextTier.min - sold } : null
    };
  }

  function shapeOrder(o, p, st, extra = {}) {
    const q = o.status === 'collected' && o.amount_pence != null
      ? { ...quote(p, o.quantity, st.sold - o.quantity, o.time_percent || 0, o.time_stage), total_pence: o.amount_pence, unit_pence: Math.round(o.amount_pence / o.quantity),
        saving_pence: p.unit_pence * o.quantity - o.amount_pence, credits_pence: o.credits_earned_pence, final: true }
      : quote(p, o.quantity, st.sold - o.quantity, o.time_percent || 0, o.time_stage);
    return {
      id: o.id, code: o.code, status: o.status, quantity: o.quantity, early: !!o.time_percent, stage: o.time_stage || null,
      created_at: o.created_at, updated_at: o.updated_at, collected_at: o.collected_at || null,
      credits_used_pence: o.credits_used_pence || 0, credits_earned_pence: o.credits_earned_pence || 0, ...q, ...extra
    };
  }

  function loadShopEvent(id) {
    const e = eventStmt.get(id);
    if (!e) throw new HttpError(404, 'Event not found.');
    if (e.sale_mode !== 'product') throw new HttpError(400, 'This event uses tickets, not a product order.', { code: 'NOT_A_PRODUCT_EVENT' });
    const p = productOf(id);
    if (!p) throw new HttpError(404, 'This event has no product yet.');
    return { e, p };
  }
  const isPast = e => e.event_date < today() || (e.event_date === today() && e.event_time <= now());

  // ---------- public: the product, live sales and (if logged in) my order and credits ----------
  app.get('/api/events/:id/product', optionalAuth, (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    const { e, p } = loadShopEvent(id);
    const uid = req.user?.id;
    if (e.status !== 'published' && e.status !== 'cancelled' && e.owner_id !== uid) throw new HttpError(404, 'Event not found.');
    const st = stats(p);
    const mine = uid ? myOrderStmt.get(id, uid) : null;
    const want = Math.max(1, Math.min(1000, parseInt(req.query.qty, 10) || mine?.quantity || 1));
    const others = st.sold - (mine?.quantity || 0);
    const stage = currentStage(p);
    res.json({
      product: p, stats: st, current_stage: stage, now: nowLocal(), event_start: `${e.event_date}T${e.event_time}`,
      is_past: isPast(e), is_owner: uid === e.owner_id,
      my_order: mine ? shapeOrder(mine, p, st) : null,
      my_credits_pence: req.user?.role === 'participant' ? balance(uid, e.community_id) : null,
      quote: mine ? quote(p, want, others, mine.time_percent || 0, mine.time_stage) : quoteNew(p, want, others)
    });
  });

  // ---------- participant: place or change my order (one order per person per event) ----------
  app.put('/api/events/:id/order', requireAuth, requireRole('participant'), (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    const { e, p } = loadShopEvent(id);
    if (e.status !== 'published') throw new HttpError(400, 'This event is not taking orders.');
    if (e.hidden_at || e.owner_suspended_at) throw new HttpError(400, 'This event is under review and is not taking orders right now.', { code: 'UNDER_REVIEW' });
    if (isPast(e)) throw new HttpError(400, 'Orders have closed because the event has started.');
    const qty = Number(req.body?.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 1000) throw new v.ValidationError('Choose how many you want (1 or more).', 'quantity');
    if (p.max_per_person && qty > p.max_per_person) throw new v.ValidationError(`You can order up to ${p.max_per_person} per person.`, 'quantity');

    const result = db.transaction(() => {
      const before = stats(p);
      const mine = myOrderStmt.get(id, req.user.id);
      if (mine && mine.status === 'collected') throw new HttpError(400, 'You have already collected this order.');
      const others = before.sold - (mine?.quantity || 0);
      if (p.stock != null && others + qty > p.stock) {
        const left = Math.max(0, p.stock - others);
        throw new v.ValidationError(left ? `Only ${left} left. Choose ${left} or fewer.` : 'Sorry, this product has sold out.', 'quantity');
      }
      if (mine) {
        db.prepare("UPDATE product_orders SET quantity = ?, updated_at = datetime('now') WHERE id = ?").run(qty, mine.id);
      } else {
        const stage = currentStage(p);
        db.prepare(`INSERT INTO product_orders(event_id, user_id, quantity, code, early, time_percent, time_stage, status, created_at, updated_at)
          VALUES(?, ?, ?, ?, ?, ?, ?, 'reserved', datetime('now'), datetime('now'))`)
          .run(id, req.user.id, qty, `ord-${crypto.randomBytes(8).toString('hex')}`, stage ? 1 : 0, stage ? stage.percent : 0, stage ? stage.name : null);
        db.prepare("INSERT OR IGNORE INTO memberships(user_id, community_id, joined_at) VALUES(?, ?, datetime('now'))").run(req.user.id, e.community_id);
      }
      return { before, after: stats(p), created: !mine };
    })();

    // A new group discount unlocked: tell everyone who has ordered - their price just dropped too.
    let unlocked = null;
    if (result.after.volume_percent > result.before.volume_percent) {
      unlocked = { percent: result.after.volume_percent, sold: result.after.sold };
      topUpCollected(e, p, result.after);
      const buyers = db.prepare("SELECT user_id FROM product_orders WHERE event_id = ? AND status = 'reserved' AND user_id <> ?").all(id, req.user.id);
      for (const b of buyers) notify(b.user_id, 'price_drop', `Price drop! ${p.name} is now ${unlocked.percent}% off for everyone`, `${result.after.sold} ordered together. Your order now costs less.`, `/event.html?id=${id}`);
    }
    const order = myOrderStmt.get(id, req.user.id);
    res.status(result.created ? 201 : 200).json({
      order: shapeOrder(order, p, result.after), stats: result.after, unlocked,
      message: result.created ? `Order placed: ${qty} × ${p.name}.` : `Order updated: ${qty} × ${p.name}.`
    });
  });

  app.delete('/api/events/:id/order', requireAuth, requireRole('participant'), (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    loadShopEvent(id);
    const mine = myOrderStmt.get(id, req.user.id);
    if (!mine) throw new HttpError(404, 'You have no order for this event.');
    if (mine.status === 'collected') throw new HttpError(400, 'This order has already been collected.');
    db.prepare("UPDATE product_orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").run(mine.id);
    res.json({ cancelled: true, message: 'Your order was cancelled.' });
  });

  // ---------- participant: all my orders (My tickets / My page) ----------
  app.get('/api/orders/mine', requireAuth, requireRole('participant'), (req, res) => {
    const rows = db.prepare(`SELECT o.*, e.name AS event_name, e.event_date, e.event_time, e.venue, c.name AS community_name
      FROM product_orders o JOIN events e ON e.id = o.event_id JOIN communities c ON c.id = e.community_id
      WHERE o.user_id = ? AND o.status IN ('reserved', 'collected') ORDER BY e.event_date, e.event_time`).all(req.user.id);
    res.json({
      orders: rows.map(o => {
        const p = productOf(o.event_id);
        if (!p) return null;
        return shapeOrder(o, p, stats(p), {
          event_id: o.event_id, event_name: o.event_name, event_date: o.event_date, event_time: o.event_time, venue: o.venue,
          community_name: o.community_name, product_name: p.name, product_image: p.images[0] || '', unit_label: p.unit_label
        });
      }).filter(Boolean)
    });
  });

  /**
   * Same group discount for everyone: if a new "Together we save" step unlocks after some people have already
   * collected (and paid), they get the difference back as Community Credits, so first and last buyers end up equal.
   */
  function topUpCollected(e, p, st) {
    const rows = db.prepare("SELECT * FROM product_orders WHERE event_id = ? AND status = 'collected'").all(p.event_id);
    for (const o of rows) {
      const q = quote(p, o.quantity, st.sold - o.quantity, o.time_percent || 0, o.time_stage);
      const had = (p.unit_pence * o.quantity - (o.amount_pence ?? q.total_pence)) + (o.credits_earned_pence || 0);
      const diff = q.value_pence - had;
      if (diff <= 0) continue;
      db.prepare('UPDATE product_orders SET credits_earned_pence = credits_earned_pence + ? WHERE id = ?').run(diff, o.id);
      db.prepare("INSERT INTO credits(user_id, community_id, amount_pence, reason, event_id, order_id, created_at) VALUES(?, ?, ?, ?, ?, ?, datetime('now'))")
        .run(o.user_id, e.community_id, diff, `Group discount top-up: ${p.name} (now ${st.volume_percent}% off for everyone)`, p.event_id, o.id);
      notify(o.user_id, 'credits', 'Group discount top-up', `More people ordered ${p.name}, so everyone now gets ${st.volume_percent}% off. You collected early, so the difference is in your Community Credits.`, '/me.html#credits');
    }
  }

  // ---------- participant: one-glance summary for the header (communities, tickets, orders, credits) ----------
  app.get('/api/me/summary', requireAuth, requireRole('participant'), (req, res) => {
    const uid = req.user.id;
    const one = (sql, ...a) => db.prepare(sql).get(...a);
    const pending = db.prepare(`SELECT o.*, e.community_id FROM product_orders o JOIN events e ON e.id = o.event_id WHERE o.user_id = ? AND o.status = 'reserved'`).all(uid)
      .reduce((sum, o) => { const p = productOf(o.event_id); return p ? sum + shapeOrder(o, p, stats(p)).credits_pence : sum; }, 0);
    res.json({
      communities: one('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?', uid).n,
      tickets: one(`SELECT COUNT(*) AS n FROM event_registrations r JOIN events e ON e.id = r.event_id
        WHERE r.user_id = ? AND r.payment_status IN ('free', 'paid') AND e.status = 'published' AND (e.event_date > ? OR (e.event_date = ? AND e.event_time > ?))`, uid, today(), today(), now()).n,
      orders: one("SELECT COUNT(*) AS n FROM product_orders WHERE user_id = ? AND status = 'reserved'", uid).n,
      credits_pence: one('SELECT COALESCE(SUM(amount_pence), 0) AS b FROM credits WHERE user_id = ?', uid).b,
      pending_credits_pence: pending
    });
  });

  // ---------- participant: my Community Credits (one balance per community, like a loyalty card) ----------
  app.get('/api/credits/mine', requireAuth, requireRole('participant'), (req, res) => {
    const balances = db.prepare(`SELECT c.id AS community_id, c.name AS community_name, SUM(cr.amount_pence) AS balance_pence
      FROM credits cr JOIN communities c ON c.id = cr.community_id WHERE cr.user_id = ? GROUP BY c.id ORDER BY c.name`).all(req.user.id);
    const history = db.prepare(`SELECT cr.amount_pence, cr.reason, cr.created_at, cr.event_id, c.name AS community_name
      FROM credits cr JOIN communities c ON c.id = cr.community_id WHERE cr.user_id = ? ORDER BY cr.id DESC LIMIT 20`).all(req.user.id);
    // Credits still to come: orders not collected yet (added when the organizer marks them collected).
    const pending = db.prepare(`SELECT o.*, e.name AS event_name, c.name AS community_name FROM product_orders o JOIN events e ON e.id = o.event_id
      JOIN communities c ON c.id = e.community_id WHERE o.user_id = ? AND o.status = 'reserved' ORDER BY e.event_date`).all(req.user.id)
      .map(o => { const p = productOf(o.event_id); if (!p) return null; const so = shapeOrder(o, p, stats(p));
        return so.credits_pence ? { event_id: o.event_id, event_name: o.event_name, community_name: o.community_name, product_name: p.name, quantity: o.quantity, credits_pence: so.credits_pence } : null; })
      .filter(Boolean);
    res.json({ balances, history, pending, total_pence: balances.reduce((a, b) => a + b.balance_pence, 0), pending_pence: pending.reduce((a, x) => a + x.credits_pence, 0) });
  });

  // ---------- organizer: scan an order QR and hand over the items ----------
  function orderByCode(code, user) {
    const c = String(code || '').trim().toLowerCase();
    if (!/^ord-[a-f0-9]{16}$/.test(c)) throw new HttpError(404, 'This QR code is not a Community Connect order.', { code: 'INVALID_ORDER' });
    const o = db.prepare(`SELECT o.*, u.name AS holder_name, e.name AS event_name, e.event_date, e.event_time, e.venue, e.community_id, c.owner_id, cb.name AS collected_by_name
      FROM product_orders o JOIN users u ON u.id = o.user_id JOIN events e ON e.id = o.event_id JOIN communities c ON c.id = e.community_id
      LEFT JOIN users cb ON cb.id = o.collected_by WHERE o.code = ?`).get(c);
    if (!o || o.status === 'cancelled') throw new HttpError(404, 'Order not found. It may have been cancelled.', { code: 'INVALID_ORDER' });
    if (o.owner_id !== user.id) throw new HttpError(403, 'This order is for an event run by another organizer.', { code: 'NOT_YOUR_EVENT' });
    const p = productOf(o.event_id);
    const st = stats(p);
    const collected = db.prepare("SELECT COUNT(*) AS orders, COALESCE(SUM(quantity), 0) AS items FROM product_orders WHERE event_id = ? AND status = 'collected'").get(o.event_id);
    const order = shapeOrder(o, p, st, {
      holder_name: o.holder_name, event_id: o.event_id, event_name: o.event_name, event_date: o.event_date, event_time: o.event_time, venue: o.venue,
      product_name: p.name, product_image: p.images[0] || '', unit_label: p.unit_label, collected_by: o.collected_by_name || null,
      credits_balance_pence: balance(o.user_id, o.community_id)
    });
    order.credits_usable_pence = o.status === 'reserved' ? Math.min(order.credits_balance_pence, order.total_pence) : 0;
    order.cash_due_pence = o.status === 'collected' ? o.amount_pence - (o.credits_used_pence || 0) : order.total_pence;
    return { o, p, st, order, totals: { orders: st.buyers, items: st.sold, collected_orders: collected.orders, collected_items: collected.items } };
  }
  app.get('/api/orders/:code', requireAuth, requireRole('organizer'), (req, res) => {
    const { order, totals } = orderByCode(req.params.code, req.user);
    res.json({ order, totals });
  });
  app.post('/api/orders/:code/collect', requireAuth, requireRole('organizer'), (req, res) => {
    const first = orderByCode(req.params.code, req.user);
    if (first.o.status === 'collected') return res.json({ already: true, order: first.order, totals: first.totals, message: `${first.o.holder_name} has already collected this order.` });
    const useCredits = req.body?.use_credits !== false;
    const total = first.order.total_pence;
    const used = useCredits ? first.order.credits_usable_pence : 0;
    const earned = first.order.credits_pence;
    db.transaction(() => {
      // Lock the final price at the moment of collection (this is what they pay), spend and earn credits.
      db.prepare(`UPDATE product_orders SET status = 'collected', amount_pence = ?, credits_used_pence = ?, credits_earned_pence = ?, collected_at = datetime('now'),
        collected_by = ?, updated_at = datetime('now') WHERE id = ?`).run(total, used, earned, req.user.id, first.o.id);
      const add = db.prepare("INSERT INTO credits(user_id, community_id, amount_pence, reason, event_id, order_id, created_at) VALUES(?, ?, ?, ?, ?, ?, datetime('now'))");
      if (used) add.run(first.o.user_id, first.o.community_id, -used, `Spent on ${first.o.quantity} × ${first.p.name}`, first.o.event_id, first.o.id);
      if (earned) add.run(first.o.user_id, first.o.community_id, earned, `Earned on ${first.o.quantity} × ${first.p.name}`, first.o.event_id, first.o.id);
    })();
    const money = p => `£${(p / 100).toFixed(2)}`;
    notify(first.o.user_id, 'order_collected', `Collected: ${first.o.quantity} × ${first.p.name}`,
      earned ? `You earned ${money(earned)} in Community Credits. Enjoy!` : 'Enjoy! Thanks for taking part.', `/event.html?id=${first.o.event_id}`);
    const after = orderByCode(req.params.code, req.user);
    res.json({
      already: false, order: after.order, totals: after.totals, cash_pence: total - used, credits_used_pence: used, credits_earned_pence: earned,
      message: `Give ${first.o.holder_name} ${first.o.quantity} × ${first.p.name}. Take ${money(total - used)}${used ? ` (${money(used)} paid with credits)` : ''}.`
    });
  });

  // ---------- organizer: list of orders for one event ----------
  app.get('/api/events/:id/orders', requireAuth, requireRole('organizer'), (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    const { e, p } = loadShopEvent(id);
    if (e.owner_id !== req.user.id) throw new HttpError(403, 'You can only see orders for your own events.');
    const st = stats(p);
    const rows = db.prepare(`SELECT o.*, u.name AS holder_name FROM product_orders o JOIN users u ON u.id = o.user_id
      WHERE o.event_id = ? AND o.status IN ('reserved', 'collected') ORDER BY o.status DESC, u.name`).all(id);
    const orders = rows.map(o => shapeOrder(o, p, st, { holder_name: o.holder_name }));
    res.json({
      product: p, stats: st, orders,
      totals: {
        orders: orders.length, items: st.sold,
        collected_items: orders.filter(o => o.status === 'collected').reduce((a, o) => a + o.quantity, 0),
        expected_pence: orders.reduce((a, o) => a + o.total_pence, 0),
        credits_pence: orders.reduce((a, o) => a + (o.status === 'collected' ? o.credits_earned_pence : o.credits_pence), 0),
        cost_pence: p.cost_pence != null ? p.cost_pence * st.sold : null
      }
    });
  });

  // ---------- organizer: set up the product (turns the event into a product event) ----------
  function intIn(value, { field, label, min, max, optional = true }) {
    if ((value === undefined || value === null || value === '') && optional) return null;
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new v.ValidationError(`${label} must be a whole number from ${min} to ${max}.`, field);
    return n;
  }
  function money(value, field, label) {
    const s = String(value ?? '').trim().replace(/^£/, '');
    if (!/^\d{1,4}(\.\d{1,2})?$/.test(s)) throw new v.ValidationError(`Enter ${label} in pounds, e.g. 2 or 1.50.`, field);
    const p = Math.round(Number(s) * 100);
    if (p < 1 || p > 50000) throw new v.ValidationError(`${label[0].toUpperCase() + label.slice(1)} must be between 1p and £500.`, field);
    return p;
  }
  function tiers(list, field, label, minAllowed) {
    if (list === undefined || list === null || list === '') return [];
    if (!Array.isArray(list)) throw new v.ValidationError(`${label} must be a list of steps.`, field);
    const out = list.filter(t => t && (String(t.min ?? '') !== '' || String(t.percent ?? '') !== '')).map(t => ({
      min: intIn(t.min, { field, label: `${label}: "from" amount`, min: minAllowed, max: 100000, optional: false }),
      percent: intIn(t.percent, { field, label: `${label}: % off`, min: 1, max: 90, optional: false })
    })).sort((a, b) => a.min - b.min);
    if (out.length > 4) throw new v.ValidationError(`${label}: use up to 4 steps.`, field);
    for (let i = 1; i < out.length; i++) {
      if (out[i].min === out[i - 1].min) throw new v.ValidationError(`${label}: each step needs a different amount.`, field);
      if (out[i].percent <= out[i - 1].percent) throw new v.ValidationError(`${label}: bigger amounts should give a bigger % off.`, field);
    }
    return out;
  }
  /** Up to three time stages; earlier stages must give a bigger % off and end before the event starts. */
  function timeTiers(list, e) {
    if (!Array.isArray(list)) return [];
    const names = ['Early bird', 'Mid bird', 'Late bird'];
    const start = `${e.event_date}T${e.event_time}`;
    const out = list.filter(t => t && (String(t.until ?? '').trim() || String(t.percent ?? '').trim())).map((t, i) => {
      const until = String(t.until || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(until)) throw new v.ValidationError(`${String(t.name || names[i]).trim() || names[i]}: choose when it ends.`, 'time_tiers');
      if (until > start) throw new v.ValidationError(`${String(t.name || names[i]).trim() || names[i]} must end before the event starts.`, 'time_tiers');
      return {
        name: (v.text(t.name, { field: 'time_tiers', label: 'Stage name', max: 30 }) || names[i]),
        until, percent: intIn(t.percent, { field: 'time_tiers', label: `${String(t.name || names[i]).trim() || names[i]}: % off`, min: 1, max: 90, optional: false })
      };
    }).sort((a, b) => a.until.localeCompare(b.until));
    if (out.length > 3) throw new v.ValidationError('Use up to 3 time stages.', 'time_tiers');
    for (let i = 1; i < out.length; i++) {
      if (out[i].until === out[i - 1].until) throw new v.ValidationError('Each time stage needs a different end time.', 'time_tiers');
      if (out[i].percent >= out[i - 1].percent) throw new v.ValidationError(`${out[i - 1].name} should give a bigger % off than ${out[i].name}, so ordering early pays.`, 'time_tiers');
    }
    return out;
  }

  app.put('/api/events/:id/product', requireAuth, requireRole('organizer'), (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    const e = eventStmt.get(id);
    if (!e) throw new HttpError(404, 'Event not found.');
    if (e.owner_id !== req.user.id) throw new HttpError(403, 'You can only change your own events.');
    const b = req.body || {};
    const name = v.text(b.name, { field: 'product_name', label: 'Product name', min: 2, max: 80, required: true });
    const details = v.text(b.details, { field: 'product_details', label: 'Product details', max: 2000 });
    const unitLabel = v.text(b.unit_label, { field: 'unit_label', label: 'Unit name', max: 30 }) || 'item';
    const images = (Array.isArray(b.images) ? b.images : [b.images]).filter(Boolean).slice(0, 4)
      .map(u => (/^\/images\/[a-z0-9-]+\.(svg|png|jpg|webp)$/.test(String(u)) ? String(u) : v.imageUrl(u)));
    const unit = money(b.unit_price, 'unit_price', 'the price');
    const time = timeTiers(b.time_tiers, e);
    const qtyTiers = tiers(b.qty_tiers, 'qty_tiers', 'Quantity discount', 2);
    const mode = ['group', 'members', 'none'].includes(b.community_mode) ? b.community_mode : 'group';
    const volumeTiers = mode === 'group' ? tiers(b.volume_tiers, 'volume_tiers', 'Together we save', 2) : [];
    const memberPercent = mode === 'members' ? intIn(b.member_percent, { field: 'member_percent', label: "Members' reward", min: 1, max: 50, optional: false }) : null;
    const rewardAs = b.reward_as === 'credits' ? 'credits' : 'price';
    const stock = intIn(b.stock, { field: 'stock', label: 'Total available', min: 1, max: 100000 });
    const maxPer = intIn(b.max_per_person, { field: 'max_per_person', label: 'Maximum per person', min: 1, max: 1000 });
    const cost = b.cost_price === undefined || b.cost_price === null || String(b.cost_price).trim() === '' ? null : (String(b.cost_price).trim() === '0' ? 0 : money(b.cost_price, 'cost_price', 'your cost'));
    const sold = db.prepare("SELECT COALESCE(SUM(quantity), 0) AS n FROM product_orders WHERE event_id = ? AND status IN ('reserved', 'collected')").get(id).n;
    if (stock != null && stock < sold) throw new v.ValidationError(`Total available cannot be lower than the ${sold} already ordered.`, 'stock');

    db.transaction(() => {
      db.prepare(`INSERT INTO event_products(event_id, name, details, images, unit_label, unit_pence, time_tiers, qty_tiers, volume_tiers, community_mode, member_percent, reward_as, stock, max_per_person, cost_pence, created_at, updated_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        ON CONFLICT(event_id) DO UPDATE SET name = excluded.name, details = excluded.details, images = excluded.images, unit_label = excluded.unit_label,
          unit_pence = excluded.unit_pence, time_tiers = excluded.time_tiers, qty_tiers = excluded.qty_tiers, volume_tiers = excluded.volume_tiers,
          community_mode = excluded.community_mode, member_percent = excluded.member_percent, reward_as = excluded.reward_as,
          stock = excluded.stock, max_per_person = excluded.max_per_person, cost_pence = excluded.cost_pence, updated_at = excluded.updated_at`)
        .run(id, name, details, JSON.stringify(images), unitLabel, unit, JSON.stringify(time), JSON.stringify(qtyTiers), JSON.stringify(volumeTiers), mode, memberPercent, rewardAs, stock, maxPer, cost);
      // A product event has no tickets: price_pence 0, capacity = stock, and the event photo is the product photo.
      db.prepare("UPDATE events SET sale_mode = 'product', price_pence = 0, early_price_pence = NULL, early_until = NULL, early_limit = NULL, capacity = NULL, image_url = COALESCE(NULLIF(?, ''), image_url) WHERE id = ?")
        .run(images[0] || '', id);
    })();
    const p = productOf(id);
    res.json({ product: p, stats: stats(p), message: 'Product saved.' });
  });

  /** Small product summary for event cards and the event page (null for ticket events). */
  return function productSummary(eventId) {
    const p = productOf(eventId);
    if (!p) return null;
    const st = stats(p);
    const stage = currentStage(p);
    const one = quoteNew(p, 1, st.sold);
    return {
      name: p.name, image: p.images[0] || '', unit_label: p.unit_label, unit_pence: p.unit_pence,
      now_pence: one.unit_pence, credits_pence: one.credits_pence, reward_as: p.reward_as, community_mode: p.community_mode, member_percent: p.member_percent,
      stage: stage ? { name: stage.name, percent: stage.percent, until: stage.until } : null, early_open: !!stage,
      sold: st.sold, buyers: st.buyers, left: st.left, sold_out: st.sold_out, volume_percent: st.volume_percent, next_volume: st.next_volume
    };
  };
};
