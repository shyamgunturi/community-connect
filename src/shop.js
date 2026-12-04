'use strict';
/**
 * One-product events ("Community e-Shop").
 *
 * An organizer runs an event around ONE product (chocolates, race medals, gift bags...).
 * A participant chooses how many they want and gets ONE QR code for the whole order.
 * At the event the organizer scans it, sees "Priya - 3 chocolates", hands them over and marks it collected.
 *
 * Three discounts stack:
 *   1. Early bird  - order before a date and the base price is lower (locked in when you first order).
 *   2. Quantity    - the more YOU buy, the bigger your % off.
 *   3. Volume      - the more EVERYONE buys together, the bigger the % off for everyone (also earlier buyers).
 * unit price = base x (1 - quantity%) x (1 - volume%), rounded to the penny.
 *
 * Orders are reservations: the price shown can still drop until the event, and people pay when they collect.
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

  const parseJson = (s, fallback) => { try { const x = JSON.parse(s || ''); return Array.isArray(x) ? x : fallback; } catch { return fallback; } };
  const nowLocal = () => `${today()}T${now()}`;
  const best = (tiers, n) => tiers.filter(t => n >= t.min).reduce((a, t) => (t.percent > a ? t.percent : a), 0);

  function productOf(eventId) {
    const p = productStmt.get(eventId);
    if (!p) return null;
    return {
      event_id: p.event_id, name: p.name, details: p.details || '', images: parseJson(p.images, []),
      unit_pence: p.unit_pence, early_pence: p.early_pence ?? null, early_until: p.early_until || null,
      qty_tiers: parseJson(p.qty_tiers, []).sort((a, b) => a.min - b.min),
      volume_tiers: parseJson(p.volume_tiers, []).sort((a, b) => a.min - b.min),
      stock: p.stock ?? null, max_per_person: p.max_per_person ?? null, unit_label: p.unit_label || 'item'
    };
  }
  const earlyOpen = p => p.early_pence != null && !!p.early_until && nowLocal() <= p.early_until;

  /** The price for `qty` items when everyone else together has `others` items, with or without the early-bird base. */
  function quote(p, qty, others, early) {
    const base = early && p.early_pence != null ? p.early_pence : p.unit_pence;
    const qtyPercent = best(p.qty_tiers, qty);
    const volumePercent = best(p.volume_tiers, others + qty);
    const unit = Math.round(base * (100 - qtyPercent) / 100 * (100 - volumePercent) / 100);
    return {
      quantity: qty, early, base_pence: base, qty_percent: qtyPercent, volume_percent: volumePercent,
      unit_pence: unit, total_pence: unit * qty, full_price_pence: p.unit_pence * qty, saving_pence: p.unit_pence * qty - unit * qty
    };
  }

  function stats(p) {
    const { sold, buyers } = soldStmt.get(p.event_id);
    const current = best(p.volume_tiers, sold);
    const nextTier = p.volume_tiers.find(t => t.min > sold) || null;
    return {
      sold, buyers, stock: p.stock, left: p.stock != null ? Math.max(0, p.stock - sold) : null, sold_out: p.stock != null && sold >= p.stock,
      volume_percent: current,
      next_volume: nextTier ? { min: nextTier.min, percent: nextTier.percent, remaining: nextTier.min - sold } : null
    };
  }

  function shapeOrder(o, p, st, extra = {}) {
    const q = o.status === 'collected' && o.amount_pence != null
      ? { quantity: o.quantity, early: !!o.early, unit_pence: Math.round(o.amount_pence / o.quantity), total_pence: o.amount_pence, full_price_pence: p.unit_pence * o.quantity, saving_pence: p.unit_pence * o.quantity - o.amount_pence, final: true }
      : quote(p, o.quantity, st.sold - o.quantity, !!o.early);
    return {
      id: o.id, code: o.code, status: o.status, quantity: o.quantity, early: !!o.early,
      created_at: o.created_at, updated_at: o.updated_at, collected_at: o.collected_at || null, ...q, ...extra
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

  // ---------- public: the product, live sales and (if logged in) my order ----------
  app.get('/api/events/:id/product', optionalAuth, (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    const { e, p } = loadShopEvent(id);
    const uid = req.user?.id;
    if (e.status !== 'published' && e.status !== 'cancelled' && e.owner_id !== uid) throw new HttpError(404, 'Event not found.');
    const st = stats(p);
    const mine = uid ? myOrderStmt.get(id, uid) : null;
    const want = Math.max(1, Math.min(1000, parseInt(req.query.qty, 10) || mine?.quantity || 1));
    const others = st.sold - (mine?.quantity || 0);
    res.json({
      product: p, stats: st, early_open: earlyOpen(p), is_past: isPast(e), is_owner: uid === e.owner_id,
      my_order: mine ? shapeOrder(mine, p, st) : null,
      quote: quote(p, want, others, mine ? !!mine.early : earlyOpen(p))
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
        db.prepare(`INSERT INTO product_orders(event_id, user_id, quantity, code, early, status, created_at, updated_at)
          VALUES(?, ?, ?, ?, ?, 'reserved', datetime('now'), datetime('now'))`).run(id, req.user.id, qty, `ord-${crypto.randomBytes(8).toString('hex')}`, earlyOpen(p) ? 1 : 0);
        db.prepare("INSERT OR IGNORE INTO memberships(user_id, community_id, joined_at) VALUES(?, ?, datetime('now'))").run(req.user.id, e.community_id);
      }
      const after = stats(p);
      return { before, after, created: !mine };
    })();

    // A new group discount unlocked: tell everyone who has ordered - their price just dropped too.
    let unlocked = null;
    if (result.after.volume_percent > result.before.volume_percent) {
      unlocked = { percent: result.after.volume_percent, sold: result.after.sold };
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

  // ---------- organizer: scan an order QR and hand over the items ----------
  function orderByCode(code, user) {
    const c = String(code || '').trim().toLowerCase();
    if (!/^ord-[a-f0-9]{16}$/.test(c)) throw new HttpError(404, 'This QR code is not a Community Connect order.', { code: 'INVALID_ORDER' });
    const o = db.prepare(`SELECT o.*, u.name AS holder_name, e.name AS event_name, e.event_date, e.event_time, e.venue, c.owner_id, cb.name AS collected_by_name
      FROM product_orders o JOIN users u ON u.id = o.user_id JOIN events e ON e.id = o.event_id JOIN communities c ON c.id = e.community_id
      LEFT JOIN users cb ON cb.id = o.collected_by WHERE o.code = ?`).get(c);
    if (!o || o.status === 'cancelled') throw new HttpError(404, 'Order not found. It may have been cancelled.', { code: 'INVALID_ORDER' });
    if (o.owner_id !== user.id) throw new HttpError(403, 'This order is for an event run by another organizer.', { code: 'NOT_YOUR_EVENT' });
    const p = productOf(o.event_id);
    const st = stats(p);
    const collected = db.prepare("SELECT COUNT(*) AS orders, COALESCE(SUM(quantity), 0) AS items FROM product_orders WHERE event_id = ? AND status = 'collected'").get(o.event_id);
    return {
      o, p, st,
      order: shapeOrder(o, p, st, {
        holder_name: o.holder_name, event_id: o.event_id, event_name: o.event_name, event_date: o.event_date, event_time: o.event_time, venue: o.venue,
        product_name: p.name, product_image: p.images[0] || '', unit_label: p.unit_label, collected_by: o.collected_by_name || null
      }),
      totals: { orders: st.buyers, items: st.sold, collected_orders: collected.orders, collected_items: collected.items }
    };
  }
  app.get('/api/orders/:code', requireAuth, requireRole('organizer'), (req, res) => {
    const { order, totals } = orderByCode(req.params.code, req.user);
    res.json({ order, totals });
  });
  app.post('/api/orders/:code/collect', requireAuth, requireRole('organizer'), (req, res) => {
    const first = orderByCode(req.params.code, req.user);
    if (first.o.status === 'collected') return res.json({ already: true, order: first.order, totals: first.totals, message: `${first.o.holder_name} has already collected this order.` });
    // Lock the final price at the moment of collection (this is what they pay).
    db.prepare("UPDATE product_orders SET status = 'collected', amount_pence = ?, collected_at = datetime('now'), collected_by = ?, updated_at = datetime('now') WHERE id = ?")
      .run(first.order.total_pence, req.user.id, first.o.id);
    notify(first.o.user_id, 'order_collected', `Collected: ${first.o.quantity} × ${first.p.name}`, 'Enjoy! Thanks for taking part.', `/event.html?id=${first.o.event_id}`);
    const after = orderByCode(req.params.code, req.user);
    res.json({ already: false, order: after.order, totals: after.totals, message: `Give ${first.o.holder_name} ${first.o.quantity} × ${first.p.name}.` });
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
        expected_pence: orders.reduce((a, o) => a + o.total_pence, 0)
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
  function money(value, field, label, optional) {
    if ((value === undefined || value === null || value === '') && optional) return null;
    const s = String(value ?? '').trim().replace(/^£/, '');
    if (!/^\d{1,4}(\.\d{1,2})?$/.test(s)) throw new v.ValidationError(`Enter ${label} in pounds, e.g. 2 or 1.50.`, field);
    const p = Math.round(Number(s) * 100);
    if (p < 1 || p > 50000) throw new v.ValidationError(`${label[0].toUpperCase() + label.slice(1)} must be between 1p and £500.`, field);
    return p;
  }
  function tiers(list, field, label, minAllowed) {
    if (list === undefined || list === null || list === '') return [];
    if (!Array.isArray(list)) throw new v.ValidationError(`${label} must be a list of steps.`, field);
    const out = list.filter(t => t && (t.min !== '' || t.percent !== '')).map(t => ({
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

  app.put('/api/events/:id/product', requireAuth, requireRole('organizer'), (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    const e = eventStmt.get(id);
    if (!e) throw new HttpError(404, 'Event not found.');
    if (e.owner_id !== req.user.id) throw new HttpError(403, 'You can only change your own events.');
    const b = req.body || {};
    const name = v.text(b.name, { field: 'product_name', label: 'Product name', min: 2, max: 80, required: true });
    const details = v.text(b.details, { field: 'product_details', label: 'Product details', max: 2000 });
    const unitLabel = v.text(b.unit_label, { field: 'unit_label', label: 'Unit name', max: 30 }) || 'item';
    const images = (Array.isArray(b.images) ? b.images : [b.images]).filter(Boolean).slice(0, 4).map(u => (/^\/images\/[a-z0-9-]+\.(svg|png|jpg|webp)$/.test(String(u)) ? String(u) : v.imageUrl(u)));
    const unit = money(b.unit_price, 'unit_price', 'the price', false);
    const early = money(b.early_price, 'early_price', 'the early-bird price', true);
    let earlyUntil = null;
    if (early != null) {
      if (early >= unit) throw new v.ValidationError('The early-bird price must be lower than the normal price.', 'early_price');
      earlyUntil = String(b.early_until || '').trim();
      // Forgot the end date? Use the end of the day before the event, so the organizer doesn't get stuck.
      if (!earlyUntil) {
        const d = new Date(`${e.event_date}T12:00:00`); d.setDate(d.getDate() - 1);
        const dayBefore = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        earlyUntil = dayBefore >= today() ? `${dayBefore}T23:59` : `${e.event_date}T${e.event_time}`;
      }
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(earlyUntil)) throw new v.ValidationError('Choose when the early-bird price ends.', 'early_until');
      if (earlyUntil > `${e.event_date}T${e.event_time}`) throw new v.ValidationError('The early-bird price must end before the event starts.', 'early_until');
    }
    const qtyTiers = tiers(b.qty_tiers, 'qty_tiers', 'Quantity discount', 2);
    const volumeTiers = tiers(b.volume_tiers, 'volume_tiers', 'Group discount', 2);
    const stock = intIn(b.stock, { field: 'stock', label: 'Total available', min: 1, max: 100000 });
    const maxPer = intIn(b.max_per_person, { field: 'max_per_person', label: 'Maximum per person', min: 1, max: 1000 });
    const sold = db.prepare("SELECT COALESCE(SUM(quantity), 0) AS n FROM product_orders WHERE event_id = ? AND status IN ('reserved', 'collected')").get(id).n;
    if (stock != null && stock < sold) throw new v.ValidationError(`Total available cannot be lower than the ${sold} already ordered.`, 'stock');

    db.transaction(() => {
      db.prepare(`INSERT INTO event_products(event_id, name, details, images, unit_label, unit_pence, early_pence, early_until, qty_tiers, volume_tiers, stock, max_per_person, created_at, updated_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        ON CONFLICT(event_id) DO UPDATE SET name = excluded.name, details = excluded.details, images = excluded.images, unit_label = excluded.unit_label,
          unit_pence = excluded.unit_pence, early_pence = excluded.early_pence, early_until = excluded.early_until, qty_tiers = excluded.qty_tiers,
          volume_tiers = excluded.volume_tiers, stock = excluded.stock, max_per_person = excluded.max_per_person, updated_at = excluded.updated_at`)
        .run(id, name, details, JSON.stringify(images), unitLabel, unit, early, earlyUntil, JSON.stringify(qtyTiers), JSON.stringify(volumeTiers), stock, maxPer);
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
    const early = earlyOpen(p);
    const from = quote(p, Math.max(1, ...p.qty_tiers.map(t => t.min), 1), st.sold, early).unit_pence;
    return {
      name: p.name, image: p.images[0] || '', unit_label: p.unit_label, unit_pence: p.unit_pence,
      now_pence: quote(p, 1, st.sold, early).unit_pence, from_pence: from, early_open: early,
      sold: st.sold, buyers: st.buyers, left: st.left, sold_out: st.sold_out, volume_percent: st.volume_percent, next_volume: st.next_volume
    };
  };
};
