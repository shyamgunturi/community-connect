'use strict';
/**
 * One kind of event: every event sells ONE item — a ticket ("place"), or a product (chocolates, medals, gift bags).
 * A participant chooses how many they want (tickets are usually 1 per person) and gets ONE QR code for the order.
 * At the event the organizer scans it, sees "Priya - 3 boxes" or "Priya - 1 ticket", and marks it collected.
 *
 * Paying — the organizer chooses per event:
 *   "online"     pay by card when ordering (default). The platform's commission is taken automatically,
 *                and the takings are paid out to the organizer after the event (admin → Organizer payouts).
 *   "collection" pay at the event (e.g. cash). The commission on those sales is deducted from the organizer's next payout.
 * Every paid order is also recorded as a sale in event_registrations (ticket_type 'product'), so commission,
 * payouts, the admin dashboard and organizer analytics include products and tickets alike.
 *
 * Discounts (they add up):
 *   1. Timeline  - up to three time stages (Early bird → Mid bird → Late bird → normal price). Your stage is locked in.
 *   2. Quantity  - the more YOU buy, the bigger your % off.
 *   3. Community - the organizer picks ONE:
 *        "group"   Together we save: the more EVERYONE orders, the bigger the % off for everyone. A milestone can be
 *                  crossed after you've paid; card payments can't be partly refunded, so the difference comes back as
 *                  Community Credits. That way first and last buyers end up with exactly the same discount.
 *        "members" Members' reward: every member earns the same % back as credits on every order.
 * Time and quantity discounts come straight off the price. Credits are only used for the two community rewards above,
 * belong to one community, and can be spent on later orders or tickets there.
 */
const crypto = require('crypto');

module.exports = function registerShop(app, ctx) {
  const { db, v, HttpError, requireAuth, optionalAuth, requireRole, notify, today, now, config, wrap, siteUrl, stripeRequest } = ctx;
  const FEE = () => config.platformFeePercent;
  const HOLD = () => Math.max(5, config.payments.holdMinutes || 30);
  const LIVE = "('pending', 'reserved', 'paid', 'collected')";
  const fmt = p => `£${(p / 100).toFixed(2)}`;

  // ---------- reading ----------
  const productStmt = db.prepare('SELECT * FROM event_products WHERE event_id = ?');
  const eventStmt = db.prepare(`SELECT e.*, c.owner_id, c.name AS community_name, c.id AS cid, u.name AS organizer_name,
      (SELECT su.suspended_at FROM users su WHERE su.id = c.owner_id) AS owner_suspended_at
    FROM events e JOIN communities c ON c.id = e.community_id JOIN users u ON u.id = c.owner_id WHERE e.id = ?`);
  const soldStmt = db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS sold, COUNT(*) AS buyers FROM product_orders WHERE event_id = ? AND status IN ${LIVE}`);
  const myOrderStmt = db.prepare(`SELECT * FROM product_orders WHERE event_id = ? AND user_id = ? AND status IN ${LIVE}`);
  const balanceStmt = db.prepare('SELECT COALESCE(SUM(amount_pence), 0) AS b FROM credits WHERE user_id = ? AND community_id = ?');
  const balance = (uid, cid) => (uid ? balanceStmt.get(uid, cid).b : 0);
  const addCredit = (uid, cid, pence, reason, eventId, orderId) => db.prepare("INSERT INTO credits(user_id, community_id, amount_pence, reason, event_id, order_id, created_at) VALUES(?, ?, ?, ?, ?, ?, datetime('now'))")
    .run(uid, cid, pence, reason, eventId, orderId);

  /** Unfinished card payments hold stock for a while, then the order is released. */
  const releasePending = () => db.prepare("UPDATE product_orders SET status = 'cancelled', updated_at = datetime('now') WHERE status = 'pending' AND updated_at < datetime('now', ?)")
    .run(`-${HOLD()} minutes`);

  const parseJson = (s, fallback) => { try { const x = JSON.parse(s || ''); return Array.isArray(x) ? x : fallback; } catch { return fallback; } };
  const nowLocal = () => `${today()}T${now()}`;
  const best = (tiers, n) => tiers.filter(t => n >= t.min).reduce((a, t) => (t.percent > a ? t.percent : a), 0);

  function productOf(eventId) {
    const p = productStmt.get(eventId);
    if (!p) return null;
    return {
      event_id: p.event_id, name: p.name, details: p.details || '', images: parseJson(p.images, []),
      unit_pence: p.unit_pence, unit_label: p.unit_label || 'item', is_ticket: /^(ticket|place)s?$/i.test(p.unit_label || ''),
      time_tiers: parseJson(p.time_tiers, []).sort((a, b) => a.until.localeCompare(b.until)),
      qty_tiers: parseJson(p.qty_tiers, []).sort((a, b) => a.min - b.min),
      community_mode: p.community_mode || 'group',
      volume_tiers: parseJson(p.volume_tiers, []).sort((a, b) => a.min - b.min),
      // Community discount for everyone, from the first order (stored in the old member_percent column); milestones then give more.
      community_percent: (p.community_mode || 'group') === 'group' ? (p.member_percent || 0) : 0,
      member_percent: 0,
      payment_mode: p.payment_mode === 'collection' ? 'collection' : 'online',
      stock: p.stock ?? null, max_per_person: p.max_per_person ?? null, cost_pence: p.cost_pence ?? null,
      fee_percent: FEE()
    };
  }
  /** The time stage running right now, or null when only the normal price is left. */
  const currentStage = p => p.time_tiers.find(t => nowLocal() <= t.until) || null;

  /** Price for `qty` items when everyone else has `others` items. Members' reward is extra, as credits. */
  function quote(p, qty, others, timePercent, stageName, promoPercent = 0) {
    const qtyPercent = best(p.qty_tiers, qty);
    const groupPercent = p.community_mode === 'group' ? Math.max(p.community_percent || 0, best(p.volume_tiers, others + qty)) : 0;
    const full = p.unit_pence * qty;
    const unit = Math.round(p.unit_pence * (100 - timePercent) / 100 * (100 - qtyPercent) / 100 * (100 - groupPercent) / 100 * (100 - promoPercent) / 100);
    const total = unit * qty;
    const memberPercent = 0;
    const credits = Math.round(total * memberPercent / 100);
    return {
      quantity: qty, time_percent: timePercent, time_stage: stageName || null, qty_percent: qtyPercent, group_percent: groupPercent,
      volume_percent: groupPercent, member_percent: memberPercent, promo_percent: promoPercent, unit_pence: unit, total_pence: total, full_price_pence: full,
      saving_pence: full - total, credits_pence: credits, value_pence: full - total + credits
    };
  }
  const quoteNew = (p, qty, others) => { const st = currentStage(p); return quote(p, qty, others, st ? st.percent : 0, st ? st.name : null); };

  function stats(p) {
    const { sold, buyers } = soldStmt.get(p.event_id);
    const group = p.community_mode === 'group';
    const current = group ? Math.max(p.community_percent || 0, best(p.volume_tiers, sold)) : 0;
    const nextTier = group ? p.volume_tiers.find(t => t.min > sold) || null : null;
    return {
      sold, buyers, stock: p.stock, left: p.stock != null ? Math.max(0, p.stock - sold) : null, sold_out: p.stock != null && sold >= p.stock,
      volume_percent: current, community_percent: group ? (p.community_percent || 0) : 0,
      next_volume: nextTier ? { min: nextTier.min, percent: nextTier.percent, remaining: nextTier.min - sold } : null
    };
  }

  /** Paid and collected orders have a locked price; reserved (pay at the event) and pending ones follow the live price. */
  const locked = o => (o.status === 'paid' || o.status === 'collected') && o.amount_pence != null;
  function shapeOrder(o, p, st, extra = {}) {
    const live = quote(p, o.quantity, st.sold - o.quantity, o.time_percent || 0, o.time_stage, o.promo_percent || 0);
    const q = locked(o)
      ? { ...live, total_pence: o.amount_pence, unit_pence: Math.round(o.amount_pence / o.quantity), saving_pence: p.unit_pence * o.quantity - o.amount_pence,
        credits_pence: o.status === 'collected' ? o.credits_earned_pence : live.credits_pence, final: true }
      : live;
    return {
      id: o.id, code: o.code, status: o.status, quantity: o.quantity, early: !!o.time_percent, stage: o.time_stage || null,
      paid_online: !!o.paid_online, payment_ref: o.status === 'pending' ? o.payment_ref : undefined, paid_at: o.paid_at || null,
      created_at: o.created_at, updated_at: o.updated_at, collected_at: o.collected_at || null,
      credits_used_pence: o.credits_used_pence || 0, credits_earned_pence: o.credits_earned_pence || 0, topup_pence: o.topup_pence || 0, promo_code: o.promo_code || null,
      cash_due_pence: o.status === 'reserved' ? q.total_pence : 0, ...q, ...extra
    };
  }

  function loadShopEvent(id) {
    releasePending();
    const e = eventStmt.get(id);
    if (!e) throw new HttpError(404, 'Event not found.');
    if (e.sale_mode !== 'product') throw new HttpError(400, 'This event uses the old ticket booking.', { code: 'NOT_A_PRODUCT_EVENT' });
    const p = productOf(id);
    if (!p) throw new HttpError(404, 'This event has nothing to order yet.');
    return { e, p };
  }
  // Orders stay open until the event ENDS, so people can still order during it (e.g. a live class demo).
  const isPast = e => e.event_date < today() || (e.event_date === today() && (e.end_time || e.event_time) <= now());

  /**
   * Records the sale in event_registrations so the platform's commission, payouts and analytics include it.
   * Card payments: the platform holds the money and pays the organizer (net = amount − fee) after the event.
   * Paid at the event: the organizer already has the money, so they owe the fee (net = −fee, taken off their payout).
   */
  function recordSale(o, p, amount, how) {
    const list = p.unit_pence * o.quantity;
    const fee = Math.round(amount * FEE() / 100);
    const free = amount === 0;
    db.prepare('DELETE FROM event_registrations WHERE user_id = ? AND event_id = ?').run(o.user_id, o.event_id);
    // ticket_type: which price they got (shows in the organizer's "sales by type" chart).
    const type = o.time_percent ? 'early_bird' : 'standard';
    db.prepare(`INSERT INTO event_registrations(user_id, event_id, registered_at, amount_pence, ticket_type, list_price_pence, payment_status, payment_ref, paid_at,
        fee_percent, platform_fee_pence, organizer_net_pence, promo_code)
      VALUES(?, ?, datetime('now'), ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?)`)
      .run(o.user_id, o.event_id, amount, type, list, free ? 'free' : 'paid', `${how}:${o.code}`, free ? 0 : FEE(),
        free ? 0 : fee, free ? 0 : (how === 'cash' ? -fee : amount - fee), o.promo_code || null);
  }

  /** Promo codes: the organizer's codes for this event (same codes and limits as before), applied on top of the other discounts. */
  function promoFor(eventId, input, userId) {
    const code = String(input || '').trim().toUpperCase();
    if (!code) return null;
    const row = db.prepare('SELECT * FROM event_promo_codes WHERE event_id = ? AND code = ?').get(eventId, code);
    if (!row) throw new v.ValidationError("That promo code isn't valid for this event.", 'promo_code');
    const used = db.prepare(`SELECT COUNT(*) AS n FROM product_orders WHERE event_id = ? AND promo_code = ? AND status IN ${LIVE} AND user_id <> ?`).get(eventId, row.code, userId ?? -1).n;
    if (row.max_uses && used >= row.max_uses) throw new v.ValidationError('This promo code has been fully used.', 'promo_code');
    return { code: row.code, percent: row.percent_off };
  }
  app.get('/api/events/:id/promo', optionalAuth, (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    loadShopEvent(id);
    const promo = promoFor(id, req.query.code, req.user?.id);
    if (!promo) throw new v.ValidationError('Enter a promo code.', 'promo_code');
    res.json({ promo, message: `${promo.code} applied: ${promo.percent}% off.` });
  });

  // ---------- public: the item, live sales and (if logged in) my order and credits ----------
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
      product: p, stats: st, current_stage: currentStage(p), now: nowLocal(), event_start: `${e.event_date}T${e.event_time}`,
      is_past: isPast(e), is_owner: uid === e.owner_id, payment_mode: config.payments.mode,
      my_order: mine ? shapeOrder(mine, p, st) : null,
      my_credits_pence: req.user?.role === 'participant' ? balance(uid, e.community_id) : null,
      quote: mine ? quote(p, want, others, mine.time_percent || 0, mine.time_stage) : quoteNew(p, want, others)
    });
  });

  // ---------- participant: place or change my order (one order per person per event) ----------
  app.put('/api/events/:id/order', requireAuth, requireRole('participant'), wrap(async (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    const { e, p } = loadShopEvent(id);
    if (e.status !== 'published') throw new HttpError(400, 'This event is not taking orders.');
    if (e.hidden_at || e.owner_suspended_at) throw new HttpError(400, 'This event is under review and is not taking orders right now.', { code: 'UNDER_REVIEW' });
    if (isPast(e)) throw new HttpError(400, 'Orders have closed because the event has ended.');
    const qty = Number(req.body?.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 1000) throw new v.ValidationError('Choose how many you want (1 or more).', 'quantity');
    if (p.max_per_person && qty > p.max_per_person) throw new v.ValidationError(`You can order up to ${p.max_per_person} per person.`, 'quantity');
    const useCredits = req.body?.use_credits !== false;
    const promo = promoFor(id, req.body?.promo_code, req.user.id);

    const result = db.transaction(() => {
      const before = stats(p);
      const mine = myOrderStmt.get(id, req.user.id);
      if (mine && (mine.status === 'paid' || mine.status === 'collected')) {
        throw new HttpError(400, mine.status === 'collected' ? 'You have already collected this order.' : "You've already paid for this order. To change it, please contact the organizer.", { code: 'ORDER_PAID' });
      }
      const others = before.sold - (mine?.quantity || 0);
      if (p.stock != null && others + qty > p.stock) {
        const left = Math.max(0, p.stock - others);
        throw new v.ValidationError(left ? `Only ${left} left. Choose ${left} or fewer.` : 'Sorry, this has sold out.', 'quantity');
      }
      const stage = mine ? { percent: mine.time_percent, name: mine.time_stage } : currentStage(p);
      const promoPct = promo ? promo.percent : (mine?.promo_percent || 0);
      const promoCode = promo ? promo.code : (mine?.promo_code || null);
      const q = quote(p, qty, others, stage ? stage.percent : 0, stage ? stage.name : null, promoPct);
      const online = p.payment_mode === 'online' && q.total_pence > 0;
      const credits = online && useCredits ? Math.min(balance(req.user.id, e.community_id), q.total_pence) : 0;
      const status = q.total_pence === 0 ? 'paid' : online ? 'pending' : 'reserved';
      const ref = online ? `demo_o_${crypto.randomBytes(10).toString('hex')}` : null;
      if (mine) {
        db.prepare(`UPDATE product_orders SET quantity = ?, status = ?, payment_ref = ?, amount_pence = ?, credits_used_pence = ?, promo_code = ?, promo_percent = ?, updated_at = datetime('now') WHERE id = ?`)
          .run(qty, status, ref, status === 'paid' ? 0 : online ? q.total_pence : null, credits, promoCode, promoPct, mine.id);
      } else {
        db.prepare(`INSERT INTO product_orders(event_id, user_id, quantity, code, early, time_percent, time_stage, status, payment_ref, amount_pence, credits_used_pence, promo_code, promo_percent, created_at, updated_at)
          VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`)
          .run(id, req.user.id, qty, `ord-${crypto.randomBytes(8).toString('hex')}`, stage ? 1 : 0, stage ? stage.percent : 0, stage ? stage.name : null,
            status, ref, status === 'paid' ? 0 : online ? q.total_pence : null, credits, promoCode, promoPct);
        db.prepare("INSERT OR IGNORE INTO memberships(user_id, community_id, joined_at) VALUES(?, ?, datetime('now'))").run(req.user.id, e.community_id);
      }
      const order = myOrderStmt.get(id, req.user.id);
      if (status === 'paid') { db.prepare("UPDATE product_orders SET paid_at = datetime('now') WHERE id = ?").run(order.id); recordSale(order, p, 0, 'free'); }
      return { before, after: stats(p), created: !mine, order, online, credits, total: q.total_pence };
    })();

    const unlocked = groupUnlocked(e, p, result.before, result.after, req.user.id);
    const order = myOrderStmt.get(id, req.user.id);
    const base = { order: shapeOrder(order, p, result.after), stats: result.after, unlocked };
    if (!result.online) {
      return res.status(result.created ? 201 : 200).json({ ...base,
        message: order.status === 'paid' ? `You're in: ${qty} × ${p.name}.` : `${result.created ? 'Order placed' : 'Order updated'}: ${qty} × ${p.name}. You pay when you collect.` });
    }
    // Card payment: our built-in test checkout (demo) or Stripe Checkout.
    const due = result.total - result.credits;
    if (due === 0) { markPaid(order, `credits:${order.code}`); return res.status(201).json({ ...base, order: shapeOrder(myOrderStmt.get(id, req.user.id), p, stats(p)), message: `Paid with your Community Credits: ${qty} × ${p.name}.` }); }
    if (config.payments.mode === 'demo') return res.status(201).json({ ...base, checkout_url: `/checkout.html?order=${order.payment_ref}`, message: 'Almost done — pay to confirm your order.' });
    try {
      const session = await stripeRequest('POST', '/v1/checkout/sessions', {
        mode: 'payment', 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': config.payments.currency,
        'line_items[0][price_data][unit_amount]': String(due),
        'line_items[0][price_data][product_data][name]': `${qty} × ${p.name} — ${e.name}`.slice(0, 250),
        customer_email: req.user.email, 'metadata[order_ref]': order.payment_ref,
        expires_at: String(Math.floor(Date.now() / 1000) + Math.max(30, HOLD()) * 60),
        success_url: `${siteUrl(req)}/payment.html?order_session={CHECKOUT_SESSION_ID}`, cancel_url: `${siteUrl(req)}/event.html?id=${id}&payment=cancelled`
      });
      db.prepare('UPDATE product_orders SET payment_ref = ? WHERE id = ?').run(session.id, order.id);
      res.status(201).json({ ...base, checkout_url: session.url, message: 'Almost done — pay to confirm your order.' });
    } catch (err) {
      db.prepare("UPDATE product_orders SET status = 'cancelled' WHERE id = ?").run(order.id);
      throw err;
    }
  }));

  /** After a card payment (or credits covering it all): lock the price, spend credits, record the sale. */
  function markPaid(order, ref) {
    const { e, p } = { e: eventStmt.get(order.event_id), p: productOf(order.event_id) };
    db.transaction(() => {
      const used = Math.min(order.credits_used_pence || 0, balance(order.user_id, e.community_id));
      if (used) addCredit(order.user_id, e.community_id, -used, `Spent on ${order.quantity} × ${p.name}`, order.event_id, order.id);
      db.prepare("UPDATE product_orders SET status = 'paid', paid_online = 1, paid_at = datetime('now'), payment_ref = ?, credits_used_pence = ?, updated_at = datetime('now') WHERE id = ?")
        .run(ref, used, order.id);
      recordSale({ ...order, code: order.code }, p, order.amount_pence - used, 'card');
    })();
    notify(order.user_id, 'order_paid', `Paid: ${order.quantity} × ${p.name}`, 'Show your QR code at the event to collect.', `/event.html?id=${order.event_id}`);
  }
  function pendingOrder(ref, user) {
    releasePending();
    const o = db.prepare(`SELECT o.*, e.name AS event_name, e.event_date, e.event_time, e.venue, c.name AS community_name FROM product_orders o
      JOIN events e ON e.id = o.event_id JOIN communities c ON c.id = e.community_id WHERE o.payment_ref = ? AND o.user_id = ?`).get(String(ref || ''), user.id);
    if (!o || o.status === 'cancelled') throw new HttpError(404, 'This payment was not found or has expired. Please order again from the event page.', { code: 'PAYMENT_NOT_FOUND' });
    return o;
  }
  const paySummary = o => {
    const p = productOf(o.event_id);
    return {
      kind: 'order', ref: o.payment_ref, event_id: o.event_id, event_name: o.event_name, event_date: o.event_date, event_time: o.event_time, venue: o.venue,
      community_name: o.community_name, product_name: p.name, unit_label: p.unit_label, quantity: o.quantity, code: o.code,
      list_price_pence: p.unit_pence * o.quantity, total_pence: o.amount_pence, credits_used_pence: o.credits_used_pence || 0,
      amount_pence: (o.amount_pence || 0) - (o.credits_used_pence || 0), payment_status: o.status === 'pending' ? 'pending' : 'paid',
      expires_at: o.status === 'pending' ? new Date(new Date(`${o.updated_at.replace(' ', 'T')}Z`).getTime() + HOLD() * 60000).toISOString() : null
    };
  };
  app.get('/api/order-payments/:ref', requireAuth, requireRole('participant'), (req, res) => {
    res.json({ order: paySummary(pendingOrder(req.params.ref, req.user)), mode: config.payments.mode });
  });
  app.post('/api/order-payments/demo/:ref', requireAuth, requireRole('participant'), (req, res) => {
    if (config.payments.mode !== 'demo') throw new HttpError(400, 'Demo payments are switched off because real payments are configured.');
    const o = pendingOrder(req.params.ref, req.user);
    if (o.status !== 'pending') return res.json({ paid: true, order: paySummary(o), message: 'This order is already paid.' });
    const card = v.testCard(req.body || {});
    if (card.declined) throw new HttpError(402, 'Your card was declined. Try another card.', { code: 'CARD_DECLINED', field: 'card_number' });
    markPaid(o, `${o.payment_ref}_card${card.last4}`);
    res.json({ paid: true, order: paySummary(db.prepare(`SELECT o.*, e.name AS event_name, e.event_date, e.event_time, e.venue, c.name AS community_name FROM product_orders o
      JOIN events e ON e.id = o.event_id JOIN communities c ON c.id = e.community_id WHERE o.id = ?`).get(o.id)), message: 'Payment received. See you at the event!' });
  });
  app.post('/api/order-payments/stripe/confirm', requireAuth, requireRole('participant'), wrap(async (req, res) => {
    const sid = String(req.body?.session_id || '');
    const o = pendingOrder(sid, req.user);
    if (o.status === 'pending') {
      const s = await stripeRequest('GET', `/v1/checkout/sessions/${encodeURIComponent(sid)}`);
      if (s.payment_status !== 'paid') throw new HttpError(402, 'Stripe has not confirmed this payment yet.', { code: 'NOT_PAID' });
      markPaid(o, sid);
    }
    res.json({ paid: true, order: paySummary({ ...o, status: 'paid' }) });
  }));

  app.delete('/api/events/:id/order', requireAuth, requireRole('participant'), (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    loadShopEvent(id);
    const mine = myOrderStmt.get(id, req.user.id);
    if (!mine) throw new HttpError(404, 'You have no order for this event.');
    if (mine.status === 'collected') throw new HttpError(400, 'This order has already been collected.');
    if (mine.status === 'paid' && mine.amount_pence > 0) throw new HttpError(400, "Paid orders can't be cancelled online. Please contact the organizer about a refund.", { code: 'ORDER_PAID' });
    db.transaction(() => {
      db.prepare("UPDATE product_orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").run(mine.id);
      db.prepare('DELETE FROM event_registrations WHERE user_id = ? AND event_id = ?').run(req.user.id, id);
    })();
    res.json({ cancelled: true, message: 'Your order was cancelled.' });
  });

  // ---------- participant: all my orders (My tickets / My page) ----------
  app.get('/api/orders/mine', requireAuth, requireRole('participant'), (req, res) => {
    releasePending();
    const rows = db.prepare(`SELECT o.*, e.name AS event_name, e.event_date, e.event_time, e.venue, c.name AS community_name
      FROM product_orders o JOIN events e ON e.id = o.event_id JOIN communities c ON c.id = e.community_id
      WHERE o.user_id = ? AND o.status IN ${LIVE} ORDER BY e.event_date, e.event_time`).all(req.user.id);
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
   * Same group discount for everyone: when a "Together we save" step unlocks, everyone gets the bigger discount.
   * People paying at the event simply pay less. Anyone who has already paid gets the difference as Community Credits.
   */
  function groupUnlocked(e, p, before, after, byUser) {
    if (after.volume_percent <= before.volume_percent) return null;
    const unlocked = { percent: after.volume_percent, sold: after.sold };
    for (const o of db.prepare(`SELECT * FROM product_orders WHERE event_id = ? AND status IN ('paid', 'collected') AND amount_pence > 0`).all(p.event_id)) {
      const q = quote(p, o.quantity, after.sold - o.quantity, o.time_percent || 0, o.time_stage, o.promo_percent || 0);
      const diff = o.amount_pence - q.total_pence - (o.topup_pence || 0);
      if (diff <= 0) continue;
      db.prepare('UPDATE product_orders SET topup_pence = topup_pence + ? WHERE id = ?').run(diff, o.id);
      addCredit(o.user_id, e.community_id, diff, `Group discount top-up: ${p.name} (now ${after.volume_percent}% off for everyone)`, p.event_id, o.id);
      notify(o.user_id, 'credits', `${fmt(diff)} back: group discount reached`, `${after.sold} ordered, so everyone now gets ${after.volume_percent}% off ${p.name}. You'd already paid, so the difference is in your Community Credits.`, '/me.html#credits');
    }
    for (const b of db.prepare("SELECT user_id FROM product_orders WHERE event_id = ? AND status = 'reserved' AND user_id <> ?").all(p.event_id, byUser)) {
      notify(b.user_id, 'price_drop', `Price drop! ${p.name} is now ${after.volume_percent}% off for everyone`, `${after.sold} ordered together. You'll pay less when you collect.`, `/event.html?id=${p.event_id}`);
    }
    return unlocked;
  }

  // ---------- participant: one-glance summary for the header ----------
  app.get('/api/me/summary', requireAuth, requireRole('participant'), (req, res) => {
    releasePending();
    const uid = req.user.id;
    const one = (sql, ...a) => db.prepare(sql).get(...a);
    const pending = db.prepare(`SELECT o.* FROM product_orders o WHERE o.user_id = ? AND o.status IN ('reserved', 'paid')`).all(uid)
      .reduce((sum, o) => { const p = productOf(o.event_id); return p ? sum + shapeOrder(o, p, stats(p)).credits_pence : sum; }, 0);
    res.json({
      communities: one('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?', uid).n,
      tickets: one(`SELECT COUNT(*) AS n FROM event_registrations r JOIN events e ON e.id = r.event_id
        WHERE r.user_id = ? AND r.payment_status IN ('free', 'paid') AND e.sale_mode <> 'product' AND e.status = 'published' AND (e.event_date > ? OR (e.event_date = ? AND e.event_time > ?))`, uid, today(), today(), now()).n
        + one(`SELECT COUNT(*) AS n FROM product_orders o JOIN events e ON e.id = o.event_id JOIN event_products p ON p.event_id = e.id
        WHERE o.user_id = ? AND o.status IN ('reserved', 'paid') AND p.unit_label IN ('ticket', 'tickets', 'place', 'places') AND e.status = 'published'`, uid).n,
      orders: one(`SELECT COUNT(*) AS n FROM product_orders o JOIN event_products p ON p.event_id = o.event_id
        WHERE o.user_id = ? AND o.status IN ('pending', 'reserved', 'paid') AND p.unit_label NOT IN ('ticket', 'tickets', 'place', 'places')`, uid).n,
      credits_pence: one('SELECT COALESCE(SUM(amount_pence), 0) AS b FROM credits WHERE user_id = ?', uid).b,
      pending_credits_pence: pending
    });
  });

  // ---------- participant: my Community Credits ----------
  app.get('/api/credits/mine', requireAuth, requireRole('participant'), (req, res) => {
    const balances = db.prepare(`SELECT c.id AS community_id, c.name AS community_name, SUM(cr.amount_pence) AS balance_pence
      FROM credits cr JOIN communities c ON c.id = cr.community_id WHERE cr.user_id = ? GROUP BY c.id ORDER BY c.name`).all(req.user.id);
    const history = db.prepare(`SELECT cr.amount_pence, cr.reason, cr.created_at, cr.event_id, c.name AS community_name
      FROM credits cr JOIN communities c ON c.id = cr.community_id WHERE cr.user_id = ? ORDER BY cr.id DESC LIMIT 20`).all(req.user.id);
    // Members' reward still to come: added when the order is collected.
    const pending = db.prepare(`SELECT o.*, e.name AS event_name, c.name AS community_name FROM product_orders o JOIN events e ON e.id = o.event_id
      JOIN communities c ON c.id = e.community_id WHERE o.user_id = ? AND o.status IN ('reserved', 'paid') ORDER BY e.event_date`).all(req.user.id)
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
    if (o.status === 'pending') throw new HttpError(402, 'This order has not been paid yet. Ask them to finish paying on their phone.', { code: 'NOT_PAID' });
    const p = productOf(o.event_id);
    const st = stats(p);
    const collected = db.prepare("SELECT COUNT(*) AS orders, COALESCE(SUM(quantity), 0) AS items FROM product_orders WHERE event_id = ? AND status = 'collected'").get(o.event_id);
    const order = shapeOrder(o, p, st, {
      holder_name: o.holder_name, event_id: o.event_id, event_name: o.event_name, event_date: o.event_date, event_time: o.event_time, venue: o.venue,
      product_name: p.name, product_image: p.images[0] || '', unit_label: p.unit_label, collected_by: o.collected_by_name || null,
      credits_balance_pence: balance(o.user_id, o.community_id)
    });
    order.credits_usable_pence = o.status === 'reserved' ? Math.min(order.credits_balance_pence, order.total_pence) : 0;
    order.cash_due_pence = o.status === 'reserved' ? order.total_pence : 0;
    return { o, p, st, order, totals: { orders: st.buyers, items: st.sold, collected_orders: collected.orders, collected_items: collected.items } };
  }
  app.get('/api/orders/:code', requireAuth, requireRole('organizer'), (req, res) => {
    const { order, totals } = orderByCode(req.params.code, req.user);
    res.json({ order, totals });
  });
  app.post('/api/orders/:code/collect', requireAuth, requireRole('organizer'), (req, res) => {
    const first = orderByCode(req.params.code, req.user);
    const { o, p } = first;
    if (o.status === 'collected') return res.json({ already: true, order: first.order, totals: first.totals, message: `${o.holder_name} has already collected this order.` });
    const cashOrder = o.status === 'reserved';
    const total = first.order.total_pence;
    const used = cashOrder && req.body?.use_credits !== false ? first.order.credits_usable_pence : 0;
    const earned = first.order.credits_pence; // members' reward
    db.transaction(() => {
      db.prepare(`UPDATE product_orders SET status = 'collected', amount_pence = ?, credits_used_pence = ?, credits_earned_pence = ?, collected_at = datetime('now'),
        collected_by = ?, updated_at = datetime('now') WHERE id = ?`).run(total, cashOrder ? used : o.credits_used_pence, earned, req.user.id, o.id);
      if (used) addCredit(o.user_id, o.community_id, -used, `Spent on ${o.quantity} × ${p.name}`, o.event_id, o.id);
      if (earned) addCredit(o.user_id, o.community_id, earned, `Members' reward: ${o.quantity} × ${p.name}`, o.event_id, o.id);
      if (cashOrder) recordSale(o, p, total - used, 'cash');
    })();
    notify(o.user_id, 'order_collected', `Collected: ${o.quantity} × ${p.name}`,
      earned ? `You earned ${fmt(earned)} in Community Credits. Enjoy!` : 'Enjoy! Thanks for taking part.', `/event.html?id=${o.event_id}`);
    const after = orderByCode(req.params.code, req.user);
    const cash = cashOrder ? total - used : 0;
    res.json({
      already: false, order: after.order, totals: after.totals, cash_pence: cash, credits_used_pence: used, credits_earned_pence: earned,
      message: cashOrder ? `Give ${o.holder_name} ${o.quantity} × ${p.name}. Take ${fmt(cash)}${used ? ` (${fmt(used)} paid with credits)` : ''}.` : `Paid online ✓ Give ${o.holder_name} ${o.quantity} × ${p.name}.`
    });
  });

  // ---------- organizer: list of orders for one event ----------
  app.get('/api/events/:id/orders', requireAuth, requireRole('organizer'), (req, res) => {
    const id = v.id(req.params.id, 'event ID');
    const { e, p } = loadShopEvent(id);
    if (e.owner_id !== req.user.id) throw new HttpError(403, 'You can only see orders for your own events.');
    const st = stats(p);
    const rows = db.prepare(`SELECT o.*, u.name AS holder_name FROM product_orders o JOIN users u ON u.id = o.user_id
      WHERE o.event_id = ? AND o.status IN ('reserved', 'paid', 'collected') ORDER BY o.status DESC, u.name`).all(id);
    const orders = rows.map(o => shapeOrder(o, p, st, { holder_name: o.holder_name }));
    const sales = db.prepare(`SELECT COALESCE(SUM(amount_pence), 0) AS gross, COALESCE(SUM(platform_fee_pence), 0) AS fee FROM event_registrations
      WHERE event_id = ? AND payment_status = 'paid'`).get(id);
    const paidOnline = orders.filter(o => o.paid_online).reduce((a, o) => a + o.total_pence - o.credits_used_pence, 0);
    const toCollect = orders.filter(o => o.status === 'reserved').reduce((a, o) => a + o.total_pence, 0);
    res.json({
      product: p, stats: st, orders,
      totals: {
        orders: orders.length, items: st.sold,
        collected_items: orders.filter(o => o.status === 'collected').reduce((a, o) => a + o.quantity, 0),
        paid_online_pence: paidOnline, to_collect_pence: toCollect, expected_pence: paidOnline + toCollect,
        fee_pence: Math.round((paidOnline + toCollect) * FEE() / 100), fee_so_far_pence: sales.fee, fee_percent: FEE(),
        credits_pence: orders.reduce((a, o) => a + (o.status === 'collected' ? o.credits_earned_pence : o.credits_pence) + (o.topup_pence || 0), 0),
        cost_pence: p.cost_pence != null ? p.cost_pence * st.sold : null
      }
    });
  });

  // ---------- organizer: set up the item (turns the event into a one-item event) ----------
  function intIn(value, { field, label, min, max, optional = true }) {
    if ((value === undefined || value === null || value === '') && optional) return null;
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new v.ValidationError(`${label} must be a whole number from ${min} to ${max}.`, field);
    return n;
  }
  function money(value, field, label, allowZero) {
    const s = String(value ?? '').trim().replace(/^£/, '');
    if (!/^\d{1,4}(\.\d{1,2})?$/.test(s)) throw new v.ValidationError(`Enter ${label} in pounds, e.g. 2 or 1.50${allowZero ? ' (0 = free)' : ''}.`, field);
    const p = Math.round(Number(s) * 100);
    if ((p < 1 && !(allowZero && p === 0)) || p > 50000) throw new v.ValidationError(`${label[0].toUpperCase() + label.slice(1)} must be between ${allowZero ? '£0' : '1p'} and £500.`, field);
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
  function timeTiers(list, e) {
    if (!Array.isArray(list)) return [];
    const names = ['Early bird', 'Mid bird', 'Late bird'];
    const start = `${e.event_date}T${e.event_time}`;
    const filled = list.filter(t => t && (String(t.until ?? '').trim() || String(t.percent ?? '').trim()));
    if (filled.length && !e.event_date) throw new v.ValidationError('Set the event date first (Edit details), then add the early-bird stages.', 'time_tiers');
    const out = filled.map((t, i) => {
      const nm = String(t.name || names[i]).trim() || names[i];
      const until = String(t.until || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(until)) throw new v.ValidationError(`${nm}: choose when it ends.`, 'time_tiers');
      if (until > start) throw new v.ValidationError(`${nm} must end before the event starts.`, 'time_tiers');
      return { name: v.text(t.name, { field: 'time_tiers', label: 'Stage name', max: 30 }) || names[i], until, percent: intIn(t.percent, { field: 'time_tiers', label: `${nm}: % off`, min: 1, max: 90, optional: false }) };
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
    const name = v.text(b.name, { field: 'product_name', label: 'Item name', min: 2, max: 80, required: true });
    const details = v.text(b.details, { field: 'product_details', label: 'Details', max: 2000 });
    const unitLabel = v.text(b.unit_label, { field: 'unit_label', label: 'Unit name', max: 30 }) || 'item';
    const images = (Array.isArray(b.images) ? b.images : [b.images]).filter(Boolean).slice(0, 4)
      .map(u => (/^\/images\/[a-z0-9-]+\.(svg|png|jpg|webp)$/.test(String(u)) ? String(u) : v.imageUrl(u)));
    const unit = money(b.unit_price, 'unit_price', 'the price', true);
    const time = unit ? timeTiers(b.time_tiers, e) : [];
    const qtyTiers = unit ? tiers(b.qty_tiers, 'qty_tiers', 'Quantity discount', 2) : [];
    const mode = b.community_mode === 'none' ? 'none' : 'group'; // one community discount: "Together we save" (the members' reward was removed in v14)
    const volumeTiers = unit && mode === 'group' ? tiers(b.volume_tiers, 'volume_tiers', 'Together we save', 2) : [];
    // Everyone in the community gets this from the first order; each milestone must give more than it.
    const memberPercent = unit && mode === 'group' ? (intIn(b.community_percent, { field: 'community_percent', label: 'Discount for everyone', min: 0, max: 50 }) || null) : null;
    if (memberPercent && volumeTiers.some(t => t.percent <= memberPercent)) throw new v.ValidationError(`Each milestone needs a bigger discount than the ${memberPercent}% everyone already gets.`, 'volume_tiers');
    const paymentMode = b.payment_mode === 'collection' ? 'collection' : 'online';
    const stock = intIn(b.stock, { field: 'stock', label: 'Total available', min: 1, max: 100000 });
    const maxPer = intIn(b.max_per_person, { field: 'max_per_person', label: 'Maximum per person', min: 1, max: 1000 });
    const cost = b.cost_price === undefined || b.cost_price === null || String(b.cost_price).trim() === '' ? null : money(b.cost_price, 'cost_price', 'your cost', true);
    const sold = db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS n FROM product_orders WHERE event_id = ? AND status IN ${LIVE}`).get(id).n;
    if (stock != null && stock < sold) throw new v.ValidationError(`Total available cannot be lower than the ${sold} already ordered.`, 'stock');

    db.transaction(() => {
      db.prepare(`INSERT INTO event_products(event_id, name, details, images, unit_label, unit_pence, time_tiers, qty_tiers, volume_tiers, community_mode, member_percent, reward_as,
          payment_mode, stock, max_per_person, cost_pence, created_at, updated_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'price', ?, ?, ?, ?, datetime('now'), datetime('now'))
        ON CONFLICT(event_id) DO UPDATE SET name = excluded.name, details = excluded.details, images = excluded.images, unit_label = excluded.unit_label,
          unit_pence = excluded.unit_pence, time_tiers = excluded.time_tiers, qty_tiers = excluded.qty_tiers, volume_tiers = excluded.volume_tiers,
          community_mode = excluded.community_mode, member_percent = excluded.member_percent, payment_mode = excluded.payment_mode,
          stock = excluded.stock, max_per_person = excluded.max_per_person, cost_pence = excluded.cost_pence, updated_at = excluded.updated_at`)
        .run(id, name, details, JSON.stringify(images), unitLabel, unit, JSON.stringify(time), JSON.stringify(qtyTiers), JSON.stringify(volumeTiers), mode, memberPercent,
          paymentMode, stock, maxPer, cost);
      db.prepare("UPDATE events SET sale_mode = 'product', price_pence = ?, early_price_pence = NULL, early_until = NULL, early_limit = NULL, capacity = ?, image_url = COALESCE(NULLIF(?, ''), image_url) WHERE id = ?")
        .run(unit, stock, images[0] || '', id);
    })();
    const p = productOf(id);
    res.json({ product: p, stats: stats(p), message: 'Saved.' });
  });

  /** Small summary for event cards (null for old-style ticket events). */
  return function productSummary(eventId) {
    const p = productOf(eventId);
    if (!p) return null;
    const st = stats(p);
    const stage = currentStage(p);
    const one = quoteNew(p, 1, st.sold);
    return {
      name: p.name, image: p.images[0] || '', unit_label: p.unit_label, is_ticket: p.is_ticket, unit_pence: p.unit_pence,
      now_pence: one.unit_pence, credits_pence: one.credits_pence, community_mode: p.community_mode, member_percent: p.member_percent,
      payment_mode: p.payment_mode, stage: stage ? { name: stage.name, percent: stage.percent, until: stage.until } : null, early_open: !!stage,
      sold: st.sold, buyers: st.buyers, left: st.left, sold_out: st.sold_out, volume_percent: st.volume_percent, next_volume: st.next_volume
    };
  };
};
