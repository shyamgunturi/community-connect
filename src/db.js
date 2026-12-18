'use strict';
/**
 * SQLite database: connection, versioned migrations and optional demo seed.
 * Migrations are additive only — existing tables and rows are never dropped.
 * The schema version is tracked with PRAGMA user_version.
 */
const Database = require('better-sqlite3');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

function columnExists(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
}

function addColumn(db, table, column, definition) {
  if (!columnExists(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

const migrations = [
  // 1 — base schema (compatible with the original starter project's tables)
  db => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS users(
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE COLLATE NOCASE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN('participant','organizer'))
      );
      CREATE TABLE IF NOT EXISTS communities(
        id INTEGER PRIMARY KEY,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        description TEXT NOT NULL,
        story TEXT DEFAULT '',
        town TEXT NOT NULL,
        address TEXT DEFAULT '',
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS memberships(
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        community_id INTEGER REFERENCES communities(id) ON DELETE CASCADE,
        PRIMARY KEY(user_id, community_id)
      );
      CREATE TABLE IF NOT EXISTS events(
        id INTEGER PRIMARY KEY,
        community_id INTEGER REFERENCES communities(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        event_date TEXT NOT NULL,
        event_time TEXT NOT NULL,
        venue TEXT NOT NULL,
        description TEXT DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS event_registrations(
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
        PRIMARY KEY(user_id, event_id)
      );
    `);
    addColumn(db, 'communities', 'story', "TEXT DEFAULT ''");
  },
  // 2 — photographs, timestamps, publication status and indexes
  db => {
    addColumn(db, 'users', 'created_at', 'TEXT');
    db.exec("UPDATE users SET created_at = datetime('now') WHERE created_at IS NULL");
    addColumn(db, 'communities', 'image_url', "TEXT DEFAULT ''");
    addColumn(db, 'communities', 'postcode', "TEXT DEFAULT ''");
    addColumn(db, 'communities', 'status', "TEXT NOT NULL DEFAULT 'published'");
    addColumn(db, 'communities', 'updated_at', 'TEXT');
    db.exec("UPDATE communities SET created_at = COALESCE(created_at, datetime('now')), updated_at = COALESCE(updated_at, created_at, datetime('now'))");
    addColumn(db, 'events', 'image_url', "TEXT DEFAULT ''");
    addColumn(db, 'events', 'status', "TEXT NOT NULL DEFAULT 'published'");
    addColumn(db, 'events', 'created_at', 'TEXT');
    db.exec("UPDATE events SET created_at = datetime('now') WHERE created_at IS NULL");
    addColumn(db, 'memberships', 'joined_at', 'TEXT');
    db.exec("UPDATE memberships SET joined_at = datetime('now') WHERE joined_at IS NULL");
    addColumn(db, 'event_registrations', 'registered_at', 'TEXT');
    db.exec("UPDATE event_registrations SET registered_at = datetime('now') WHERE registered_at IS NULL");
    // Remove orphaned rows that older versions could have produced.
    db.exec(`
      DELETE FROM events WHERE community_id IS NULL OR community_id NOT IN (SELECT id FROM communities);
      DELETE FROM memberships WHERE user_id NOT IN (SELECT id FROM users) OR community_id NOT IN (SELECT id FROM communities);
      DELETE FROM event_registrations WHERE user_id NOT IN (SELECT id FROM users) OR event_id NOT IN (SELECT id FROM events);
      CREATE INDEX IF NOT EXISTS idx_communities_owner ON communities(owner_id);
      CREATE INDEX IF NOT EXISTS idx_communities_category ON communities(category);
      CREATE INDEX IF NOT EXISTS idx_communities_location ON communities(latitude, longitude);
      CREATE INDEX IF NOT EXISTS idx_events_community ON events(community_id);
      CREATE INDEX IF NOT EXISTS idx_events_date ON events(event_date, event_time);
      CREATE INDEX IF NOT EXISTS idx_memberships_community ON memberships(community_id);
      CREATE INDEX IF NOT EXISTS idx_registrations_event ON event_registrations(event_id);
    `);
  },
  // 3 — ticket prices, capacity, attendance check-in, amount paid and event feedback (analytics)
  db => {
    addColumn(db, 'events', 'price_pence', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'events', 'capacity', 'INTEGER');
    addColumn(db, 'events', 'repeated_from', 'INTEGER');
    addColumn(db, 'event_registrations', 'attended', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'event_registrations', 'checked_in_at', 'TEXT');
    addColumn(db, 'event_registrations', 'amount_pence', 'INTEGER NOT NULL DEFAULT 0');
    db.exec(`
      CREATE TABLE IF NOT EXISTS event_feedback(
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
        comment TEXT DEFAULT '',
        created_at TEXT,
        PRIMARY KEY(user_id, event_id)
      );
      CREATE INDEX IF NOT EXISTS idx_feedback_event ON event_feedback(event_id);
      CREATE INDEX IF NOT EXISTS idx_registrations_user ON event_registrations(user_id);
    `);
  },
  // 4 — ticket tiers (early bird / standard), promo codes and online payments
  db => {
    addColumn(db, 'events', 'early_price_pence', 'INTEGER');
    addColumn(db, 'events', 'early_until', 'TEXT');          // 'YYYY-MM-DDTHH:MM' UK local time
    addColumn(db, 'events', 'early_limit', 'INTEGER');       // optional number of early-bird tickets
    addColumn(db, 'event_registrations', 'ticket_type', 'TEXT');      // free | early_bird | standard
    addColumn(db, 'event_registrations', 'list_price_pence', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'event_registrations', 'promo_code', 'TEXT');
    addColumn(db, 'event_registrations', 'payment_status', "TEXT NOT NULL DEFAULT 'free'"); // free | pending | paid
    addColumn(db, 'event_registrations', 'payment_ref', 'TEXT');
    addColumn(db, 'event_registrations', 'paid_at', 'TEXT');
    db.exec(`
      UPDATE event_registrations SET
        payment_status = CASE WHEN amount_pence > 0 THEN 'paid' ELSE 'free' END,
        ticket_type = COALESCE(ticket_type, CASE WHEN amount_pence > 0 THEN 'standard' ELSE 'free' END),
        list_price_pence = CASE WHEN list_price_pence = 0 THEN amount_pence ELSE list_price_pence END,
        paid_at = CASE WHEN amount_pence > 0 THEN COALESCE(paid_at, registered_at) ELSE paid_at END;
      CREATE TABLE IF NOT EXISTS event_promo_codes(
        id INTEGER PRIMARY KEY,
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        code TEXT NOT NULL COLLATE NOCASE,
        percent_off INTEGER NOT NULL CHECK(percent_off BETWEEN 1 AND 100),
        max_uses INTEGER,
        created_at TEXT,
        UNIQUE(event_id, code)
      );
      CREATE INDEX IF NOT EXISTS idx_registrations_payment ON event_registrations(payment_ref);
    `);
  },
  // 5 — QR tickets & check-in, referrals, featured events, flash sales, waitlist, notifications
  db => {
    addColumn(db, 'event_registrations', 'ticket_code', 'TEXT');     // secret code inside the ticket QR
    addColumn(db, 'event_registrations', 'referral_code', 'TEXT');   // this ticket holder's "bring a friend" code
    addColumn(db, 'event_registrations', 'referred_by', 'INTEGER');  // user who referred this booking
    addColumn(db, 'event_registrations', 'checked_in_by', 'INTEGER');
    addColumn(db, 'events', 'featured', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'events', 'flash_percent', 'INTEGER');
    addColumn(db, 'events', 'flash_until', 'TEXT');                   // 'YYYY-MM-DDTHH:MM' UK local time
    db.exec(`
      CREATE TABLE IF NOT EXISTS event_waitlist(
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN('waiting','offered')),
        created_at TEXT NOT NULL, offered_at TEXT,
        PRIMARY KEY(user_id, event_id)
      );
      CREATE TABLE IF NOT EXISTS notifications(
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL, title TEXT NOT NULL, body TEXT DEFAULT '', link TEXT DEFAULT '',
        created_at TEXT NOT NULL, read_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_waitlist_event ON event_waitlist(event_id, status, created_at);
    `);
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_registration_codes AFTER INSERT ON event_registrations
      WHEN NEW.ticket_code IS NULL OR NEW.referral_code IS NULL
      BEGIN
        UPDATE event_registrations SET ticket_code = COALESCE(ticket_code, lower(hex(randomblob(12)))),
          referral_code = COALESCE(referral_code, lower(hex(randomblob(4))))
        WHERE user_id = NEW.user_id AND event_id = NEW.event_id;
      END;
    `);
    ensureCodes(db);
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_registrations_ticket_code ON event_registrations(ticket_code);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_registrations_referral_code ON event_registrations(referral_code);
    `);
  },
  // 6 — platform admin, commission (platform fee) per ticket, organizer payouts, event cancellation, Google sign-in
  db => {
    addColumn(db, 'event_registrations', 'platform_fee_pence', 'INTEGER');   // our commission on this ticket
    addColumn(db, 'event_registrations', 'organizer_net_pence', 'INTEGER');  // what the organizer receives
    addColumn(db, 'event_registrations', 'fee_percent', 'INTEGER');          // commission rate at the time of sale
    addColumn(db, 'event_registrations', 'refunded_at', 'TEXT');
    addColumn(db, 'events', 'cancelled_at', 'TEXT');
    addColumn(db, 'events', 'cancel_reason', 'TEXT');
    addColumn(db, 'users', 'google_sub', 'TEXT');                             // Google account id (Continue with Google)
    db.exec(`
      CREATE TABLE IF NOT EXISTS admins(
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE COLLATE NOCASE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS payouts(
        id INTEGER PRIMARY KEY,
        event_id INTEGER NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE,
        organizer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tickets INTEGER NOT NULL DEFAULT 0,
        gross_pence INTEGER NOT NULL DEFAULT 0,
        fee_pence INTEGER NOT NULL DEFAULT 0,
        net_pence INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN('ready','paid')),
        reference TEXT,
        created_at TEXT NOT NULL,
        paid_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_payouts_organizer ON payouts(organizer_id, status);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google ON users(google_sub);
    `);
  },
  // 7 — moderation: suspended accounts, events hidden by the admin, reports from users, and a log of admin actions
  db => {
    addColumn(db, 'users', 'suspended_at', 'TEXT');
    addColumn(db, 'users', 'suspended_reason', 'TEXT');
    addColumn(db, 'events', 'hidden_at', 'TEXT');
    addColumn(db, 'events', 'hidden_reason', 'TEXT');
    db.exec(`
      CREATE TABLE IF NOT EXISTS reports(
        id INTEGER PRIMARY KEY,
        reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        reason TEXT NOT NULL CHECK(reason IN('spam','misleading','inappropriate','scam','safety','other')),
        details TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','actioned','dismissed')),
        outcome TEXT,
        admin_note TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE TABLE IF NOT EXISTS moderation_log(
        id INTEGER PRIMARY KEY,
        admin_id INTEGER NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL CHECK(target_type IN('user','event','report')),
        target_id INTEGER NOT NULL,
        target_label TEXT DEFAULT '',
        reason TEXT DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_reports_event ON reports(event_id);
      CREATE INDEX IF NOT EXISTS idx_modlog_created ON moderation_log(created_at);
    `);
  },
  // 8 — one-product events ("Community e-Shop"): the product, its three discounts, and one order (one QR code) per person
  db => {
    addColumn(db, 'events', 'sale_mode', "TEXT NOT NULL DEFAULT 'ticket'");
    db.exec(`
      CREATE TABLE IF NOT EXISTS event_products(
        event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        details TEXT DEFAULT '',
        images TEXT DEFAULT '[]',
        unit_label TEXT DEFAULT 'item',
        unit_pence INTEGER NOT NULL CHECK(unit_pence > 0),
        early_pence INTEGER,
        early_until TEXT,
        qty_tiers TEXT DEFAULT '[]',
        volume_tiers TEXT DEFAULT '[]',
        stock INTEGER,
        max_per_person INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS product_orders(
        id INTEGER PRIMARY KEY,
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        quantity INTEGER NOT NULL CHECK(quantity > 0),
        code TEXT NOT NULL UNIQUE,
        early INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN('reserved','collected','cancelled')),
        amount_pence INTEGER,
        collected_at TEXT,
        collected_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_orders_event ON product_orders(event_id, status);
      CREATE INDEX IF NOT EXISTS idx_orders_user ON product_orders(user_id, status);
    `);
  },
  // 9 — three time stages (early / mid / late bird) on a timeline, the organizer's choice of community discount
  //     ("together we save" price drops, or a members' reward for everyone), and Clubcard-style community credits
  db => {
    addColumn(db, 'event_products', 'time_tiers', "TEXT DEFAULT '[]'");
    addColumn(db, 'event_products', 'community_mode', "TEXT NOT NULL DEFAULT 'group'");
    addColumn(db, 'event_products', 'member_percent', 'INTEGER');
    addColumn(db, 'event_products', 'reward_as', "TEXT NOT NULL DEFAULT 'price'");
    addColumn(db, 'product_orders', 'time_percent', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'product_orders', 'time_stage', 'TEXT');
    addColumn(db, 'product_orders', 'credits_used_pence', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'product_orders', 'credits_earned_pence', 'INTEGER NOT NULL DEFAULT 0');
    db.exec(`
      CREATE TABLE IF NOT EXISTS credits(
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        amount_pence INTEGER NOT NULL,
        reason TEXT NOT NULL,
        event_id INTEGER,
        order_id INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_credits_user ON credits(user_id, community_id);
    `);
    // The old single early-bird price becomes the first time stage (as a % off).
    for (const p of db.prepare('SELECT event_id, unit_pence, early_pence, early_until FROM event_products WHERE early_pence IS NOT NULL AND early_until IS NOT NULL').all()) {
      const percent = Math.max(1, Math.min(90, Math.round((1 - p.early_pence / p.unit_pence) * 100)));
      db.prepare('UPDATE event_products SET time_tiers = ? WHERE event_id = ?').run(JSON.stringify([{ name: 'Early bird', until: p.early_until, percent }]), p.event_id);
      db.prepare("UPDATE product_orders SET time_percent = ?, time_stage = 'Early bird' WHERE event_id = ? AND early = 1").run(percent, p.event_id);
    }
  },
  // 10 — Community Credits can also pay (part of) a ticket in the same community
  db => {
    addColumn(db, 'event_registrations', 'credits_used_pence', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'event_products', 'cost_pence', 'INTEGER'); // what one item costs the organizer (for the profit planner)
  },
  // 11 — one kind of event: every event sells one item (a ticket or a product), paid online when ordering
  //      (commission taken automatically) or at the event. Free items are allowed. Orders can be pending/paid.
  db => {
    db.exec(`
      CREATE TABLE event_products_v11(
        event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
        name TEXT NOT NULL, details TEXT DEFAULT '', images TEXT DEFAULT '[]', unit_label TEXT DEFAULT 'item',
        unit_pence INTEGER NOT NULL CHECK(unit_pence >= 0),
        early_pence INTEGER, early_until TEXT, qty_tiers TEXT DEFAULT '[]', volume_tiers TEXT DEFAULT '[]',
        stock INTEGER, max_per_person INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        time_tiers TEXT DEFAULT '[]', community_mode TEXT NOT NULL DEFAULT 'group', member_percent INTEGER,
        reward_as TEXT NOT NULL DEFAULT 'price', cost_pence INTEGER,
        payment_mode TEXT NOT NULL DEFAULT 'online'
      );
      INSERT INTO event_products_v11(event_id, name, details, images, unit_label, unit_pence, early_pence, early_until, qty_tiers, volume_tiers, stock, max_per_person,
        created_at, updated_at, time_tiers, community_mode, member_percent, reward_as, cost_pence, payment_mode)
        SELECT event_id, name, details, images, unit_label, unit_pence, early_pence, early_until, qty_tiers, volume_tiers, stock, max_per_person,
          created_at, updated_at, time_tiers, community_mode, member_percent, 'price', cost_pence, 'collection' FROM event_products;
      DROP TABLE event_products;
      ALTER TABLE event_products_v11 RENAME TO event_products;

      CREATE TABLE product_orders_v11(
        id INTEGER PRIMARY KEY,
        event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        quantity INTEGER NOT NULL CHECK(quantity > 0),
        code TEXT NOT NULL UNIQUE,
        early INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN('pending','reserved','paid','collected','cancelled')),
        amount_pence INTEGER, collected_at TEXT, collected_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        time_percent INTEGER NOT NULL DEFAULT 0, time_stage TEXT,
        credits_used_pence INTEGER NOT NULL DEFAULT 0, credits_earned_pence INTEGER NOT NULL DEFAULT 0,
        payment_ref TEXT, paid_at TEXT, paid_online INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO product_orders_v11(id, event_id, user_id, quantity, code, early, status, amount_pence, collected_at, collected_by, created_at, updated_at,
        time_percent, time_stage, credits_used_pence, credits_earned_pence)
        SELECT id, event_id, user_id, quantity, code, early, status, amount_pence, collected_at, collected_by, created_at, updated_at,
          time_percent, time_stage, credits_used_pence, credits_earned_pence FROM product_orders;
      DROP TABLE product_orders;
      ALTER TABLE product_orders_v11 RENAME TO product_orders;
      CREATE INDEX IF NOT EXISTS idx_orders_event ON product_orders(event_id, status);
      CREATE INDEX IF NOT EXISTS idx_orders_user ON product_orders(user_id, status);
      CREATE INDEX IF NOT EXISTS idx_orders_ref ON product_orders(payment_ref);
    `);
    addColumn(db, 'product_orders', 'topup_pence', 'INTEGER NOT NULL DEFAULT 0'); // group-discount top-ups already given as credits
    addColumn(db, 'product_orders', 'promo_code', 'TEXT');
    addColumn(db, 'product_orders', 'promo_percent', 'INTEGER NOT NULL DEFAULT 0');
  },
  // 12 — v13 → v14: events have an end time; events start as drafts and are published separately
  db => {
    addColumn(db, 'events', 'end_time', 'TEXT');
    addColumn(db, 'events', 'published_at', 'TEXT');
    fillEndTimes(db);
    db.exec("UPDATE events SET published_at = created_at WHERE status IN ('published', 'cancelled') AND published_at IS NULL");
  }
];

/** Events created before end times existed (and the demo data) end 2 hours after they start, or at 23:59. Drafts are left alone. */
function fillEndTimes(db) {
  db.exec(`UPDATE events SET end_time = CASE WHEN event_time >= '21:59' THEN '23:59' ELSE strftime('%H:%M', '2000-01-01 ' || event_time, '+2 hours') END
    WHERE end_time IS NULL AND status <> 'draft' AND event_time <> ''`);
  db.exec("UPDATE events SET published_at = created_at WHERE status IN ('published', 'cancelled') AND published_at IS NULL");
}

/** Fills in the commission split for paid tickets that don't have it yet (fee rate = PLATFORM_FEE_PERCENT at that moment). */
function ensureFees(db, percent) {
  db.prepare(`UPDATE event_registrations SET fee_percent = ?, platform_fee_pence = CAST(ROUND(amount_pence * ? / 100.0) AS INTEGER),
      organizer_net_pence = amount_pence - CAST(ROUND(amount_pence * ? / 100.0) AS INTEGER)
    WHERE payment_status = 'paid' AND platform_fee_pence IS NULL`).run(percent, percent, percent);
  db.prepare(`UPDATE event_registrations SET fee_percent = 0, platform_fee_pence = 0, organizer_net_pence = 0
    WHERE payment_status = 'free' AND platform_fee_pence IS NULL`).run();
}

/** Gives every registration a random ticket code (QR) and referral code if it doesn't have one yet. */
function ensureCodes(db) {
  db.exec(`UPDATE event_registrations SET ticket_code = lower(hex(randomblob(12))) WHERE ticket_code IS NULL;
           UPDATE event_registrations SET referral_code = lower(hex(randomblob(4))) WHERE referral_code IS NULL;`);
}

function migrate(db) {
  const current = db.pragma('user_version', { simple: true });
  for (let v = current; v < migrations.length; v++) {
    const run = db.transaction(() => {
      migrations[v](db);
      db.pragma(`user_version = ${v + 1}`);
    });
    run();
    console.log(`[db] Applied migration ${v + 1}`);
  }
}

function isoDate(daysFromToday) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromToday);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const SEED_COMMUNITIES = [
  { name: 'Teesside Tech Collective', category: 'Technology', town: 'Middlesbrough', address: 'Teesside University, Middlesbrough', postcode: 'TS1 3BX', lat: 54.5707, lon: -1.2347,
    description: 'A welcoming space for developers, students and curious minds to learn and build together.',
    story: 'Teesside Tech Collective brings curious people together to learn, share ideas and build useful technology. Whether you are starting out or have years of experience, our community is a place to ask questions, collaborate and grow.',
    image: 'https://images.unsplash.com/photo-1521737711867-e3b97375f902?auto=format&fit=crop&w=1200&q=85' },
  { name: 'Weekend Run Club', category: 'Sports & Fitness', town: 'Middlesbrough', address: 'Albert Park, Linthorpe Road, Middlesbrough', postcode: 'TS1 3LB', lat: 54.5615, lon: -1.2390,
    description: 'Friendly weekly runs for every pace, followed by coffee and conversation.',
    story: 'Weekend Run Club began with a simple idea: make running welcoming for everyone. We meet locally, support every pace and finish with friendly conversation. New runners are always welcome.',
    image: 'https://images.unsplash.com/photo-1552674605-db6ffd4facb5?auto=format&fit=crop&w=1200&q=85' },
  { name: 'Creative Makers Circle', category: 'Arts & Hobbies', town: 'Stockton-on-Tees', address: 'Stockton High Street', postcode: '', lat: 54.5705, lon: -1.3187,
    description: 'Meet local makers, share your work and try something creative in a relaxed space.',
    story: 'Creative Makers Circle is a friendly space to experiment, share skills and celebrate creativity. Members bring projects, exchange ideas and learn from one another in relaxed workshops.',
    image: 'https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=1200&q=85' },
  { name: 'Community Hands', category: 'Volunteering', town: 'Yarm', address: 'Yarm High Street', postcode: '', lat: 54.5090, lon: -1.3570,
    description: 'Small local actions, friendly volunteers and practical ways to make a difference.',
    story: 'Community Hands connects neighbours who want to make a practical difference. From local clean-ups to helping community projects, we believe small actions can create meaningful change.',
    image: 'https://images.unsplash.com/photo-1559027615-cd4628902d4a?auto=format&fit=crop&w=1200&q=85' },
  { name: 'Sunday Table', category: 'Social', town: 'Stockton-on-Tees', address: 'Stockton town centre', postcode: '', lat: 54.5650, lon: -1.3150,
    description: 'Good food, new conversations and simple get-togethers for people nearby.',
    story: 'Sunday Table creates relaxed opportunities for people nearby to share food, meet new friends and enjoy conversation. Come as you are and help make everyone feel welcome.',
    image: 'https://images.unsplash.com/photo-1511632765486-a01980e01a18?auto=format&fit=crop&w=1200&q=85' },
  { name: 'Faith & Fellowship', category: 'Faith', town: 'Middlesbrough', address: 'Middlesbrough town centre', postcode: '', lat: 54.5760, lon: -1.2350,
    description: 'A supportive local space for fellowship, encouragement and serving others.',
    story: 'Faith & Fellowship is a welcoming local community centred on encouragement, friendship, fellowship and serving others. Visitors can learn about the group before deciding whether to join.',
    image: 'https://images.unsplash.com/photo-1438232992991-995b7058bbb3?auto=format&fit=crop&w=1200&q=85' },
  { name: 'Tyneside Book & Coffee Club', category: 'Social', town: 'Newcastle upon Tyne', address: 'Grainger Town, Newcastle upon Tyne', postcode: '', lat: 54.9738, lon: -1.6132,
    description: 'Monthly book chats, coffee and friendly debate for readers of every kind.',
    story: 'We started as four friends swapping paperbacks in a café. Today we are a relaxed monthly club where readers meet, share recommendations and enjoy good conversation.',
    image: 'https://images.unsplash.com/photo-1528605248644-14dd04022da1?auto=format&fit=crop&w=1200&q=85' }
];

// Upcoming starter events: price in pounds, capacity (null = unlimited).
const SEED_EVENTS = [
  { community: 0, name: 'Build Something Weekend', days: 9, time: '10:00', venue: 'Teesside University Campus Heart', price: 5, capacity: 30, early: { price: 3, daysLeft: 4, limit: 12 }, promo: ['STUDENT20', 20, 50], description: 'A friendly build-and-learn session. Bring a laptop and an idea — mentors will be on hand.', image: 'https://images.unsplash.com/photo-1522071820081-009f0129c71c?auto=format&fit=crop&w=1200&q=80' },
  { community: 1, name: 'Saturday Morning Run', days: 2, time: '09:00', venue: 'Albert Park main gates', price: 0, capacity: 40, description: 'A 5k loop for all paces, followed by coffee. Beginners very welcome.', image: 'https://images.unsplash.com/photo-1530549387789-4c1017266635?auto=format&fit=crop&w=1200&q=80' },
  { community: 2, name: 'Make & Meet Workshop', days: 6, time: '13:00', venue: 'Stockton Central Library', price: 8, capacity: 15, early: { price: 6, daysLeft: 2, limit: 8 }, promo: ['MAKER10', 10, null], description: 'Bring an idea and make something. Materials provided.', image: '' },
  { community: 6, name: 'November Book Night', days: 12, time: '19:00', venue: 'Grainger Market café', price: 3, capacity: 20, early: { price: 2, daysLeft: 7, limit: null }, description: 'This month we discuss a short novel of the group\'s choosing. Newcomers welcome.', image: '' }
];

// Past events, so the organizer analytics have real history to show.
// [community index, name, days ago, time, venue, price £, capacity]
const SEED_PAST_EVENTS = [
  [0, 'Intro to Python Night', 150, '18:30', 'Teesside University, Room G1', 0, 30],
  [1, 'Summer 5k Fun Run', 140, '09:00', 'Albert Park main gates', 0, 50],
  [2, 'Watercolour Basics', 128, '13:00', 'Stockton Central Library', 10, 16],
  [0, 'Web Dev Workshop', 115, '18:30', 'Teesside University, Room G1', 5, 30],
  [4, 'Summer Picnic Social', 104, '12:00', 'Ropner Park', 0, 40],
  [3, 'Riverside Clean-up', 95, '10:00', 'Yarm riverside', 0, 25],
  [1, 'Hill Training Session', 84, '08:30', 'Eston Hills car park', 0, 25],
  [0, 'AI Hack Evening', 72, '18:00', 'Teesside University Campus Heart', 8, 35],
  [2, 'Pottery Taster Class', 60, '14:00', 'Stockton Arts Centre', 15, 12],
  [6, 'September Book Night', 52, '19:00', 'Grainger Market café', 3, 20],
  [4, 'Autumn Supper Club', 40, '19:00', 'Stockton town centre', 12, 24],
  [0, 'Cloud Basics Meetup', 30, '18:30', 'Teesside University, Room G1', 5, 30],
  [1, 'Autumn 10k', 21, '09:00', 'Albert Park main gates', 6, 60],
  [6, 'October Book Night', 18, '19:00', 'Grainger Market café', 3, 20],
  [3, 'Food Bank Volunteering Day', 9, '10:00', 'Middlesbrough Food Bank', 0, 20]
];

const DEMO_FIRST = ['Amira', 'Ben', 'Chloe', 'Daniel', 'Ella', 'Farhan', 'Grace', 'Harry', 'Isla', 'Jack', 'Kavya', 'Liam', 'Maya', 'Noah', 'Olivia', 'Priya', 'Quinn', 'Ravi', 'Sophie', 'Tom', 'Uma', 'Vikram', 'Willow', 'Yusuf', 'Zara', 'Leo', 'Mia', 'Arjun', 'Ruby', 'Sam'];
const DEMO_LAST = ['Khan', 'Smith', 'Patel', 'Brown', 'Jones', 'Ali', 'Taylor', 'Wilson', 'Reddy', 'Evans'];

/** Small deterministic random generator so the demo data is the same every time. */
function rng(seedValue) {
  let a = seedValue >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function sqlDate(daysFromToday, time = '12:00') { return `${isoDate(daysFromToday)} ${time}:00`; }

function seed(db, config) {
  if (!config.seedDemoData) return;
  const count = db.prepare('SELECT COUNT(*) AS n FROM communities').get().n;
  if (count > 0) return;
  const email = 'demo-organizer@communityconnect.local';
  const password = config.seedOrganizerPassword || (config.isProduction ? crypto.randomBytes(24).toString('hex') : 'Demo12345');
  const rand = rng(20261112);
  const insert = db.transaction(() => {
    let owner = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (!owner) {
      const r = db.prepare("INSERT INTO users(name, email, password_hash, role, created_at) VALUES(?, ?, ?, 'organizer', ?)")
        .run('Alex Morgan', email, bcrypt.hashSync(password, 10), sqlDate(-200));
      owner = { id: Number(r.lastInsertRowid) };
    }
    const ids = SEED_COMMUNITIES.map((c, i) => Number(db.prepare(`INSERT INTO communities
      (owner_id, name, category, description, story, town, address, postcode, latitude, longitude, image_url, status, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`)
      .run(owner.id, c.name, c.category, c.description, c.story, c.town, c.address, c.postcode, c.lat, c.lon, c.image, sqlDate(-190 + i), sqlDate(-190 + i)).lastInsertRowid));

    // Demo members (they cannot log in: random passwords).
    const demoHash = bcrypt.hashSync(crypto.randomBytes(18).toString('hex'), 10);
    const members = DEMO_FIRST.map((first, i) => {
      const last = DEMO_LAST[i % DEMO_LAST.length];
      const r = db.prepare("INSERT INTO users(name, email, password_hash, role, created_at) VALUES(?, ?, ?, 'participant', ?)")
        .run(`${first} ${last}`, `${first.toLowerCase()}.${last.toLowerCase()}${i}@demo.communityconnect.local`, demoHash, sqlDate(-180 + i * 5));
      return { id: Number(r.lastInsertRowid), joinedDay: -175 + Math.floor(rand() * 165) };
    });

    // Memberships spread over the last six months (gives the member-growth chart a real curve).
    const joinedAt = new Map(); // `${user}:${community}` -> days ago
    for (const m of members) {
      for (let ci = 0; ci < ids.length; ci++) {
        if (rand() < (ci === 0 || ci === 1 ? 0.55 : 0.32)) {
          const day = Math.min(-1, m.joinedDay + Math.floor(rand() * 40));
          db.prepare('INSERT OR IGNORE INTO memberships(user_id, community_id, joined_at) VALUES(?, ?, ?)').run(m.id, ids[ci], sqlDate(day));
          joinedAt.set(`${m.id}:${ci}`, day);
        }
      }
    }

    const insertEvent = db.prepare(`INSERT INTO events(community_id, name, event_date, event_time, venue, description, image_url, price_pence, capacity, status, created_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?)`);
    const insertReg = db.prepare(`INSERT OR IGNORE INTO event_registrations(user_id, event_id, registered_at, attended, checked_in_at, amount_pence,
      ticket_type, list_price_pence, promo_code, payment_status, payment_ref, paid_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    /** Seeds one registration with a realistic ticket type: early bird (first ~40%), promo (some), standard. */
    const seedReg = (userId, eventId, regAt, attended, checkedIn, pricePence, position, total) => {
      if (!pricePence) return insertReg.run(userId, eventId, regAt, attended, checkedIn, 0, 'free', 0, null, 'free', null, null);
      const early = position < Math.ceil(total * 0.4);
      const list = early ? Math.round(pricePence * 0.7 / 50) * 50 : pricePence;
      const promo = !early && rand() < 0.2 ? 'STUDENT20' : null;
      const amount = promo ? Math.round(list * 0.8) : list;
      return insertReg.run(userId, eventId, regAt, attended, checkedIn, amount, early ? 'early_bird' : 'standard', list, promo, 'paid', `seed_${eventId}_${userId}`, regAt);
    };
    const comments = ['Really friendly group!', 'Well organised, will come again.', 'Great venue and people.', 'Loved it.', 'Good session, a bit busy.', ''];

    // Past events with registrations, attendance, revenue and ratings.
    for (const [ci, name, daysAgo, time, venue, price, capacity] of SEED_PAST_EVENTS) {
      const eventId = Number(insertEvent.run(ids[ci], name, isoDate(-daysAgo), time, venue, `${name} with ${SEED_COMMUNITIES[ci].name}.`, '', price * 100, capacity, sqlDate(-daysAgo - 14)).lastInsertRowid);
      const eligible = members.filter(m => joinedAt.has(`${m.id}:${ci}`) && joinedAt.get(`${m.id}:${ci}`) < -daysAgo);
      const pool = eligible.length >= 6 ? eligible : members; // early events: anyone could attend
      const target = Math.min(capacity, Math.max(5, Math.round(pool.length * (0.55 + rand() * 0.4))));
      const chosen = pool.slice().sort(() => rand() - 0.5).slice(0, target);
      const showRate = 0.62 + rand() * 0.3;
      chosen.forEach((m, pos) => {
        const attended = rand() < showRate ? 1 : 0;
        seedReg(m.id, eventId, sqlDate(-daysAgo - 12 + Math.floor((pos / chosen.length) * 11)), attended, attended ? `${isoDate(-daysAgo)} ${time}:00` : null, price * 100, pos, chosen.length);
        if (attended && rand() < 0.6) {
          const rating = rand() < 0.55 ? 5 : rand() < 0.7 ? 4 : 3;
          db.prepare('INSERT OR IGNORE INTO event_feedback(user_id, event_id, rating, comment, created_at) VALUES(?, ?, ?, ?, ?)')
            .run(m.id, eventId, rating, comments[Math.floor(rand() * comments.length)], sqlDate(-daysAgo + 1));
        }
      });
    }

    // Upcoming events, with some places already booked.
    for (const e of SEED_EVENTS) {
      const eventId = Number(insertEvent.run(ids[e.community], e.name, isoDate(e.days), e.time, e.venue, e.description, e.image, e.price * 100, e.capacity, sqlDate(-5)).lastInsertRowid);
      if (e.early) {
        db.prepare('UPDATE events SET early_price_pence = ?, early_until = ?, early_limit = ? WHERE id = ?')
          .run(e.early.price * 100, `${isoDate(e.early.daysLeft)}T23:59`, e.early.limit, eventId);
      }
      if (e.promo) {
        db.prepare("INSERT INTO event_promo_codes(event_id, code, percent_off, max_uses, created_at) VALUES(?, ?, ?, ?, datetime('now'))").run(eventId, e.promo[0], e.promo[1], e.promo[2]);
      }
      const pool = members.filter(m => joinedAt.has(`${m.id}:${e.community}`));
      const booked = pool.slice(0, Math.min(pool.length, Math.round((e.capacity || 20) * (0.25 + rand() * 0.3))));
      booked.forEach((m, pos) => {
        const regAt = sqlDate(-Math.ceil(rand() * 4));
        if (!e.price) return insertReg.run(m.id, eventId, regAt, 0, null, 0, 'free', 0, null, 'free', null, null);
        const early = e.early && pos < Math.min(booked.length - 1, e.early.limit ? e.early.limit - 4 : 99); // leave a few early-bird tickets for the demo
        const list = (early ? e.early.price : e.price) * 100;
        insertReg.run(m.id, eventId, regAt, 0, null, list, early ? 'early_bird' : 'standard', list, null, 'paid', `seed_${eventId}_${m.id}`, regAt);
      });
    }
  });
  insert();
  console.log(`[db] Added starter data: ${SEED_COMMUNITIES.length} communities, ${SEED_PAST_EVENTS.length} past and ${SEED_EVENTS.length} upcoming events, ${DEMO_FIRST.length} demo members (set SEED_DEMO_DATA=false to disable).`);
  if (!config.seedOrganizerPassword && !config.isProduction) {
    console.log(`[db] Demo organizer login (for the analytics demo): ${email} / ${password}`);
  }
}

function openDatabase(config) {
  const db = new Database(config.databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  seed(db, config);
  if (config.seedDemoData) refreshDemoExtras(db, config.platformFeePercent ?? 10);
  fillEndTimes(db);
  ensureAdmin(db, config);
  ensureFees(db, config.platformFeePercent ?? 10);
  return db;
}

/** Creates the platform admin account once (ADMIN_EMAIL / ADMIN_PASSWORD; development default Admin12345). */
function ensureAdmin(db, config) {
  const email = String(config.adminEmail || 'admin@communityconnect.local').toLowerCase();
  const row = db.prepare('SELECT id FROM admins WHERE email = ?').get(email);
  const given = config.adminPassword;
  if (row) {
    if (given) db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(given, 10), row.id);
    return;
  }
  const password = given || (config.isProduction ? null : 'Admin12345');
  if (!password) {
    console.log('[db] No admin account yet: set ADMIN_PASSWORD (and optionally ADMIN_EMAIL) in the environment to create it.');
    return;
  }
  db.prepare("INSERT INTO admins(name, email, password_hash, created_at) VALUES('Admin', ?, ?, datetime('now'))").run(email, bcrypt.hashSync(password, 10));
  if (!given) console.log(`[db] Admin login (platform dashboard): ${email} / ${password}`);
}

const localStamp = d => {
  const p2 = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
};

/**
 * Keeps the demo data presentation-ready (only touches the demo organizer's starter events):
 * - "Open Evening & Networking" is always within the next ~26 hours, so QR check-in can be shown live;
 * - "Build Something Weekend" is featured; "November Book Night" has a live 40% flash sale.
 * Safe to run on every start; real organizers' events are never changed.
 */
const IMG = id => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=1200&q=80`;
// Extra demo events (added once, by name). days = from today; negative = already happened.
const DEMO_MORE_EVENTS = [
  { community: 'Teesside Tech Collective', name: 'AI for Beginners Workshop', days: 4, time: '18:00', venue: 'Teesside University, Phoenix Building', price: 800, early: [500, 2], capacity: 30, sold: 21, img: '1677442136019-21780ecad995', desc: 'Hands-on intro to ChatGPT, Claude and image AI — no coding needed. Laptops provided.' },
  { community: 'Teesside Tech Collective', name: 'Hackathon: Build for Teesside', days: 17, time: '09:30', venue: 'Boho Zone, Middlesbrough', price: 1000, capacity: 40, sold: 12, img: '1504384308090-c894fdcc538d', desc: '24-hour hackathon with local businesses. Teams of 3–5, prizes for the best ideas.' },
  { community: 'Weekend Run Club', name: 'Riverside 10K Social Run', days: 8, time: '08:30', venue: 'Stockton Riverside, Infinity Bridge', price: 0, capacity: 60, sold: 33, img: '1452626038306-9aae5e071dd3', desc: 'A friendly 10K along the Tees. All paces welcome, coffee afterwards.' },
  { community: 'Weekend Run Club', name: 'Christmas Fun Run 5K', days: 26, time: '10:00', venue: 'Albert Park, Middlesbrough', price: 500, early: [300, 10], capacity: 80, sold: 18, img: '1513593771513-7b58b6c4af38', desc: 'Festive 5K in fancy dress. Medal and mince pie for every finisher.' },
  { community: 'Creative Makers Circle', name: 'Christmas Wreath Making', days: 14, time: '14:00', venue: 'Stockton Arts Centre', price: 1500, early: [1200, 5], capacity: 16, sold: 13, img: '1512389142860-9c449e58a543', desc: 'Make a fresh wreath to take home. All materials and mulled drinks included.' },
  { community: 'Community Hands', name: 'Riverbank Litter Pick', days: 3, time: '10:00', venue: 'Yarm Bridge', price: 0, capacity: 30, sold: 17, img: '1618477461853-cf6ed80faba5', desc: 'Two hours helping keep the Tees clean. Gloves and pickers provided.' },
  { community: 'Community Hands', name: 'Winter Food Bank Drive', days: 11, time: '11:00', venue: 'Yarm Methodist Church Hall', price: 0, capacity: 25, sold: 9, img: '1593113598332-cd288d649433', desc: 'Sort and pack food parcels for local families this winter.' },
  { community: 'Sunday Table', name: 'Street Food Night', days: 6, time: '18:30', venue: 'Stockton Globe courtyard', price: 600, capacity: 50, sold: 38, img: '1555939594-58d7cb561ad1', desc: 'Share plates from five local street food traders. Includes two tasting tokens.' },
  { community: 'Faith & Fellowship', name: 'Carols by Candlelight', days: 20, time: '19:00', venue: "St Hilda's Church, Middlesbrough", price: 0, capacity: 120, sold: 41, img: '1512389098783-66b81f86e199', desc: 'An evening of carols, readings and hot chocolate. Everyone welcome.' },
  { community: 'Tyneside Book & Coffee Club', name: 'Author Talk & Signing', days: 9, time: '18:00', venue: 'Newcastle City Library', price: 400, capacity: 40, sold: 19, img: '1524995997946-a1c2e315a42f', desc: 'A local novelist talks about writing, then signs copies. Coffee included.' }
];
const DEMO_ORGANIZERS = [
  { name: 'Sara Khan', email: 'sara.khan@demo.communityconnect.local', joined: -95,
    community: { name: 'Leeds Board Gamers', category: 'Social', town: 'Leeds', address: 'North Bar, New Briggate, Leeds', lat: 53.8008, lon: -1.5410, img: '1610890716171-6b1bb98ffd09',
      description: 'Friendly board game nights for beginners and strategy fans.', story: 'Started by Sara in a café with six people and a box of Catan. Now 40+ members meet every fortnight.' },
    events: [
      { name: 'Board Game Marathon', days: -38, time: '12:00', venue: 'Thought Bubble Café, Leeds', price: 500, capacity: 30, sold: 26, paidOut: true },
      { name: 'Strategy Games Night', days: -9, time: '18:30', venue: 'North Bar, Leeds', price: 400, capacity: 24, sold: 20 },
      { name: 'Beginners Games Evening', days: 5, time: '18:30', venue: 'North Bar, Leeds', price: 300, capacity: 24, sold: 15 },
      { name: 'Christmas Games Party', days: 23, time: '17:00', venue: 'Leeds Corn Exchange', price: 800, early: [600, 8], capacity: 50, sold: 22 }
    ] },
  { name: 'Tom Reed', email: 'tom.reed@demo.communityconnect.local', joined: -48,
    community: { name: 'Durham Photo Walks', category: 'Arts & Hobbies', town: 'Durham', address: 'Durham Market Place', lat: 54.7761, lon: -1.5733, img: '1452587925148-ce544e77e70d',
      description: 'Guided photography walks around Durham for every camera and phone.', story: 'Tom, a local photographer, started the walks to help people see Durham differently.' },
    events: [
      { name: 'Golden Hour at the Cathedral', days: -21, time: '15:30', venue: 'Palace Green, Durham', price: 1200, capacity: 15, sold: 15, paidOut: true },
      { name: 'Night Photography Walk', days: -4, time: '19:00', venue: 'Framwellgate Bridge, Durham', price: 1000, capacity: 15, sold: 12 },
      { name: 'Phone Photography Basics', days: 7, time: '11:00', venue: 'Durham Market Place', price: 600, capacity: 20, sold: 11 },
      { name: 'Winter Riverside Walk', days: 19, time: '13:00', venue: 'Prebends Bridge, Durham', price: 800, capacity: 15, sold: 6 }
    ] }
];

/** Adds the extra demo events, demo organizers and payout history (only once; matched by name). */
function ensureDemoContent(db, owner, feePercent) {
  const r = rng(424242);
  const participants = db.prepare("SELECT id FROM users WHERE role = 'participant' AND email LIKE '%@demo.communityconnect.local' ORDER BY id").all().map(x => x.id);
  if (!participants.length) return;
  const pick = n => { const a = [...participants]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, Math.min(n, a.length)); };
  const join = (uid, cid, days) => db.prepare('INSERT OR IGNORE INTO memberships(user_id, community_id, joined_at) VALUES(?, ?, ?)').run(uid, cid, sqlDate(days));
  const insertEvent = db.prepare(`INSERT INTO events(community_id, name, event_date, event_time, venue, description, image_url, price_pence, capacity,
      early_price_pence, early_until, early_limit, status, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'published', ?)`);
  const insertReg = db.prepare(`INSERT OR IGNORE INTO event_registrations(user_id, event_id, registered_at, attended, checked_in_at, amount_pence, ticket_type, list_price_pence, payment_status, payment_ref, paid_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  function addEvent(cid, e) {
    if (db.prepare('SELECT 1 FROM events WHERE community_id = ? AND name = ?').get(cid, e.name)) return null;
    const earlyUntil = e.early && e.days - e.early[1] > 0 ? `${isoDate(e.days - e.early[1])}T23:59` : null;
    const created = Math.min(-2, e.days - 30);
    const id = Number(insertEvent.run(cid, e.name, isoDate(e.days), e.time, e.venue, e.desc || '', e.img ? IMG(e.img) : '', e.price, e.capacity,
      earlyUntil ? e.early[0] : null, earlyUntil, sqlDate(created)).lastInsertRowid);
    const buyers = pick(e.sold);
    buyers.forEach((uid, i) => {
      join(uid, cid, created - 5);
      const regDay = Math.min(e.days - 1, created + 1 + Math.floor((i / Math.max(1, buyers.length)) * Math.max(1, Math.min(-1, e.days) - created)));
      const at = sqlDate(Math.min(regDay, 0), `${String(9 + (i % 12)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}`);
      const early = e.early && i < e.sold * 0.4;
      const list = early ? e.early[0] : e.price;
      const past = e.days < 0;
      const came = past && r() < 0.85 ? 1 : 0;
      insertReg.run(uid, id, at, came, came ? `${isoDate(e.days)} ${e.time}:00` : null, list, !e.price ? 'free' : early ? 'early_bird' : 'standard', list,
        e.price ? 'paid' : 'free', e.price ? `seed_more_${id}_${uid}` : null, e.price ? at : null);
    });
    return id;
  }
  db.transaction(() => {
    for (const e of DEMO_MORE_EVENTS) {
      const c = db.prepare('SELECT id FROM communities WHERE name = ? AND owner_id = ?').get(e.community, owner.id);
      if (c) addEvent(c.id, e);
    }
    const demoHash = bcrypt.hashSync(crypto.randomBytes(18).toString('hex'), 8);
    for (const o of DEMO_ORGANIZERS) {
      let u = db.prepare('SELECT id FROM users WHERE email = ?').get(o.email);
      if (!u) u = { id: Number(db.prepare("INSERT INTO users(name, email, password_hash, role, created_at) VALUES(?, ?, ?, 'organizer', ?)").run(o.name, o.email, demoHash, sqlDate(o.joined)).lastInsertRowid) };
      let c = db.prepare('SELECT id FROM communities WHERE name = ?').get(o.community.name);
      if (!c) {
        const k = o.community;
        c = { id: Number(db.prepare(`INSERT INTO communities(owner_id, name, category, description, story, town, address, postcode, latitude, longitude, image_url, status, created_at, updated_at)
          VALUES(?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 'published', ?, ?)`).run(u.id, k.name, k.category, k.description, k.story, k.town, k.address, k.lat, k.lon, IMG(k.img), sqlDate(o.joined + 2), sqlDate(o.joined + 2)).lastInsertRowid) };
        pick(14).forEach((uid, i) => join(uid, c.id, o.joined + 4 + i * 2));
      }
      for (const e of o.events) addEvent(c.id, { ...e, img: o.community.img, desc: `${o.community.description} Hosted by ${o.name.split(' ')[0]}.` });
    }
  })();
  // Payout history: the oldest demo events were already paid out to their organizers.
  ensureFees(db, feePercent);
  const paidOut = DEMO_ORGANIZERS.flatMap(o => o.events.filter(e => e.paidOut).map(e => e.name));
  // …and the demo organizer's events from more than a month ago
  db.prepare(`SELECT e.name FROM events e JOIN communities c ON c.id = e.community_id WHERE c.owner_id = ? AND e.event_date < ?`).all(owner.id, isoDate(-30)).forEach(x => paidOut.push(x.name));
  for (const name of paidOut) {
    const ev = db.prepare(`SELECT e.id, c.owner_id, COUNT(r.user_id) AS t, COALESCE(SUM(r.amount_pence), 0) AS g, COALESCE(SUM(r.platform_fee_pence), 0) AS f, COALESCE(SUM(r.organizer_net_pence), 0) AS n
      FROM events e JOIN communities c ON c.id = e.community_id LEFT JOIN event_registrations r ON r.event_id = e.id AND r.payment_status = 'paid'
      WHERE e.name = ? AND e.event_date < ? GROUP BY e.id`).get(name, isoDate(0));
    if (ev && ev.g) db.prepare(`INSERT OR IGNORE INTO payouts(event_id, organizer_id, tickets, gross_pence, fee_pence, net_pence, status, reference, created_at, paid_at)
      VALUES(?, ?, ?, ?, ?, ?, 'paid', ?, datetime('now', '-10 days'), datetime('now', '-7 days'))`).run(ev.id, ev.owner_id, ev.t, ev.g, ev.f, ev.n, `PO-${String(ev.id).padStart(5, '0')}-DEMO`);
  }
}

/** Three one-product demo events (chocolates, race medals, church gift bags) with some orders already placed. */
const DEMO_SHOP = [
  { community: 'Sunday Table', name: 'Chocolate Tasting Evening', days: 6, time: '18:00', venue: "Teesside University Students' Union, Middlesbrough",
    desc: 'A relaxed evening of chocolate and conversation. Pre-order how many chocolate boxes you want, bring your QR code, and collect them on the night.',
    product: { name: 'Milk Chocolate Gift Box', unit_label: 'box', images: ['/images/product-chocolate.svg', '/images/product-chocolate-2.svg'],
      details: 'A box of 9 hand-finished milk chocolate truffles from a local Teesside chocolatier. 120 g. Contains milk and soya; may contain nuts. Lovely to share, or to keep for yourself.',
      unit: 150, stages: [['Early bird', 2, 20], ['Mid bird', 4, 10]], mode: 'group', reward: 'price', qty: [{ min: 3, percent: 10 }, { min: 6, percent: 20 }], volume: [{ min: 25, percent: 10 }, { min: 50, percent: 20 }, { min: 100, percent: 30 }],
      stock: 150, max: 10, orders: [3, 1, 2, 6, 1, 4, 2, 3, 1, 5, 2, 1, 3, 4] } },
  { community: 'Weekend Run Club', name: 'Albert Park Winter 5K', days: 15, time: '09:30', venue: 'Albert Park main gates, Linthorpe Road, Middlesbrough',
    desc: 'Our friendly winter 5K for every pace. Order as many finisher medals as you like: one for you, and extras for family and friends who cheer you on.',
    product: { name: 'Winter 5K Finisher Medal', unit_label: 'medal', images: ['/images/product-medal.svg'],
      details: 'A solid metal finisher medal, 6 cm across, with a teal ribbon and the Winter Run 2026 design. Collect your medals at the finish line by showing your QR code.',
      unit: 600, stages: [['Early bird', 5, 25], ['Mid bird', 10, 15], ['Late bird', 13, 5]], mode: 'group', reward: 'price', qty: [{ min: 2, percent: 10 }, { min: 4, percent: 20 }], volume: [{ min: 50, percent: 10 }, { min: 100, percent: 15 }],
      stock: 300, max: 6, orders: [1, 2, 1, 4, 3, 1, 2, 6, 1, 2, 3, 1, 2, 1, 4, 2, 1, 3, 2, 1, 5, 2, 3, 1, 4, 2] } },
  { community: 'Faith & Fellowship', name: 'Christmas Gift Bag Collection', days: 20, time: '11:00', venue: "St Mary's Community Hall, Middlesbrough",
    desc: 'Order Christmas gift bags for your family, neighbours or someone who needs a little cheer. Bring your QR code to the hall and collect your bags.',
    product: { name: 'Christmas Gift Bag', unit_label: 'bag', images: ['/images/product-giftbag.svg'],
      details: 'A festive gift bag with a hot chocolate sachet, a small candle, a Christmas card and seasonal treats. Every bag is packed by our volunteers.',
      unit: 400, stages: [['Early bird', 8, 15], ['Mid bird', 15, 5]], mode: 'group', reward: 'price', qty: [{ min: 3, percent: 10 }, { min: 5, percent: 15 }], volume: [{ min: 20, percent: 10 }, { min: 40, percent: 20 }],
      stock: 80, max: 5, orders: [3, 1, 1, 2, 3, 1, 2, 1] } },
  // A clean event for the live class demo (Week 12): "a large amount of money" — 50 chocolate gold coins, no orders yet,
  // with milestones everyone can watch fill up.
  // Glen creates the real class event from scratch, so this one is an UNPUBLISHED backup under the demo organizer:
  // invisible to students, and ready to publish with one switch in My events if needed.
  { community: 'Teesside Tech Collective', name: 'A Large Amount of Money: 50 Gold Coins', days: 7, time: '11:00', end: '13:00', draft: true, venue: 'Teesside University, Middlesbrough',
    // The class demo is Friday 18 December 2026 at 11:00, so the date must not move when the free server restarts.
    fixedDate: '2026-12-18', fixedStages: [['Early bird', '2026-12-14T23:59', 20], ['Mid bird', '2026-12-16T23:59', 10], ['Late bird', '2026-12-18T10:59', 5]],
    desc: 'Our live classroom event: a large amount of money, in chocolate. 50 gold coins, one QR code per order. Choose how many you want, watch the class total fill up, and collect your coins in class.',
    product: { name: 'Chocolate gold coin', unit_label: 'coin', images: ['/images/product-goldcoin.svg'],
      details: 'A milk chocolate coin in gold foil. Only 50 available, up to 5 per person. Every time the class reaches a milestone, everyone gets a bigger discount, including people who ordered first.',
      unit: 100, cost: 50, stages: [['Early bird', 2, 20], ['Mid bird', 4, 10], ['Late bird', 6, 5]], mode: 'group', member: 5, reward: 'price',
      qty: [{ min: 3, percent: 10 }, { min: 5, percent: 15 }], volume: [{ min: 10, percent: 10 }, { min: 25, percent: 20 }, { min: 40, percent: 30 }],
      stock: 50, max: 5, orders: [] } },
  { community: 'Creative Makers Circle', name: 'Craft Kit Night', days: 9, time: '18:30', venue: 'Stockton Central Library',
    desc: 'Order your craft kits in advance and make something together on the night.',
    product: { name: 'Winter Craft Kit', unit_label: 'kit', images: [], details: 'Everything to make a felt winter decoration: felt, thread, needle, buttons and a pattern card.',
      unit: 500, stages: [['Early bird', 3, 20], ['Mid bird', 6, 10]], mode: 'group', reward: 'price', qty: [{ min: 2, percent: 10 }], volume: [{ min: 10, percent: 10 }, { min: 20, percent: 15 }],
      stock: 40, max: 4, orders: [1, 2, 1] } },
  { community: 'Community Hands', name: 'Tree Planting Day', days: 12, time: '10:00', venue: 'Yarm riverside',
    desc: 'Order tree saplings for the riverside. Every sapling ordered gets planted by our volunteers on the day.',
    product: { name: 'Native tree sapling', unit_label: 'sapling', images: [], details: 'A young native tree (oak, rowan or birch) with a biodegradable guard. Planted on the day.',
      unit: 300, stages: [['Early bird', 4, 15], ['Mid bird', 8, 5]], mode: 'group', reward: 'price', qty: [{ min: 3, percent: 10 }], volume: [{ min: 20, percent: 10 }, { min: 40, percent: 20 }],
      stock: 100, max: 10, orders: [2, 3, 1, 4, 2] } },
  { community: 'Tyneside Book & Coffee Club', name: 'Book Swap & Coffee Morning', days: 10, time: '10:30', venue: 'Grey Street café, Newcastle',
    desc: 'Pre-order coffee vouchers for the morning and pick them up with your QR code.',
    product: { name: 'Coffee voucher', unit_label: 'voucher', images: [], details: 'One hot drink of your choice at the café on the morning.',
      unit: 300, stages: [['Early bird', 4, 20]], mode: 'group', reward: 'price', qty: [{ min: 3, percent: 10 }], volume: [{ min: 10, percent: 10 }, { min: 20, percent: 15 }],
      stock: 60, max: 6, orders: [2, 1] } },
  { community: 'Leeds Board Gamers', name: 'Dice Night', days: 8, time: '19:00', venue: 'Leeds city centre hall',
    desc: 'Order a club dice set and collect it at games night.',
    product: { name: 'Club dice set', unit_label: 'set', images: [], details: 'Seven polyhedral dice in the club colours with a cloth bag.',
      unit: 800, stages: [['Early bird', 3, 15], ['Mid bird', 6, 5]], mode: 'group', reward: 'price', qty: [{ min: 2, percent: 10 }], volume: [{ min: 15, percent: 10 }],
      stock: 50, max: 4, orders: [1, 1, 2] } },
  { community: 'Durham Photo Walks', name: 'Photo Print Collection', days: 14, time: '14:00', venue: 'Durham Market Place',
    desc: 'Order prints of the best photos from our walks and collect them at the market.',
    product: { name: 'A4 photo print', unit_label: 'print', images: [], details: 'A4 print on matte photo paper of a photo of your choice from the club gallery.',
      unit: 400, stages: [['Early bird', 5, 20], ['Mid bird', 10, 10]], mode: 'group', reward: 'price', qty: [{ min: 3, percent: 10 }], volume: [{ min: 10, percent: 10 }, { min: 20, percent: 15 }],
      stock: 80, max: 8, orders: [3, 1] } }
];

function ensureDemoShop(db) {
  const participants = db.prepare("SELECT id FROM users WHERE role = 'participant' AND email LIKE '%@demo.communityconnect.local' ORDER BY id").all().map(x => x.id);
  for (const d of DEMO_SHOP) {
    const c = db.prepare('SELECT id FROM communities WHERE name = ?').get(d.community);
    if (!c || db.prepare('SELECT 1 FROM events WHERE community_id = ? AND name = ?').get(c.id, d.name)) continue;
    const p = d.product;
    const useFixed = Boolean(d.fixedDate && d.fixedDate >= isoDate(0)); // fixed demo date while it is still today or ahead; otherwise a week from now
    db.transaction(() => {
      const eventId = Number(db.prepare(`INSERT INTO events(community_id, name, event_date, event_time, venue, description, image_url, price_pence, capacity, sale_mode, status, created_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, 0, NULL, 'product', 'published', ?)`).run(c.id, d.name, useFixed ? d.fixedDate : isoDate(d.days), d.time, d.venue, d.desc, p.images[0] || '', sqlDate(-5)).lastInsertRowid);
      if (d.end) db.prepare('UPDATE events SET end_time = ? WHERE id = ?').run(d.end, eventId);
      if (d.draft) db.prepare("UPDATE events SET status = 'draft', published_at = NULL WHERE id = ?").run(eventId);
      const stages = useFixed ? d.fixedStages.map(([name, until, percent]) => ({ name, until, percent }))
        : p.stages.map(([name, days, percent]) => ({ name, until: `${isoDate(days)}T23:59`, percent }));
      db.prepare(`INSERT INTO event_products(event_id, name, details, images, unit_label, unit_pence, time_tiers, qty_tiers, volume_tiers, community_mode, member_percent, reward_as,
          payment_mode, stock, max_per_person, cost_pence, created_at, updated_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'price', 'online', ?, ?, ?, ?, ?)`).run(eventId, p.name, p.details, JSON.stringify(p.images), p.unit_label, p.unit, JSON.stringify(stages),
        JSON.stringify(p.qty), JSON.stringify(p.mode === 'group' ? p.volume : []), p.mode, p.member || null, p.stock, p.max, p.cost ?? Math.round(p.unit * 0.5), sqlDate(-5), sqlDate(-5));
      // Seeded buyers paid online in the first stage, at the group discount everyone now gets.
      const total = p.orders.reduce((a, q) => a + q, 0);
      const best = (tiers, n) => tiers.filter(t => n >= t.min).reduce((a, t) => Math.max(a, t.percent), 0);
      const group = p.mode === 'group' ? best(p.volume, total) : 0;
      p.orders.slice(0, participants.length).forEach((qty, i) => {
        const uid = participants[(i * 7 + eventId) % participants.length];
        if (db.prepare('SELECT 1 FROM product_orders WHERE event_id = ? AND user_id = ?').get(eventId, uid)) return;
        db.prepare('INSERT OR IGNORE INTO memberships(user_id, community_id, joined_at) VALUES(?, ?, ?)').run(uid, c.id, sqlDate(-4));
        const amount = Math.round(p.unit * (100 - stages[0].percent) / 100 * (100 - best(p.qty, qty)) / 100 * (100 - group) / 100) * qty;
        const code = `ord-${require('crypto').randomBytes(8).toString('hex')}`;
        const at = sqlDate(-4 + (i % 4));
        db.prepare(`INSERT INTO product_orders(event_id, user_id, quantity, code, early, time_percent, time_stage, status, amount_pence, paid_online, paid_at, payment_ref, created_at, updated_at)
          VALUES(?, ?, ?, ?, 1, ?, ?, 'paid', ?, 1, ?, ?, ?, ?)`).run(eventId, uid, qty, code, stages[0].percent, stages[0].name, amount, at, `card:${code}`, at, at);
        db.prepare(`INSERT OR REPLACE INTO event_registrations(user_id, event_id, registered_at, amount_pence, ticket_type, list_price_pence, payment_status, payment_ref, paid_at)
          VALUES(?, ?, ?, ?, 'product', ?, 'paid', ?, ?)`).run(uid, eventId, at, amount, p.unit * qty, `card:${code}`, at);
      });
    })();
  }
}

/**
 * One kind of event: upcoming old-style ticket events become one-item events whose item is a "ticket".
 * Existing bookings become paid (or free) orders; the booking rows stay as the sale record for commission and payouts.
 */
function ensureUnifiedTickets(db) {
  const today = isoDate(0);
  // Only the demo data (run by the demo organizers); real organizers' events are left alone.
  const events = db.prepare(`SELECT e.* FROM events e JOIN communities c ON c.id = e.community_id JOIN users u ON u.id = c.owner_id
    WHERE e.sale_mode = 'ticket' AND e.status = 'published' AND e.event_date >= ? AND u.email LIKE '%communityconnect.local'
    AND NOT EXISTS (SELECT 1 FROM event_products p WHERE p.event_id = e.id)`).all(today);
  for (const e of events) {
    db.transaction(() => {
      const stages = e.early_price_pence != null && e.early_until && e.price_pence > 0 && e.early_until > `${today}T00:00`
        ? [{ name: 'Early bird', until: e.early_until, percent: Math.max(1, Math.min(90, Math.round((1 - e.early_price_pence / e.price_pence) * 100))) }] : [];
      db.prepare(`INSERT INTO event_products(event_id, name, details, images, unit_label, unit_pence, time_tiers, qty_tiers, volume_tiers, community_mode, member_percent, reward_as,
          payment_mode, stock, max_per_person, cost_pence, created_at, updated_at)
        VALUES(?, 'Ticket', ?, '[]', 'ticket', ?, ?, '[]', '[]', 'none', NULL, 'price', 'online', ?, 4, NULL, datetime('now'), datetime('now'))`)
        .run(e.id, 'Your place at the event. Show the QR code at the door.', e.price_pence || 0, JSON.stringify(stages), e.capacity || null);
      db.prepare("DELETE FROM event_registrations WHERE event_id = ? AND payment_status NOT IN ('paid', 'free')").run(e.id);
      for (const r of db.prepare('SELECT * FROM event_registrations WHERE event_id = ?').all(e.id)) {
        const code = `ord-${require('crypto').randomBytes(8).toString('hex')}`;
        db.prepare(`INSERT INTO product_orders(event_id, user_id, quantity, code, early, time_percent, time_stage, status, amount_pence, paid_online, paid_at, payment_ref,
            collected_at, created_at, updated_at)
          VALUES(?, ?, 1, ?, 0, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`).run(e.id, r.user_id, code, r.attended ? 'collected' : 'paid', r.amount_pence || 0,
          r.payment_status === 'paid' ? 1 : 0, r.paid_at || r.registered_at, `card:${code}`, r.attended ? r.checked_in_at : null, r.registered_at, r.registered_at);
        db.prepare("UPDATE event_registrations SET ticket_type = 'product' WHERE user_id = ? AND event_id = ?").run(r.user_id, e.id);
      }
      db.prepare("UPDATE events SET sale_mode = 'product' WHERE id = ?").run(e.id);
    })();
  }
}

/** Fuller stories for the demo communities (two short paragraphs each), shown first on a new member's welcome page. */
const DEMO_STORIES = {
  'Teesside Tech Collective': 'Teesside Tech Collective started in 2023 when a handful of students and local developers kept bumping into each other at the same café, laptops open, stuck on the same kinds of problems. They began meeting on purpose: one evening a month, a short talk, pizza and plenty of time to help each other out. Word spread through the university and local companies, and the group has grown into one of the friendliest tech communities in Middlesbrough.\n\nYou do not need to be an expert to belong here. Some members are writing their first lines of code; others have worked in the industry for years. What we share is curiosity and a habit of helping. Come to a beginner workshop, try a hack night, or just turn up for the conversation. Everyone who walks in is welcomed by name.',
  'Weekend Run Club': 'Weekend Run Club began with three neighbours who wanted a reason to get out of bed on Saturday mornings. They agreed on one rule that still stands today: nobody runs alone and nobody is left behind. The group now meets every weekend at Albert Park, with pace groups from gentle 5K joggers to people training for their first half marathon.\n\nAfter every run we head to the café by the gates for coffee and a chat, and that is often the part people remember most. Many members say they came for the fitness and stayed for the friendships. If you have never run before, you are exactly who we hoped would join: we have a walk-run group and a volunteer who stays at the back every week.',
  'Creative Makers Circle': 'Creative Makers Circle grew out of a small craft table at a Stockton market, where a few makers kept being asked, "Can you show me how you did that?" They rented a room above a local shop, brought their tools, and opened the door to anyone who wanted to try something new with their hands.\n\nToday members knit, sketch, print, sew, solder and paint side by side. There are no experts and no wrong answers, only people who enjoy making things and sharing what they have learned. Each workshop has spare materials, so you can come empty-handed. Many members say the best part is finishing an evening with something they made themselves and a few new friends to show it to.',
  'Community Hands': 'Community Hands was started by a group of Yarm neighbours after a storm left the riverside covered in litter. Twenty people turned up with bin bags on a Sunday morning, and by lunchtime the path was clear. They realised how much can change when people simply show up together, and they decided to keep going.\n\nNow the group organises regular clean-ups, food bank collections, garden makeovers for older residents and help at local charity events. Every activity is short, practical and friendly, and you can join for one hour or the whole day. Gloves, tools and tea are always provided. It is a simple way to meet people who care about the same place you do.',
  'Sunday Table': 'Sunday Table started when a few people new to Stockton admitted they rarely ate a proper meal with anyone else. One of them offered to cook a big pot of curry for whoever wanted to come, and eleven strangers sat down together. By the end of the evening they had planned the next one.\n\nEach gathering has a theme, from home-style dishes from members\' countries to simple soup and bread nights. Some people cook, some bring a drink, and some just bring themselves. Conversation is the main ingredient. Whether you have lived here for years or arrived last week, there is always a seat at the table and someone happy to make room for you.',
  'Faith & Fellowship': 'Faith & Fellowship is a small, welcoming community in Middlesbrough for people who want to share encouragement, friendship and a sense of purpose. It began as a weekly gathering in a community hall and has grown into a group that meets for conversation, quiet reflection and practical ways of serving others.\n\nMembers come from many backgrounds and stages of life. Some are exploring questions of faith for the first time; others have belonged to a community for many years. Everyone is treated with kindness and respect. As well as regular meet-ups, the group supports local causes through volunteering and fundraising. Visitors are always welcome to come along and see what it is like before deciding whether to join.',
  'Tyneside Book & Coffee Club': 'We started as four friends swapping paperbacks in a café on Grey Street, arguing happily about endings over flat whites. Other customers kept joining the conversation, so we picked a monthly book, booked a corner table and invited anyone who wanted to come.\n\nToday the club reads everything from crime thrillers and classics to memoirs and new fiction, chosen by members in turn. You do not have to finish the book to come along, and quiet readers are just as welcome as keen debaters. Meetings are relaxed, the coffee is good, and many members say it is the evening they look forward to most each month.',
  'Leeds Board Gamers': 'Leeds Board Gamers was started by Sara in a city-centre café with six people and one well-worn box of Catan. The first night ran two hours over because nobody wanted to leave. Within a year the group had outgrown the café, and it now fills a hall every fortnight with more than forty members.\n\nThere is a game for everyone, from quick party games to long strategy campaigns, and someone is always happy to teach the rules. Beginners have their own table on the first evening of each month. Bring a friend, bring a game if you have one, or simply bring yourself and your competitive streak.',
  'Durham Photo Walks': 'Durham Photo Walks was started by Tom, a local photographer, who wanted to help people slow down and see their city differently. Each walk follows a different route, from the cathedral at golden hour to quiet riverside paths and busy market streets, with time to stop, look and take pictures.\n\nYou can bring a professional camera or just your phone; both are welcome. Tom shares simple tips on light and composition along the way, and members share their favourite shots in the group afterwards. It is part photography lesson, part gentle walk, and a lovely way to meet people who notice the small details.'
};

/** Gives the demo communities their fuller stories, unless an organizer has already written a longer one. */
function ensureDemoStories(db) {
  const upd = db.prepare('UPDATE communities SET story = ? WHERE name = ? AND length(COALESCE(story, \'\')) < 400');
  for (const [name, story] of Object.entries(DEMO_STORIES)) upd.run(story, name);
}

/** Two open reports for the admin's moderation queue, so the demo has something to review. Added once. */
function ensureDemoReports(db, ownerId) {
  if (db.prepare('SELECT 1 FROM reports LIMIT 1').get()) return;
  const reporters = db.prepare("SELECT id FROM users WHERE role = 'participant' AND email LIKE '%@demo.communityconnect.local' ORDER BY id LIMIT 2").all();
  const ev = db.prepare(`SELECT e.id FROM events e JOIN communities c ON c.id = e.community_id
    WHERE c.owner_id != ? AND e.status = 'published' AND e.hidden_at IS NULL AND e.event_date > ? ORDER BY e.event_date, e.id LIMIT 1`).get(ownerId, isoDate(2));
  if (!ev || reporters.length < 2) return;
  const add = db.prepare("INSERT INTO reports(reporter_id, event_id, reason, details, status, created_at) VALUES(?, ?, ?, ?, 'open', datetime('now', ?))");
  add.run(reporters[0].id, ev.id, 'misleading', 'The meeting point in the description does not match the venue on the map, so people may go to the wrong place.', '-5 hours');
  add.run(reporters[1].id, ev.id, 'other', 'The price went up the day after I looked at it. Please check this is allowed.', '-2 hours');
}

function refreshDemoExtras(db, feePercent = 10) {
  const owner = db.prepare("SELECT id FROM users WHERE email = 'demo-organizer@communityconnect.local'").get();
  if (!owner) return;
  if (!refreshDemoExtras.done) { refreshDemoExtras.done = new WeakSet(); }
  if (!refreshDemoExtras.done.has(db)) { ensureDemoContent(db, owner, feePercent); ensureDemoReports(db, owner.id); ensureDemoStories(db); ensureDemoShop(db); if (process.env.UNIFY_DEMO_TICKETS !== '0') ensureUnifiedTickets(db); refreshDemoExtras.done.add(db); }
  const tc = db.prepare("SELECT id FROM communities WHERE name = 'Teesside Tech Collective' AND owner_id = ?").get(owner.id);
  const nowD = new Date();
  const nowLocal = localStamp(nowD);
  const nextSlot = isoDate(nowD.getHours() < 17 ? 0 : 1);
  if (tc) {
    const open = db.prepare("SELECT id, event_date, event_time FROM events WHERE community_id = ? AND name = 'Open Evening & Networking'").get(tc.id);
    if (!open) {
      const r = db.prepare(`INSERT INTO events(community_id, name, event_date, event_time, venue, description, image_url, price_pence, capacity, featured, status, created_at)
        VALUES(?, 'Open Evening & Networking', ?, '19:30', 'Teesside University Campus Heart', 'Meet the community, see live demos and network. Show the QR code on your e-ticket at the door to check in.', 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1200&q=80', 400, 40, 1, 'published', datetime('now'))`)
        .run(tc.id, nextSlot);
      db.prepare("INSERT OR IGNORE INTO event_promo_codes(event_id, code, percent_off, max_uses, created_at) VALUES(?, 'OPEN50', 50, 20, datetime('now'))").run(r.lastInsertRowid);
      // A few members already have tickets, so the door check-in screen shows real numbers.
      const members = db.prepare('SELECT user_id FROM memberships WHERE community_id = ? ORDER BY user_id LIMIT 9').all(tc.id);
      const reg = db.prepare(`INSERT OR IGNORE INTO event_registrations(user_id, event_id, registered_at, amount_pence, ticket_type, list_price_pence, payment_status, payment_ref, paid_at)
        VALUES(?, ?, datetime('now', ?), 400, 'standard', 400, 'paid', ?, datetime('now', ?))`);
      members.forEach((m, i) => reg.run(m.user_id, r.lastInsertRowid, `-${i + 1} hours`, `seed_open_${m.user_id}`, `-${i + 1} hours`));
    } else if (`${open.event_date}T${open.event_time}` < nowLocal) {
      db.prepare("UPDATE events SET event_date = ?, event_time = '19:30' WHERE id = ?").run(nextSlot, open.id);
    }
  }
  db.prepare("UPDATE events SET featured = 1 WHERE name = 'Build Something Weekend' AND community_id IN (SELECT id FROM communities WHERE owner_id = ?)").run(owner.id);
  const book = db.prepare("SELECT id, flash_until, event_date, event_time FROM events WHERE name = 'November Book Night' AND community_id IN (SELECT id FROM communities WHERE owner_id = ?)").get(owner.id);
  const soon = localStamp(new Date(Date.now() + 3 * 3600e3));
  if (book && `${book.event_date}T${book.event_time}` > nowLocal && (!book.flash_until || book.flash_until < soon)) {
    // ends at 23:59 tomorrow, so there is always a live countdown of at least 3 hours
    db.prepare('UPDATE events SET flash_percent = 40, flash_until = ? WHERE id = ?').run(`${isoDate(1)}T23:59`, book.id);
  }
  fillEndTimes(db);
}

module.exports = { openDatabase, migrate, ensureCodes, refreshDemoExtras, ensureFees, ensureAdmin };
