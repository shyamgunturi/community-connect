'use strict';
/**
 * Browser end-to-end test (optional). Drives the real UI in Chromium.
 *   npm install --no-save playwright && npx playwright install chromium
 *   node test/e2e.browser.js
 * Uses a temporary database and a fake geocoder; screenshots are written to test/screenshots/.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startFakeGeocoder, startServer, tempDir, removeDir, isoDate } = require('./helpers');
const Database = require('better-sqlite3');

const SHOTS = path.join(__dirname, 'screenshots');
fs.rmSync(SHOTS, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
let currentPage = null;
async function step(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t }); console.log(`  ✔ ${name}`); }
  catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`  ✘ ${name}\n      ${e.message.split('\n')[0]}`);
    try {
      const pages = currentPage.context().pages();
      for (const [i, pg] of pages.entries()) { await pg.screenshot({ path: path.join(SHOTS, `FAILED-${results.length}-${i}.png`), fullPage: true }); console.log(`      page ${i} url: ${pg.url()}`); }
      console.log('      ' + (e.stack || '').split('\n').filter(l => l.includes('e2e.browser.js')).slice(0, 2).join(' | '));
    } catch { /* ignore */ }
  }
}

/** Writes a real landscape PNG (no dependencies) to test photo upload and full-image display. */
function makePng(file, w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      const border = x < 12 || y < 12 || x >= w - 12 || y >= h - 12; // red border proves nothing is cropped
      raw[i] = border ? 220 : 23 + (x / w) * 120; raw[i + 1] = border ? 40 : 107 + (y / h) * 100; raw[i + 2] = border ? 40 : 98;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

(async () => {
  const geo = await startFakeGeocoder();
  const dir = tempDir();
  const srv = await startServer({ dir, geocoderUrl: geo.url, env: { UNIFY_DEMO_TICKETS: '0' } });
  const BASE = srv.base;
  const photoFile = path.join(dir, 'wide-photo.png');
  makePng(photoFile, 1200, 500);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  // v14.1: organizers get a congratulations pop-up after creating a community or event, saving what people get and
  // publishing. Steps below check its words where it matters; before any other action it is closed, as a person would.
  await page.addLocatorHandler(page.locator('#ccModal .org-pop'), async () => { await page.click('#ccModal [data-modal-close]'); });
  const sawPop = re => page.waitForFunction(src => new RegExp(src).test(document.documentElement.dataset.celebrations || ''), re.source);
  currentPage = page;
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|ERR_|net::/.test(m.text())) pageErrors.push(m.text()); });
  page.on('dialog', d => d.accept());
  const shot = async (name, p = page) => p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
  let hackId = 0;
  const noOverflow = async (p = page) => {
    const r = await p.evaluate(() => {
      const W = window.innerWidth, culprits = [];
      document.querySelectorAll('body *').forEach(el => { const b = el.getBoundingClientRect(); if (b.width && b.right > W + 1 && getComputedStyle(el).position !== 'fixed') culprits.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`); });
      return { o: document.documentElement.scrollWidth - W, culprits: culprits.slice(0, 4), url: location.pathname + location.hash };
    });
    assert.ok(r.o <= 1, `horizontal overflow ${r.o}px on ${r.url}: ${r.culprits.join(', ')}`);
  };
  // Read from the database, so drafts (which are not public) can be found too.
  const eventIdByName = async name => { const db = new Database(path.join(dir, 'test.sqlite')); try { return db.prepare('SELECT id FROM events WHERE name = ? ORDER BY id DESC LIMIT 1').get(name).id; } finally { db.close(); } };
  const payByCard = async (number = '4242 4242 4242 4242') => {
    await page.waitForURL(/checkout\.html/);
    await page.waitForSelector('#payBtn:has-text("Pay £")');
    await page.fill('#cardNumber', number);
    await page.fill('#cardExpiry', '12/35');
    await page.fill('#cardCvc', '123');
    await page.click('#payBtn');
  };
  const count = async () => page.locator('#communityGrid .community-card').count();

  console.log('\nVisitor');
  await step('homepage loads with design and public events (no login)', async () => {
    await page.goto(BASE + '/');
    await page.waitForSelector('#homeEventGrid .event-card');
    assert.match(await page.textContent('.hero-v2 h1'), /Your people are/);
    assert.ok(await page.locator('#homeEventGrid .event-card').count() >= 1);
    await shot('01-home-desktop');
  });
  await step('explore communities without an account', async () => {
    await page.click('#exploreBtn');
    await page.waitForSelector('#communityGrid .community-card:not(.skeleton)');
    assert.equal(await count(), 9);
    assert.ok(await page.isDisabled('#distanceRange'), 'distance disabled until a location is chosen');
  });
  await step('failed external images fall back to the placeholder', async () => {
    await page.waitForTimeout(800);
    const srcs = await page.$$eval('#communityGrid .photo-main', imgs => imgs.map(i => [i.currentSrc || i.src, i.naturalWidth]));
    assert.ok(srcs.every(([, w]) => w > 0), 'every card shows an image (photo or fallback)');
  });
  await step('town autocomplete → select suggestion → distance search', async () => {
    await page.fill('#locationSearch', 'Middles');
    await page.waitForSelector('#locationSuggestions .suggestion');
    assert.match(await page.textContent('#locationSuggestions'), /Middlesbrough/);
    await page.click('#locationSuggestions .suggestion >> nth=0');
    await page.waitForFunction(() => /Within 10 miles of Middlesbrough/.test(document.getElementById('resultsSummary').textContent));
    await page.waitForSelector('#communityGrid .community-card:not(.skeleton)');
    const d = await page.$$eval('#communityGrid .community-meta strong', els => els.map(e => parseFloat(e.textContent)));
    assert.ok(d.length >= 4 && d.every(x => x <= 10), `distances ${d}`);
    assert.deepEqual(d, [...d].sort((a, b) => a - b), 'nearest first');
    assert.ok(!(await page.textContent('#communityGrid')).includes('Tyneside'), 'Newcastle not within 10 miles');
    await shot('02-discovery-search');
  });
  await step('distance filter changes the results', async () => {
    const at10 = await count();
    await page.locator('#distanceRange').fill('50');
    await page.waitForFunction(() => /Within 50 miles/.test(document.getElementById('resultsSummary').textContent));
    await page.waitForFunction(n => document.querySelectorAll('#communityGrid .community-card:not(.skeleton)').length > n, at10);
    assert.ok((await page.textContent('#communityGrid')).includes('Tyneside'));
    await page.locator('#distanceRange').fill('1');
    await page.waitForFunction(() => /Within 1 mile of/.test(document.getElementById('resultsSummary').textContent));
    await page.waitForTimeout(400);
    assert.ok((await count()) < at10, 'fewer communities within 1 mile');
    await page.locator('#distanceRange').fill('10');
    await page.waitForTimeout(500);
  });
  await step('category filter', async () => {
    await page.selectOption('#categoryFilter', 'Technology');
    await page.waitForFunction(() => /Technology/.test(document.getElementById('resultsSummary').textContent));
    await page.waitForTimeout(300);
    const cats = await page.$$eval('#communityGrid .category-tag', els => els.map(e => e.textContent));
    assert.ok(cats.length >= 1 && cats.every(c => c === 'Technology'));
    await page.selectOption('#categoryFilter', 'all');
    await page.waitForTimeout(300);
  });
  await step('postcode search via suggestion', async () => {
    await page.fill('#locationSearch', 'TS1 3BX');
    await page.waitForSelector('#locationSuggestions .suggestion');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /TS1 3BX/.test(document.getElementById('resultsSummary').textContent));
  });
  await step('invalid postcode shows a helpful message', async () => {
    await page.fill('#locationSearch', 'ZZ99 9ZZ');
    await page.click('#searchLocationBtn');
    await page.waitForFunction(() => /could not find that postcode/i.test(document.getElementById('locationStatus').textContent));
    assert.match(await page.getAttribute('#locationStatus', 'class'), /is-error/);
  });
  await step('network error while loading communities is reported with retry', async () => {
    await page.route('**/api/communities?*', r => r.abort());
    await page.selectOption('#categoryFilter', 'Social');
    await page.waitForFunction(() => /could not reach/i.test(document.getElementById('emptyText').textContent));
    assert.ok(await page.isVisible('#retryCommunities'));
    await page.unroute('**/api/communities?*');
    await page.click('#retryCommunities');
    await page.waitForSelector('#communityGrid .community-card:not(.skeleton)');
    await page.selectOption('#categoryFilter', 'all');
    await page.waitForTimeout(300);
  });

  console.log('\nTest A — organizer (UI)');
  await step('logged out, "For organizers" explains what you can do and asks you to sign up (no greyed-out forms)', async () => {
    assert.equal(await page.$$eval('header .top-nav a', a => a.map(x => x.textContent).join('|')), 'Home|Explore|Events|For organizers', 'visitor menu');
    await page.click('header .top-nav a[data-nav=organizer]');
    await page.waitForSelector('#orgLanding:not(.hidden)');
    assert.ok(await page.isHidden('#organizerView .organizer-layout'), 'no forms until you have an organizer account');
    assert.match(await page.textContent('#orgLanding'), /Create your community[\s\S]*Sell tickets or a product[\s\S]*Get paid online[\s\S]*Scan QR codes/);
    await shot('02b-organizer-landing');
    await page.click('#orgLandingRegister');
    await page.waitForSelector('#authModal:not(.hidden)');
    assert.equal(await page.isChecked('input[name=authRole][value=organizer]'), true);
  });
  await step('register organizer with validation errors first', async () => {
    await page.fill('#authName', 'Olivia Organizer');
    await page.fill('#authEmail', 'olivia@example.com');
    await page.fill('#authPassword', 'short');
    await page.click('#authSubmit');
    await page.waitForFunction(() => /at least 8 characters/.test(document.getElementById('authMessage').textContent));
    await page.fill('#authPassword', 'Organise123');
    await page.click('#authSubmit');
    await page.waitForSelector('#authModal.hidden', { state: 'attached' });
    await page.waitForSelector('#organizerStats:not(.hidden)');
    assert.match(await page.textContent('#accountSlot'), /Olivia/);
  });
  await step('create community with autocomplete location and uploaded photo', async () => {
    await page.fill('#communityName', 'Linthorpe Coders');
    await page.selectOption('#communityCategory', 'Technology');
    await page.fill('#communityDescription', 'Weekly coding evenings for all levels.');
    await page.fill('#communityStory', 'We started in a café in 2024 and now meet every Thursday.');
    await page.fill('#communityTown', 'Middles');
    await page.waitForSelector('#communityTownSuggestions .suggestion');
    await page.click('#communityTownSuggestions .suggestion >> nth=0');
    assert.equal(await page.inputValue('#communityTown'), 'Middlesbrough');
    assert.equal(await page.inputValue('#communityLatitude'), '54.5742');
    await page.fill('#communityAddress', 'Linthorpe Road');
    await page.setInputFiles('[data-photo-field=community] [data-photo-file]', photoFile);
    await page.waitForFunction(() => /^\/uploads\//.test(document.getElementById('communityImage').value));
    await shot('03-organizer-create-community');
    await page.click('#communitySubmit');
    await sawPop(/COMMUNITY CREATED: Congratulations, “Linthorpe Coders” is live!/);
    await page.waitForFunction(() => /visible in public discovery/.test(document.getElementById('communityMessage').textContent));
    await page.click('[data-panel=manageCommunityPanel]');
    assert.match(await page.textContent('#organizerCommunities'), /Linthorpe Coders/);
  });
  await step('event validation: past date is rejected with a clear message', async () => {
    await page.click('[data-panel=createEventPanel]');
    await page.selectOption('#eventCommunity', { label: 'Linthorpe Coders' });
    await page.fill('#eventName', 'Intro to JavaScript');
    await page.fill('#eventDate', '2020-01-01');
    await page.fill('#eventTime', '18:30');
    await page.fill('#eventEndTime', '20:30');
    await page.fill('#eventVenue', 'Linthorpe Library');
    assert.equal(await page.textContent('#eventSubmit'), 'Save', 'the button saves; it does not publish');
    await page.click('#eventSubmit');
    await page.waitForFunction(() => /cannot be in the past/.test(document.getElementById('eventMessage').textContent));
    assert.match(await page.getAttribute('#eventDate', 'class') || '', /field-error/);
  });
  await step('save → back to My events as an unpublished draft → say what people get (£5 ticket) → switch to Published', async () => {
    await page.fill('#eventDate', isoDate(7));
    await page.fill('#eventDescription', 'Bring a laptop. Tea provided.');
    assert.ok(await page.isVisible('.product-note'), 'the form says price and discounts come next');
    assert.equal(await page.isVisible('#eventPrice'), false, 'no old ticket-price fields on a new event');
    await page.click('#eventSubmit');
    await sawPop(/EVENT CREATED: Congratulations, you created “Intro to JavaScript”!/);
    // Saving goes back to the event summary, not to a new form.
    await page.waitForSelector('#organizerEventsPanel:not(.hidden)');
    const item = page.locator('#organizerEventList .manage-item', { hasText: 'Intro to JavaScript' });
    await item.waitFor();
    assert.match(await item.textContent(), /Draft · only you can see it/);
    assert.match(await item.textContent(), /To publish, add: what people get/);
    assert.match(await item.textContent(), /18:30–20:30/);
    assert.equal(await item.locator('[data-publish]').isDisabled(), true, 'cannot publish until it is complete');
    const id = await eventIdByName('Intro to JavaScript');
    assert.equal(await page.evaluate(async i => (await fetch(`/api/events/${i}`)).status, id), 404, 'a visitor without the organizer login cannot open a draft');
    assert.equal(await page.evaluate(async i => (await (await fetch('/api/events/public')).json()).events.some(e => e.id === i), id), false, 'not listed for participants');
    await item.locator('[data-product]').click();
    await page.waitForSelector('#productPanel:not(.hidden)');
    await page.check('input[name=item_kind][value=ticket]');
    assert.equal(await page.inputValue('#prodName'), 'Ticket');
    assert.equal(await page.inputValue('#prodMax'), '1');
    assert.equal(await page.isChecked('input[name=payment_mode][value=online]'), true, 'pay by card is the default');
    assert.equal(await page.locator('input[name=community_mode]').count(), 2, 'one group discount: on or off');
    await page.fill('#prodPrice', '5');
    await page.fill('#prodStock', '20');
    await shot('04a-what-people-get');
    await page.click('#productSubmit');
    await page.waitForSelector('#organizerEventsPanel:not(.hidden)');
    await page.waitForFunction(() => /Intro to JavaScript[\s\S]*Ready to publish/.test(document.getElementById('organizerEventList').textContent));
    const sw = page.locator('#organizerEventList .manage-item', { hasText: 'Intro to JavaScript' }).locator('.publish-switch');
    assert.equal(await sw.locator('[data-publish]').isDisabled(), false);
    await shot('04b-draft-ready-to-publish');
    await sw.click();
    await page.waitForFunction(() => /is published/.test(document.getElementById('toast').textContent));
    await sawPop(/EVENT PUBLISHED: Congratulations, “Intro to JavaScript” is live!/);
    await page.waitForFunction(() => /Intro to JavaScript[\s\S]*● Published/.test(document.getElementById('organizerEventList').textContent));
    assert.equal(await page.evaluate(async i => (await (await fetch('/api/events/public')).json()).events.some(e => e.id === i), id), true, 'now visible to everyone');
    await shot('04-organizer-events');
  });
  await step('organizer sees only organizer menus and cannot use the participant space', async () => {
    assert.equal(await page.$$eval('header .top-nav a', a => a.map(x => x.textContent).join('|')), 'Dashboard|My communities|My events|Scan tickets|Analytics', 'organizer menu');
    await page.goto(BASE + '/index.html#discover');
    await page.waitForFunction(() => /signed in as an organizer/.test(document.getElementById('toast').textContent));
    assert.ok(await page.isVisible('#organizerView'));
    await page.click('header .top-nav a[data-nav=my-events]');
    await page.waitForSelector('#organizerEventsPanel:not(.hidden)');
  });
  await step('new community is in public discovery and events after logout', async () => {
    await page.click('#logoutBtn');
    await page.click('header .top-nav a[data-nav=events]');
    await page.waitForFunction(() => /Intro to JavaScript/.test(document.getElementById('publicEvents').textContent));
    await page.waitForFunction(() => /Linthorpe Coders/.test(document.getElementById('communityGrid').textContent), null, { timeout: 15000 });
  });

  console.log('\nTest B — participant (UI)');
  let communityUrl;
  await step('open community story: full photo shown uncropped', async () => {
    const card = page.locator('.community-card', { hasText: 'Linthorpe Coders' });
    await card.locator('a.join-btn').click();
    await page.waitForSelector('#communityContent h1:has-text("Linthorpe Coders")');
    communityUrl = page.url();
    assert.match(await page.textContent('#communityContent'), /We started in a café/);
    const img = await page.$eval('#communityContent .photo-main', i => ({ fit: getComputedStyle(i).objectFit, w: i.naturalWidth, h: i.naturalHeight, src: i.getAttribute('src') }));
    assert.equal(img.fit, 'contain');
    assert.ok(img.src.startsWith('/uploads/') && img.w > 0, 'uploaded photo loads from the server');
    await shot('05-community-story');
  });
  await step('join (button at the top) → asked to register → account created → welcome page for the community', async () => {
    assert.ok(await page.isVisible('#joinTop'), 'join button at the top of the page');
    await page.click('#joinTop');
    await page.waitForSelector('#communityAuth:not(.hidden)');
    await page.fill('#authName', 'Priya Participant');
    await page.fill('#authEmail', 'priya@example.com');
    await page.fill('#authPassword', 'Participate1');
    await page.click('#authSubmit');
    await page.waitForURL(/my-community\.html\?id=\d+/);
    await page.waitForSelector('.member-hero');
    // Celebration pop-up first, pointing to the story and then the events.
    await page.waitForSelector('#ccModal .welcome-pop');
    assert.match(await page.textContent('#ccModal'), /YOU'RE IN![\s\S]*Welcome to Linthorpe Coders, Priya![\s\S]*Read our story/);
    await shot('05a-welcome-popup');
    await page.click('#ccModal [data-go="story"]');
    await page.waitForSelector('#ccModal', { state: 'detached' });
    assert.match(await page.textContent('.member-hero'), /You just joined[\s\S]*Welcome to Linthorpe Coders, Priya![\s\S]*1 member/);
    assert.match(await page.textContent('.story-card'), /OUR STORY[\s\S]*At a glance[\s\S]*Where we meet[\s\S]*including you/);
    const order = await page.$$eval('.member-hero, .story-card, .next-steps, .member-events', els => els.map(e => e.className.split(' ')[0]));
    assert.deepEqual(order, ['member-hero', 'story-card', 'next-steps', 'member-events'], 'story comes before the steps and events');
    assert.match(await page.textContent('.next-steps'), /Join the community[\s\S]*Book a place at an event[\s\S]*Show your ticket at the door/);
    assert.match(await page.textContent('.member-events'), /Intro to JavaScript[\s\S]*Get a ticket · £5/);
    assert.equal(await page.$$eval('header .top-nav a', a => a.map(x => x.textContent).join('|')), 'Home|Explore|Events', 'participant menu');
    // Their own things live in the "Your space" bar, with counts and the credits balance.
    await page.waitForSelector('#myBar .mb-credits');
    assert.match(await page.textContent('#myBar'), /My page[\s\S]*My communities[\s\S]*My tickets[\s\S]*My orders[\s\S]*Credits/);
    assert.ok(await page.$('#creditChip'), 'credits badge in the header');
    await shot('05b-welcome-community');
  });
  await step('buy a ticket from the community page → pay by card → "You\'re going" page', async () => {
    await page.click('.member-event a:has-text("Get a ticket")');
    await page.waitForSelector('#eventContent h1:has-text("Intro to JavaScript")');
    for (const t of ['Linthorpe Coders', '18:30', 'Linthorpe Library', 'Bring a laptop']) assert.ok((await page.textContent('#eventContent')).includes(t), t);
    await page.waitForSelector('#placeOrder');
    assert.match(await page.textContent('#placeOrder'), /£5/);
    await page.click('#placeOrder');
    await payByCard();
    await page.waitForURL(/going\.html\?event=\d+&paid=1/);
    await page.waitForSelector('.going-hero');
    await page.waitForSelector('.qr-ticket svg');
    assert.match(await page.textContent('#goingPage'), /You're going to Intro to JavaScript![\s\S]*1 × Ticket · £5(\.00)? paid[\s\S]*On the day/);
    await shot('06-event-registered');
  });
  await step('My page shows the ticket and the community', async () => {
    await page.click('a:has-text("Go to my page")');
    await page.waitForSelector('.me-hello');
    assert.match(await page.textContent('#tickets'), /Intro to JavaScript/);
    assert.match(await page.textContent('#communities'), /Linthorpe Coders/);
    await shot('07-participant-dashboard');
  });
  await step('persistent login: reload keeps the participant signed in', async () => {
    await page.reload();
    await page.waitForSelector('#detailAccount .account-label');
    assert.match(await page.textContent('#detailAccount'), /Priya/);
  });
  await step('participant homepage is personal; organizer pages are not offered', async () => {
    await page.goto(BASE + '/index.html');
    await page.waitForSelector('#welcomeStrip:not(.hidden) .ws-next-card');
    assert.match(await page.textContent('#welcomeStrip'), /Hi Priya[\s\S]*YOUR NEXT EVENT[\s\S]*Intro to JavaScript/);
    assert.ok(await page.isHidden('#heroSection'), 'visitor introduction hidden');
    await page.goto(BASE + '/index.html#organizer');
    await page.waitForFunction(() => /signed in as a participant/.test(document.getElementById('toast').textContent));
    assert.ok(await page.isHidden('#organizerView'));
  });

  console.log('\nEvent journey for a new visitor (requirement 8)');
  await step('visitor → event → register account → join community → register', async () => {
    await page.click('#logoutBtn');
    await page.goto(BASE + '/index.html#events');
    await page.waitForSelector('#publicEvents .event-card');
    await page.locator('#publicEvents .event-card', { hasText: 'Intro to JavaScript' }).locator('a.join-btn').click();
    await page.waitForSelector('#placeOrder');
    const eventUrl = page.url();
    await page.click('#placeOrder');
    await page.waitForSelector('#authName');
    await page.fill('#authName', 'Sam Second');
    await page.fill('#authEmail', 'sam@example.com');
    await page.fill('#authPassword', 'Participate2');
    await page.click('#authSubmit');
    await page.waitForSelector('.my-bar #myBar, #myBar', { state: 'attached' });
    await page.waitForSelector('#placeOrder');
    await page.click('#placeOrder');
    await payByCard('4000 0000 0000 0002');
    await page.waitForFunction(() => /declined/.test(document.getElementById('payMessage').textContent));
    await payByCard();
    await page.waitForSelector('.qr-ticket svg');
    await page.goto(eventUrl);
    await page.waitForSelector('#shopOrder #orderCard');
    assert.match(await page.textContent('#shopOrder'), /Paid/);
  });
  await step('duplicate email shows an error on the detail page form', async () => {
    await page.click('#detailLogout');
    await page.waitForSelector('#placeOrder');
    await page.click('#placeOrder'); // a visitor ordering is asked to create an account
    await page.fill('#authName', 'Copy Cat');
    await page.fill('#authEmail', 'SAM@example.com');
    await page.fill('#authPassword', 'Participate2');
    await page.click('#authSubmit');
    await page.waitForFunction(() => /already exists/.test(document.getElementById('authMessage').textContent));
  });
  await step('wrong password and organizer login are explained', async () => {
    await page.click('#authToggle');
    await page.fill('#authEmail', 'sam@example.com');
    await page.fill('#authPassword', 'WrongPass9');
    await page.click('#authSubmit');
    await page.waitForFunction(() => /incorrect/.test(document.getElementById('authMessage').textContent));
    await page.fill('#authEmail', 'olivia@example.com');
    await page.fill('#authPassword', 'Organise123');
    await page.click('#authSubmit');
    await page.waitForFunction(() => /organizer account/.test(document.getElementById('authMessage').textContent));
  });
  await step('invalid community and event links show a not-found page', async () => {
    await page.goto(BASE + '/community.html?id=999999');
    await page.waitForSelector('#communityContent h1:has-text("Community not found")');
    await page.goto(BASE + '/event.html?id=abc');
    await page.waitForSelector('#eventContent h1:has-text("Event not found")');
  });

  console.log('\nTest C — persistence (restart server, log in again)');
  await step('restart server and log back in; data still there', async () => {
    await srv.stop();
    const again = await startServer({ dir, geocoderUrl: geo.url, env: { PORT: new URL(BASE).port, UNIFY_DEMO_TICKETS: '0' } });
    srv.stop = again.stop;
    await page.goto(BASE + '/index.html');
    await page.click('#loginBtn');
    await page.fill('#authEmail', 'priya@example.com');
    await page.fill('#authPassword', 'Participate1');
    await page.click('#authSubmit');
    await page.waitForSelector('#welcomeStrip:not(.hidden) .ws-next-card');
    await page.goto(BASE + '/me.html');
    await page.waitForSelector('#communities');
    assert.match(await page.textContent('#communities'), /Linthorpe Coders/);
    assert.match(await page.textContent('#tickets'), /Intro to JavaScript/);
  });


  console.log('\nNew features — analytics, run again, attendance, ratings');
  const login = async (email, pw) => {
    await page.goto(BASE + '/index.html');
    if (await page.isVisible('#logoutBtn')) { await page.click('#logoutBtn'); }
    await page.click('#loginBtn');
    await page.fill('#authEmail', email);
    await page.fill('#authPassword', pw);
    await page.click('#authSubmit');
    await page.waitForSelector('#authModal.hidden', { state: 'attached' });
  };
  await step('event page shows the ticket price, places left and Add to calendar', async () => {
    await page.goto(BASE + `/event.html?id=${await eventIdByName('Intro to JavaScript')}`);
    await page.waitForSelector('#eventContent h1:has-text("Intro to JavaScript")');
    const t = await page.textContent('#eventContent');
    assert.match(t, /TICKET[\s\S]*£5/i);
    assert.ok(await page.locator('.countdown-banner [data-countdown]').count() >= 1, 'event-start countdown shown');
    assert.match(t, /18 of 20 left/);
    const href = await page.getAttribute('.event-tools .cal-menu a[download]', 'href');
    const ics = await (await fetch(BASE + href)).text();
    assert.match(ics, /SUMMARY:Intro to JavaScript/);
  });
  await step('demo organizer opens straight onto the analytics dashboard with graphs', async () => {
    await login('demo-organizer@communityconnect.local', 'Demo12345');
    await page.waitForSelector('#analyticsPanel:not(.hidden) #chartPerEvent svg');
    assert.equal(await page.locator('#analyticsContent svg').count(), 4, 'per-event bars, revenue bars, monthly line, member line');
    assert.ok(await page.locator('#chartCommunity .viz-hrow').count() >= 5);
    assert.ok(await page.locator('#chartUpcoming .viz-hrow').count() >= 4);
    const kpis = await page.textContent('.kpi-row');
    assert.match(kpis, /Ticket revenue\s*£[\d,]+/);
    assert.match(kpis, /Attendance rate\s*\d+%/);
    assert.match(kpis, /★ \d/);
    await shot('14-analytics-dashboard');
  });
  await step('chart tooltip shows registered, attended, revenue and rating', async () => {
    const hit = (await page.$$('#chartPerEvent rect.viz-hit'))[2];
    await hit.scrollIntoViewIfNeeded();
    const bb = await hit.boundingBox();
    await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height - 30);
    await page.waitForSelector('.viz-tooltip.show');
    assert.match(await page.textContent('.viz-tooltip'), /Registered\s*\d+[\s\S]*Attended\s*\d+[\s\S]*% attended · £/);
    await page.mouse.move(5, 5);
  });
  await step('analytics period switch and CSV download', async () => {
    await page.selectOption('#analyticsMonths', '12');
    await page.waitForFunction(() => document.querySelectorAll('#chartRevenue .viz-label').length === 12);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exportCsv')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    assert.match(csv.split('\n')[0], /Event.*Registered.*Attended.*Revenue/);
    assert.ok(csv.split('\n').length >= 16);
  });
  await step('"Run again" copies a past event as an unpublished draft with no date, opened for editing', async () => {
    await page.click('[data-panel=organizerEventsPanel]');
    const item = page.locator('#organizerEventList .manage-item', { hasText: 'October Book Night' }).first();
    await item.locator('[data-repeat]').click();
    await page.waitForSelector('#createEventPanel:not(.hidden)');
    assert.match(await page.textContent('#eventFormTitle'), /Edit draft/);
    assert.equal(await page.inputValue('#eventDate'), '', 'no date on the copy');
    assert.equal(await page.inputValue('#eventName'), 'October Book Night');
    assert.match(await page.inputValue('#eventEndTime'), /^\d\d:\d\d$/, 'end time copied');
    await page.fill('#eventDate', isoDate(10));
    await page.click('#eventSubmit');
    await page.waitForSelector('#organizerEventsPanel:not(.hidden)');
    const copy = page.locator('#organizerEventList .manage-item.is-draft', { hasText: 'October Book Night' });
    await copy.waitFor();
    assert.equal(await copy.count(), 1);
    assert.match(await copy.textContent(), /Draft · only you can see it/);
    await copy.locator('.publish-switch').click();
    await page.waitForFunction(() => /is published/.test(document.getElementById('toast').textContent));
    const upcoming = page.locator('#organizerEventList .manage-item:not(.is-past):not(.is-draft)', { hasText: 'October Book Night' });
    await upcoming.first().waitFor();
    assert.match(await upcoming.first().textContent(), /0\/20 booked · £3/);
  });
  await step('edit an upcoming event: Save goes back to My events', async () => {
    await page.locator('#organizerEventList .manage-item:not(.is-past):not(.is-draft)', { hasText: 'October Book Night' }).locator('[data-edit-event]').click();
    assert.match(await page.textContent('#eventFormTitle'), /Edit/);
    await page.fill('#eventVenue', 'Newcastle City Library');
    await page.click('#eventSubmit');
    await page.waitForSelector('#organizerEventsPanel:not(.hidden)');
    await page.waitForFunction(() => /Newcastle City Library/.test(document.getElementById('organizerEventList').textContent));
    assert.match(await page.textContent('#toast'), /Changes saved/);
  });
  await step('record attendance for a past event (Priya attended)', async () => {
    // Priya registered for a past demo event (set directly, as if she booked before it happened).
    const db = new Database(path.join(dir, 'test.sqlite'));
    const ev = db.prepare("SELECT id FROM events WHERE name = 'October Book Night' ORDER BY event_date LIMIT 1").get();
    const priya = db.prepare("SELECT id FROM users WHERE email = 'priya@example.com'").get();
    db.prepare("INSERT OR IGNORE INTO event_registrations(user_id, event_id, registered_at, amount_pence) VALUES(?, ?, datetime('now'), 300)").run(priya.id, ev.id);
    db.close();
    await page.locator('#organizerEventList .manage-item.is-past', { hasText: 'October Book Night' }).locator('[data-attendance]').click();
    await page.waitForSelector('#attendancePanel:not(.hidden) .attendee');
    const before = Number(await page.textContent('#attCount'));
    const row = page.locator('.attendee', { hasText: 'Priya Participant' });
    await row.locator('input').check();
    await page.waitForFunction(n => Number(document.getElementById('attCount').textContent) === n + 1, before);
    await page.waitForSelector('.attendee.is-in:has-text("Priya Participant")');
    await shot('15-attendance');
  });
  await step('participant sees "Rate it" on My page, rates the event and gets picks', async () => {
    await login('priya@example.com', 'Participate1');
    await page.goto(BASE + '/me.html');
    await page.waitForSelector('.me-hello');
    assert.ok(await page.locator('.me-pick').count() >= 1, 'picked for you');
    await page.click('a:has-text("Rate it")');
    await page.waitForSelector('#feedbackForm');
    await page.click('[data-star="4"]');
    await page.fill('#feedbackComment', 'Lovely evening');
    await page.click('#feedbackForm button[type=submit]');
    await page.waitForFunction(() => /Thanks for your feedback/.test(document.getElementById('eventNote').textContent));
    assert.equal(await page.locator('.star.on').count(), 4);
    await shot('16-event-rating');
  });


  console.log('\nVersion 4 — early bird, promo codes, payments, countdown');
  await step('organizer adds an early-bird stage and a promo code (one kind of event)', async () => {
    await login('olivia@example.com', 'Organise123');
    await page.waitForSelector('#organizerStats:not(.hidden)');
    await page.click('[data-panel=createEventPanel]');
    await page.selectOption('#eventCommunity', { label: 'Linthorpe Coders' });
    await page.fill('#eventName', 'Hack Night');
    await page.fill('#eventDate', isoDate(14));
    await page.fill('#eventTime', '18:00');
    await page.fill('#eventEndTime', '21:00');
    await page.fill('#eventVenue', 'Studio 2');
    await page.click('#eventSubmit');
    await page.waitForSelector('#organizerEventsPanel:not(.hidden)');
    await page.locator('#organizerEventList .manage-item', { hasText: 'Hack Night' }).locator('[data-product]').click();
    await page.waitForSelector('#productPanel:not(.hidden)');
    await page.check('input[name=item_kind][value=ticket]');
    await page.fill('#prodPrice', '10');
    // Timeline: a later stage may not give more than an earlier one.
    await page.fill('[data-time-pct="0"]', '10');
    await page.fill('[data-time-until="0"]', `${isoDate(5)}T23:59`);
    await page.fill('[data-time-pct="1"]', '20');
    await page.fill('[data-time-until="1"]', `${isoDate(9)}T23:59`);
    await page.fill('[data-time-pct="2"]', '');
    await page.fill('[data-time-until="2"]', '');
    await page.click('#productSubmit');
    await page.waitForFunction(() => /bigger % off/.test(document.getElementById('productMessage').textContent));
    await page.fill('[data-time-pct="0"]', '40');
    await page.fill('[data-time-pct="1"]', '');
    await page.fill('[data-time-until="1"]', '');
    await page.click('#productSubmit');
    await page.waitForSelector('#organizerEventsPanel:not(.hidden)');
    const item = page.locator('#organizerEventList .manage-item', { hasText: 'Hack Night' });
    await item.waitFor();
    await item.locator('[data-promo]').click();
    await page.fill('#promoCode', 'student20');
    await page.fill('#promoPercent', '20');
    await page.click('#promoCreate button');
    await page.waitForSelector('#promoContent td:has-text("STUDENT20")');
    await shot('17-promo-codes');
    await page.click('[data-panel=organizerEventsPanel]');
    await page.locator('#organizerEventList .manage-item', { hasText: 'Hack Night' }).locator('.publish-switch').click();
    await page.waitForFunction(() => /is published/.test(document.getElementById('toast').textContent));
  });
  await step('visitor sees the early-bird timeline with a countdown on the event page and card', async () => {
    await page.click('#logoutBtn');
    await page.goto(BASE + `/event.html?id=${await eventIdByName('Hack Night')}`);
    await page.waitForSelector('.shop-timeline .tl-stage.is-now');
    assert.match(await page.textContent('.shop-timeline'), /Early bird[\s\S]*40% off[\s\S]*You are here[\s\S]*Normal price/);
    await page.waitForFunction(() => /\d/.test(document.querySelector('.tl-clock').textContent));
    const t1 = await page.textContent('.tl-clock');
    await page.waitForFunction(t => document.querySelector('.tl-clock').textContent !== t, t1, { timeout: 5000 }); // timer counts down
    assert.match(await page.textContent('#shopPrice'), /£6[\s\S]*£10[\s\S]*40% off/);
    await shot('18-early-bird-countdown');
    await page.goto(BASE + '/index.html#events');
    const card = page.locator('#publicEvents .event-card', { hasText: 'Hack Night' });
    await card.locator('.chip-timer').waitFor();
    assert.match(await card.textContent(), /Early bird 40% off/);
  });
  await step('participant buys an early-bird ticket with a promo code', async () => {
    await login('priya@example.com', 'Participate1');
    hackId = await eventIdByName('Hack Night');
    await page.goto(BASE + `/event.html?id=${hackId}`);
    await page.waitForSelector('#placeOrder');
    await page.fill('#promoInput', 'WRONG');
    await page.click('#promoForm button');
    await page.waitForFunction(() => /isn't valid/.test(document.getElementById('promoMsg').textContent));
    await page.fill('#promoInput', 'student20');
    await page.click('#promoForm button');
    await page.waitForFunction(() => /STUDENT20 applied/.test(document.getElementById('promoMsg').textContent));
    assert.match(await page.textContent('#priceBreak'), /−£1\.20[\s\S]*£4\.80/);
    await shot('19-ticket-options');
    await page.click('#placeOrder');
    await payByCard();
    await page.waitForSelector('.qr-ticket svg');
    await page.waitForSelector('.going-hero');
    assert.match(await page.textContent('#goingPage'), /1 × Ticket · £4\.80 paid/);
    await shot('20-e-ticket');
  });
  await step('organizer sees ticket sales by type and promo usage in analytics', async () => {
    await login('olivia@example.com', 'Organise123');
    await page.click('[data-panel=analyticsPanel]');
    await page.waitForSelector('#chartTicketTypes .viz-hrow');
    assert.match(await page.textContent('#chartTicketTypes'), /Early bird[\s\S]*£4\.80/);
    assert.match(await page.textContent('#chartPromos'), /STUDENT20 · Hack Night[\s\S]*1 used/);
  });

  console.log('\nv5: QR tickets, check-in, promotion, sharing, waitlist, notifications, map');
  let qrCode = '';
  await step('homepage shows Trending / Featured / Deals with badges and a flash-sale countdown', async () => {
    await page.evaluate(() => localStorage.clear()); // as a visitor (an organizer's home is their dashboard)
    await page.goto(BASE + '/');
    await page.waitForSelector('#promoGrid .event-card');
    await page.click('[data-promo-tab=deals]');
    await page.waitForSelector('#promoGrid .b-flash');
    assert.match(await page.textContent('#promoGrid'), /November Book Night[\s\S]*£1\.80/);
    await page.click('[data-promo-tab=featured]');
    await page.waitForSelector('#promoGrid .b-featured');
    await shot('30-home-promo');
  });
  await step('participant buys a ticket and gets a QR e-ticket, invite link and share buttons', async () => {
    await login('priya@example.com', 'Participate1');
    const openId = await eventIdByName('Open Evening & Networking');
    const tok = await page.evaluate(() => localStorage.getItem('cc_token'));
    const ev = await (await fetch(BASE + `/api/events/${openId}`)).json();
    await fetch(BASE + `/api/communities/${ev.event.community_id}/join`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` } });
    await page.goto(BASE + `/event.html?id=${openId}`);
    await page.waitForSelector('.share-bar .s-wa');
    await page.click('#buyTicket');
    await payByCard();
    await page.waitForSelector('.qr-ticket svg');
    qrCode = (await page.textContent('.qr-code-text')).trim();
    assert.match(qrCode, /^[a-f0-9]{24}$/);
    assert.match(await page.inputValue('.friend-link input'), /event\.html\?id=\d+&ref=[a-f0-9]{8}$/);
    await shot('31-qr-ticket');
    await page.goto(BASE + '/tickets.html');
    await page.waitForSelector('.ticket-entry');
    await page.locator('.ticket-entry', { hasText: 'Open Evening' }).locator('[data-full]').click();
    await page.waitForSelector('#ticketModal .qr-ticket svg');
    await shot('32-ticket-modal');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#ticketModal', { state: 'detached' });
  });
  await step('the notifications bell shows the ticket confirmation and a reminder', async () => {
    await page.waitForSelector('#ccBell:not(.hidden) #bellCount:not(.hidden)');
    await page.click('#bellBtn');
    // The "Starting soon" reminder only exists when Open Evening (tomorrow, 19:30) is within 24 hours of now.
    const ev = (await (await fetch(BASE + '/api/events/public')).json()).events.find(x => x.name.startsWith('Open Evening'));
    const soon = new Date(`${ev.event_date}T${ev.event_time}`).getTime() - Date.now() <= 864e5;
    await page.waitForFunction(soon2 => { const t = document.getElementById('bellList').textContent; return /You're going to Open Evening/.test(t) && (!soon2 || /Starting soon: Open Evening/.test(t)); }, soon);
    await shot('33-bell');
    await page.click('#bellReadAll');
    await page.waitForSelector('#bellCount.hidden', { state: 'attached' });
  });
  await step('organizer scans the QR code: checked in, then "already checked in"', async () => {
    await login('demo-organizer@communityconnect.local', 'Demo12345');
    await page.goto(BASE + `/checkin.html?code=${qrCode}`);
    await page.waitForSelector('.checkin-result.is-ok');
    assert.match(await page.textContent('.checkin-result'), /Welcome, Priya[\s\S]*of 10 checked in/);
    await shot('34-checkin-ok');
    await page.fill('#manualCode', `${BASE}/checkin.html?code=${qrCode}`);
    await page.click('#manualForm button');
    await page.waitForSelector('.checkin-result.is-warn');
    await page.fill('#manualCode', 'nonsense');
    await page.click('#manualForm button');
    await page.waitForSelector('.checkin-result.is-bad');
  });
  await step('organizer starts a flash sale from My events', async () => {
    await page.goto(BASE + '/#organizer');
    await page.click('[data-panel=organizerEventsPanel]');
    const item = page.locator('.manage-item', { hasText: 'Build Something Weekend' });
    await item.locator('[data-flash]').click();
    await item.locator('select[name=percent]').selectOption('50');
    await item.locator('.flash-form button[type=submit]').click();
    await page.waitForSelector('.manage-item:has-text("Build Something Weekend") [data-flash].is-on');
    const e = await (await fetch(BASE + `/api/events/${await eventIdByName('Build Something Weekend')}`)).json();
    assert.equal(e.event.ticket_type_now, 'flash_sale');
    await shot('35-flash-sale');
  });
  await step('discovery map view shows community pins with a popup', async () => {
    await page.evaluate(() => localStorage.clear()); // as a visitor
    await page.goto('about:blank');
    await page.goto(BASE + '/#discover');
    await page.waitForSelector('#communityGrid .community-card:not(.skeleton)');
    await page.click('[data-view-mode=map]');
    await page.waitForSelector('.map-pin');
    assert.ok(await page.locator('.map-pin').count() >= 5);
    await page.locator('.map-pin').last().click({ force: true }); // pins in the same town can overlap
    await page.waitForSelector('#mapPopup:not(.hidden) a[href^="community.html"]');
    await page.click('[data-zoom-in]');
    await shot('36-map');
    await page.click('[data-view-mode=list]');
  });

  console.log('\nv6: admin, commission & payouts, cancellation, show/hide password');
  await step('password fields have a show/hide eye button', async () => {
    await page.evaluate(() => localStorage.clear());
    await page.goto(BASE + '/index.html');
    await page.click('#loginBtn');
    await page.fill('#authPassword', 'Secret123');
    assert.equal(await page.getAttribute('#authPassword', 'type'), 'password');
    await page.click('#authModal .pw-toggle');
    assert.equal(await page.getAttribute('#authPassword', 'type'), 'text');
    assert.equal(await page.getAttribute('#authModal .pw-toggle', 'aria-label'), 'Hide password');
    await page.click('#authModal .pw-toggle');
    assert.equal(await page.getAttribute('#authPassword', 'type'), 'password');
    await page.click('#authClose');
  });
  await step('organizer cancels an upcoming event: buyers refunded and notified', async () => {
    await login('olivia@example.com', 'Organise123');
    await page.click('[data-panel=organizerEventsPanel]');
    const item = page.locator('#organizerEventList .manage-item', { hasText: 'Hack Night' }).first();
    // confirm() and the reason prompt are accepted by the page-wide dialog handler
    await item.locator('[data-cancel-event]').click();
    await page.waitForFunction(() => /Event cancelled/.test(document.getElementById('toast').textContent));
    await page.waitForSelector('#organizerEventList .manage-item:has-text("Hack Night") :text("Cancelled")');
    await login('priya@example.com', 'Participate1');
    await page.goto(BASE + `/event.html?id=${hackId}`);
    await page.waitForSelector('.cancelled-banner');
    assert.match(await page.textContent('.cancelled-banner'), /refunded/);
  });
  await step('platform admin logs in and sees people, revenue, commission and payouts', async () => {
    await page.goto(BASE + '/index.html');
    if (await page.isVisible('#logoutBtn')) await page.click('#logoutBtn');
    await page.click('#loginBtn');
    await page.fill('#authEmail', 'admin@communityconnect.local');
    await page.fill('#authPassword', 'Admin12345');
    await page.click('#authSubmit');
    await page.waitForURL(/admin\.html/);
    await page.waitForSelector('#chartSplit svg');
    const text = await page.textContent('#adminContent');
    for (const t of ['Platform revenue', 'Participants', 'Organizers', 'Ready to pay', 'Sara Khan', 'Tom Reed']) assert.ok(text.includes(t), t);
    await shot('40-admin');
  });
  await step('admin marks a payout as paid; it moves to Paid', async () => {
    await page.click('[data-filter=ready]');
    const before = Number(await page.textContent('[data-filter=paid] .tab-count'));
    await page.fill('[data-pay] input', 'BACS-0001');
    await page.click('[data-pay] button');
    await page.waitForFunction(() => /marked as paid/.test(document.getElementById('toast').textContent));
    await page.waitForFunction(n => Number(document.querySelector('[data-filter=paid] .tab-count').textContent) === n + 1, before);
  });
  await step('organizer sees earnings after the platform fee and payout status', async () => {
    await page.evaluate(() => localStorage.clear());
    await login('demo-organizer@communityconnect.local', 'Demo12345');
    await page.waitForSelector('.earnings-card');
    assert.match(await page.textContent('.earnings-card'), /platform fee \(10%\)[\s\S]*Your earnings[\s\S]*Paid/);
    await shot('41-earnings');
  });

  console.log('\nv7: moderation, For you, calendar, installable app');
  const adminLogin = async () => {
    await page.evaluate(() => localStorage.clear());
    await page.goto(BASE + '/admin.html');
    await page.fill('#adEmail', 'admin@communityconnect.local');
    await page.fill('#adPassword', 'Admin12345');
    await page.click('#adLoginBtn');
    await page.waitForSelector('#adminContent .kpi');
  };
  await step('participant reports an event from its page', async () => {
    await login('priya@example.com', 'Participate1');
    await page.goto(BASE + `/event.html?id=${await eventIdByName('Open Evening & Networking')}`);
    await page.click('#reportEvent');
    await page.check('#reportForm input[value=misleading]');
    await page.fill('#reportForm textarea', 'The start time on the poster is different.');
    await page.click('#reportSend');
    await page.waitForSelector('.cc-modal :text("Report sent")');
    await shot('50-report-sent');
    await page.click('.cc-modal [data-modal-close]');
  });
  await step('admin hides the reported event from the moderation queue; visitors no longer see it', async () => {
    const id = await eventIdByName('Open Evening & Networking');
    await adminLogin();
    assert.ok(await page.isVisible('.mod-alert'), 'overview shows reports waiting');
    await page.click('#tabModeration');
    const card = page.locator('.report-card', { hasText: 'start time on the poster' });
    await card.waitFor();
    await card.locator('input[name=note]').fill('Wrong start time');
    await card.locator('[data-action=hide_event]').click();
    await page.waitForFunction(() => /is hidden/.test(document.getElementById('toast').textContent));
    await page.waitForSelector(`[data-unhide="${id}"]`);
    await shot('51-moderation');
    const pub = await (await fetch(BASE + '/api/events/public')).json();
    assert.ok(!pub.events.some(e => e.id === id), 'gone from public list');
    assert.equal((await fetch(BASE + `/api/events/${id}`)).status, 404);
    await page.click(`[data-unhide="${id}"]`);
    await page.waitForFunction(() => /visible again/.test(document.getElementById('toast').textContent));
    assert.ok((await (await fetch(BASE + '/api/events/public')).json()).events.some(e => e.id === id), 'back after unhiding');
  });
  await step('admin suspends an account: the person cannot log in until restored', async () => {
    await page.fill('#userSearch input[name=q]', 'priya@example.com');
    await page.click('#userSearch button');
    await page.waitForSelector('#userRows tr:has-text("priya@example.com") [data-suspend-open]');
    await page.click('#userRows [data-suspend-open]');
    await page.fill('.suspend-form input', 'Testing suspension');
    await page.click('.suspend-form button[type=submit]');
    await page.waitForFunction(() => /can no longer log in/.test(document.getElementById('toast').textContent));
    await page.waitForSelector('#userRows [data-unsuspend]');
    const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'priya@example.com', password: 'Participate1' }) });
    assert.equal(r.status, 403);
    await page.click('#userRows [data-unsuspend]');
    await page.waitForFunction(() => /can log in again/.test(document.getElementById('toast').textContent));
    await page.waitForFunction(() => /Restored account[\s\S]*Suspended/.test(document.querySelector('.mod-log')?.textContent || ''));
  });
  await step('"For you" shows personalised events with reasons on the homepage', async () => {
    await page.evaluate(() => localStorage.clear());
    await login('priya@example.com', 'Participate1');
    await page.goto(BASE + '/index.html');
    await page.waitForSelector('#forYou:not(.hidden) #forYouGrid .event-card');
    assert.match(await page.textContent('#forYouTitle'), /For you, Priya/);
    assert.ok(await page.locator('#forYouGrid .why-chips em').count() >= 1, 'reasons shown');
    await shot('52-for-you');
  });
  await step('add to calendar menu offers Google Calendar, Outlook and an .ics file', async () => {
    await page.goto(BASE + `/event.html?id=${await eventIdByName('Intro to JavaScript')}`);
    await page.click('.event-tools .cal-menu summary');
    const links = await page.$$eval('.event-tools .cal-list a', as => as.map(a => a.href));
    assert.match(links[0], /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE.*ctz=Europe%2FLondon/);
    assert.match(links[1], /^https:\/\/outlook\.live\.com\//);
    assert.match(links[2], /\/calendar\.ics$/);
    await shot('53-calendar-menu');
  });
  await step('installable app: manifest and service worker; My tickets opens offline', async () => {
    assert.equal(await page.getAttribute('link[rel=manifest]', 'href'), '/manifest.webmanifest');
    await page.goto(BASE + '/tickets.html');
    await page.waitForSelector('.ticket-entry .qr-ticket svg');
    await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration()) && !!navigator.serviceWorker.controller, null, { timeout: 15000 }).catch(async () => { await page.reload(); await page.waitForSelector('.ticket-entry'); });
    const n = await page.locator('.ticket-entry').count();
    await ctx.setOffline(true);
    try {
      await page.reload();
      await page.waitForSelector('.offline-pill');
      assert.equal(await page.locator('.ticket-entry .qr-ticket svg').count(), n, 'same tickets with QR codes offline');
      assert.ok(await page.isVisible('#offlineBar'));
      await shot('54-tickets-offline');
    } finally { await ctx.setOffline(false); }
    // Logging out removes the tickets saved on this device.
    await page.goto(BASE + '/index.html');
    await page.click('#logoutBtn');
    assert.equal(await page.evaluate(() => localStorage.getItem('cc_offline_tickets')), null);
  });

  console.log('\nResponsive layouts');
  for (const [label, width, height] of [['tablet', 820, 1180], ['mobile', 390, 844]]) {
    await step(`${label} (${width}px): home, discovery, community, event, My page, welcome, ticket, organizer — no horizontal overflow`, async () => {
      const p = await ctx.newPage();
      await p.setViewportSize({ width, height });
      await p.goto(BASE + '/offline.html');
      await p.evaluate(() => localStorage.clear()); // start as a visitor
      await p.goto(BASE + '/index.html#home');
      await p.waitForSelector('#homeEventGrid .event-card');
      await noOverflow(p); await shot(`08-${label}-home`, p);
      await p.click('#exploreBtn');
      await p.waitForSelector('#communityGrid .community-card:not(.skeleton)');
      await p.fill('#locationSearch', 'Middles');
      await p.waitForSelector('#locationSuggestions .suggestion');
      await shot(`09-${label}-autocomplete`, p);
      await p.click('#locationSuggestions .suggestion >> nth=0');
      await p.waitForTimeout(500);
      await noOverflow(p); await shot(`10-${label}-discovery`, p);
      await p.goto(communityUrl);
      await p.waitForSelector('#communityContent h1');
      await noOverflow(p); await shot(`11-${label}-community`, p);
      await p.goto(BASE + `/event.html?id=${await eventIdByName('Intro to JavaScript')}`);
      await p.waitForSelector('#eventContent h1');
      await noOverflow(p); await shot(`12-${label}-event`, p);
      // v8 pages for a signed-in participant
      const tk = (await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'priya@example.com', password: 'Participate1' }) })).json()).token;
      await p.evaluate(t => localStorage.setItem('cc_token', t), tk);
      for (const [url, sel, name] of [['/me.html', '.me-hello', 'me'], [communityUrl.replace('community.html', 'my-community.html'), '.member-hero', 'my-community'],
        [`/going.html?event=${await eventIdByName('Intro to JavaScript')}`, '.going-hero', 'going'], ['/index.html#home', '#welcomeStrip:not(.hidden) .ws-next-card', 'participant-home']]) {
        await p.goto(url.startsWith('http') ? url : BASE + url);
        await p.waitForSelector(sel);
        await noOverflow(p); await shot(`16-${label}-${name}`, p);
      }
      await p.evaluate(() => localStorage.clear());
      await p.goto(BASE + '/index.html');
      await p.evaluate(() => localStorage.clear());
      await p.reload();
      await p.click('#loginBtn');
      await p.fill('#authEmail', 'demo-organizer@communityconnect.local');
      await p.fill('#authPassword', 'Demo12345');
      await p.click('#authSubmit');
      await p.waitForSelector('#chartPerEvent svg');
      await p.waitForTimeout(400);
      await noOverflow(p); await shot(`14-${label}-analytics`, p);
      await p.evaluate(() => localStorage.clear());
      await p.goto(BASE + '/index.html#organizer');
      await p.reload();
      await p.waitForSelector('#organizerView:not(.hidden)');
      await noOverflow(p); await shot(`13-${label}-organizer`, p);
      await p.evaluate(() => localStorage.clear());
      await p.goto(BASE + '/admin.html');
      await p.fill('#adEmail', 'admin@communityconnect.local');
      await p.fill('#adPassword', 'Admin12345');
      await p.click('#adLoginBtn');
      await p.waitForSelector('#chartSplit svg');
      await noOverflow(p); await shot(`15-${label}-admin`, p);
      await p.close();
    });
  }

  await step('no JavaScript errors were thrown on any page', async () => { if (pageErrors.length) console.log('      ' + JSON.stringify(pageErrors).slice(0, 600)); assert.deepEqual(pageErrors, []); });

  await browser.close();
  await srv.stop();
  await geo.close();
  removeDir(dir);
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} browser steps passed. Screenshots: ${SHOTS}`);
  fs.writeFileSync(path.join(__dirname, 'e2e-results.json'), JSON.stringify(results, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
