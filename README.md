# Community Connect

A location-based community discovery platform. Visitors explore local communities and public events without an account; **participants** join communities and register for events; **organizers** publish communities (with photographs) and events.

**Stack:** Node.js · Express 4 · SQLite (better-sqlite3) · JWT authentication · bcrypt password hashing · vanilla HTML/CSS/JS frontend.

---

## 1. Requirements

- **Node.js 22 LTS or 24 LTS** (minimum 20). Download from <https://nodejs.org> (choose "LTS").
- An internet connection for `npm install`, the Unsplash starter photos and live location search. Without internet the app still runs: location search falls back to a built-in list of about 60 UK towns.

## 2. Quick start

```bash
npm install
npm start
```

Open **http://localhost:3000**. The health check is at **http://localhost:3000/api/health**.

On Windows you can instead double-click **`START-WINDOWS.bat`**. It checks Node.js, runs `npm install` the first time, opens your browser and starts the server.

Stop the server with **Ctrl + C**. Your data stays in `data/community-connect.sqlite`.

## 3. Opening the project in VS Code

1. Unzip the project to a folder such as `Documents\community-connect`. Do **not** run it from inside the ZIP.
2. Open VS Code → **File → Open Folder…** → select the `community-connect` folder (the one containing `package.json`) → **Select Folder**. If asked, choose **Yes, I trust the authors**.
3. Open a terminal: **Terminal → New Terminal** (or <kbd>Ctrl</kbd> + <kbd>`</kbd>).
4. Run `node -v` and check it prints v20 or higher.
5. Run `npm install`, then `npm start`.
6. <kbd>Ctrl</kbd>-click `http://localhost:3000` in the terminal output.
7. Optional: copy `.env.example` to `.env` to change settings (see section 7).

To run the automated tests: `npm test` (uses a temporary database — your real data is never touched).

## 4. Project structure

```
community-connect/
├── server.js               Entry point (npm start)
├── src/
│   ├── app.js              Express app: all API routes, auth, permissions, uploads
│   ├── db.js               SQLite connection, migrations, starter data
│   ├── config.js           Settings from environment / .env
│   ├── validation.js       Input validation rules
│   ├── geocode.js          UK location search (postcodes.io + Nominatim fallback, cache, throttle)
│   ├── gazetteer.js        Offline fallback list of UK towns
│   └── security.js         Security headers, rate limiting
├── public/                 Everything the browser can see (only this folder is served)
│   ├── index.html          Homepage, discovery, participant + organizer dashboards
│   ├── community.html      Community story page   (community.html?id=1)
│   ├── event.html          Public event page      (event.html?id=1)
│   ├── styles.css, detail-pages.css
│   ├── images/community-fallback.svg
│   └── js/ common.js, app.js, detail-shared.js, community-page.js, event-page.js
├── data/                   SQLite database + uploaded photos (created automatically)
├── test/                   api.test.js (npm test), e2e.browser.js (optional browser test)
├── docs/                   API guide, testing report, screenshots
├── .env.example            Configuration template
└── START-WINDOWS.bat       One-click start for Windows
```

## 5. How to demonstrate it

**Starter data:** on first run, with an empty database, 7 communities (Middlesbrough, Stockton, Yarm, Newcastle) and 4 upcoming events are added as real SQLite records. Turn this off with `SEED_DEMO_DATA=false`. They belong to `demo-organizer@communityconnect.local`; set `SEED_ORGANIZER_PASSWORD` in `.env` **before the first run** if you want to log in as that organizer.

Suggested demo:

1. **Visitor** — Home → *Explore communities*. Type `Middles`, pick **Middlesbrough** from the suggestions, move the distance slider, change the category. Try a postcode such as `TS1 3BX`.
2. **Organizer** — *Organizer* → *Create an organizer account to publish*. Create a community: start typing the town and pick a suggestion (this fills the map position), upload a photo, then **Publish community**. Then **Publish an event**. Log out.
3. **Participant** — *Events* → open your event → *Log in / Register to take part* → create a participant account → **Join** (step 1) → **Register** (step 2). *My dashboard* shows the community and the event.
4. **Persistence** — stop the server (Ctrl+C), `npm start` again, log in: everything is still there.

## What's new in v14: drafts, publishing and end times (Glen's second round of feedback)

- **Saving is not publishing.** New events are saved as **drafts** that only the organizer can see. The form's button is **Save**, and after saving you go back to **My events** (the event summary).
- **A Published switch** on each event in My events. It only works once every required field is filled in (date, start time, **end time**, venue, and what people get); otherwise the event says exactly what is missing. Unpublishing hides the event from participants again, but is refused once people have booked or ordered (cancel the event instead, so they are refunded).
- **Drafts are invisible to participants**: not in lists, the community page, search or direct links. The organizer sees a "Draft preview" banner on the event page.
- **Run again / copy** makes an **unpublished draft with no date** (same details, item, discounts and promo codes; early-bird stages are cleared because they belong to the old dates) and opens it for editing.
- **Events have an end time**, shown as e.g. "18:00–20:30" everywhere and used in calendar files.
- **One community discount**: the members' reward option was removed; the group discount ("together we save") is a simple on/off.
- API: `POST /api/events` creates a draft; `POST /api/events/:id/publish` and `/unpublish`; each event the organizer owns has `publish_missing` and `can_publish`.

## What's new in v13: one kind of event, online payment for everything (Glen's feedback)

- **Logged out, "For organizers" makes sense.** Instead of greyed-out forms that looked like a broken mock-up, visitors see what organizers can do, with **Create an organizer account** and **Log in**.
- **One kind of event.** Every event sells one item, a **🎟️ ticket** or a **🛍️ product** (chocolates, medals, gift bags). *Publish an event* → *What do people get?* → *Ticket* or *Product* (a preset: a ticket starts at 1 per person with a plain price). Same page, same QR code, same discounts, same checkout and the same scanner for both. The demo's upcoming ticket events were converted. Older ticket bookings still work.
- **Pay online when ordering** (default): the built-in test card checkout (or Stripe if configured). The platform's 10% is taken automatically, and the sale appears in the **admin's Organizer payouts** (released after the event with "Mark as paid"), in **organizer analytics** and in the event's **Orders & money** panel (paid online, to collect, fee, yours after the fee, profit). Organizers can choose **pay at the event (cash)** instead; then the 10% is deducted from their next payout.
- **Simpler credits.** Early-bird stages, quantity discounts and promo codes come **off the price** when you pay. Credits are only for:
  - (1) the **group target**: if a milestone is reached after you've paid, the difference comes back as credits, because a card payment can't be partly refunded, so everyone ends up with the same discount;
  - (2) the optional **members' reward**.
- **Promo codes** work for all events: the organizer creates them under *My events → % Promo codes*, and buyers enter them on the event page.
- **Your order is your ticket**: it shows on My page, My tickets, the "You're going" page and in "Your next event".

## What's new in v12: same discount for everyone, credits everywhere, easier to find your things

- **The same group discount for everyone.** When the community reaches a "Together we save" milestone, everyone gets the extra discount, whether they ordered or collected first or last. People who had already collected get the difference back automatically as Community Credits ("Group discount top-up").
- **Credits you can't miss.**
  - A 💳 credits badge sits next to the bell on every page.
  - **My page** has a Community Credits card: balance per community, credits still to come from orders that haven't been collected, and recent activity.
- **Credits work on every event in the community.** Credits now pay for (part of) a **ticket** too: tick "Use my £x credits" when booking. They come back automatically if the booking is released, cancelled or the event is cancelled.
- **"Your space" bar.** Participants get one clear bar under the header on every page: 👤 My page · 🏘️ My communities · 🎟️ My tickets · 🛍️ My orders · 💳 Credits, each with a count. The top menu is now just Home · Explore · Events.
- **Profit planner for organizers.** On *Product & discounts*, enter what one item costs you. A table shows, for each milestone and for selling out, what buyers pay, what you take, your costs, the credits you give back and your profit, with a warning if any level loses money. The Orders panel shows the actual profit so far.
- **Every community has a product event.** One per community, each using a different mix of the discount options.
- **A Large Amount of Money: 50 Gold Coins** (an unpublished backup draft under the demo organizer; Glen creates the real one from scratch) in Teesside Tech Collective, for the Week 12 class event on Fri 18 Dec 2026 at 11:00 (fixed date). It's clean, with no orders yet: up to 5 coins per person, early/mid/late bird stages, milestones at 10 / 25 / 40 for everyone, pay by card, orders open until the event ends at 13:00.
- **Keeping the live site awake.** `.github/workflows/keep-awake.yml` visits the Render site every 5 minutes, so it doesn't spin down and lose orders. Don't push new code between people ordering and the event, because a redeploy still resets the database on the free plan.

## What's new in v11: timeline discounts, members' reward and Community Credits

Based on the professor's feedback on v10. **The organizer chooses** which ideas to use for each product event.

1. **Timeline (up to 3 stages).** For example Early bird 25% off → Mid bird 15% off → Late bird 5% off → normal price → event day. The event page shows the stages on a timeline with "You are here" and a countdown. People keep the stage they ordered in.
2. **Buy more, pay less** (unchanged): the more *you* order, the bigger your % off.
3. **Community discount: the organizer picks one.**
   - **👥 Together we save** (our idea): the more everyone orders in total, the bigger the discount for everyone.
   - **🤝 Members' reward** (the professor's idea): every member of the community earns the same % back on every order, from the very first item. Everyone gets it, together.
   - **None.**
4. **How discounts are given: the organizer picks.**
   - **💷 Lower price now**, or
   - **💳 Community Credits**, like a Tesco Clubcard. People pay the normal price and get the discounts back as credits. Credits belong to that community and are spent on the next order there: the organizer's scanner offers *"Use Priya's £1.90 credits"* when collecting. The members' reward is always paid as credits.

Participants see their balances on **My page → Your Community Credits**.

**Try it:**
- *Albert Park Winter 5K*: three time stages, members' reward, everything as credits (the professor's version).
- *Chocolate Tasting Evening*: two stages, together we save, lower price (our version).
- *Christmas Gift Bag Collection*: members' reward plus lower price (a mix).

**Under the hood:** migration 9 adds `event_products.time_tiers`, `community_mode`, `member_percent`, `reward_as`; `product_orders.time_percent`, `time_stage`, `credits_used_pence`, `credits_earned_pence`; and a `credits` ledger table. An old single early-bird price is converted into the first time stage automatically. New endpoint: `GET /api/credits/mine`. Collecting accepts `{ "use_credits": true|false }`. Tests: `test/v10.test.js` (10 tests).

## What's new in v10: one product per event (Community e-Shop)

The professor's idea: an event can be built around **one product** (chocolates, race medals, church gift bags). People choose **how many** they want and get **one QR code** for the whole order. At the event the organizer scans it, sees for example *"Priya – 3 boxes"*, hands them over and taps **Collected**. Everything stays community-based: community → event → product.

**Three discounts that add up**
1. **Early bird:** order before a date and the price is lower. It's locked in when you first order.
2. **Buy more, pay less:** the more *you* order, the bigger your % off (e.g. 3+ = 10%, 6+ = 20%).
3. **Together we save:** the more *everyone* orders in total, the bigger the % off for everyone, including people who already ordered. A live progress bar shows how many more are needed, and buyers get a notification when the price drops.

Price each = base (or early-bird) × (1 − quantity %) × (1 − group %). Orders are reservations: people pay when they collect, and the price is fixed at that moment.

**Try it:** open *Chocolate Tasting Evening* (Sunday Table), *Albert Park Winter 5K* (finisher medals) or *Christmas Gift Bag Collection* (Faith & Fellowship). Each already has some orders.

**Organizer, in two steps:** *Publish an event* → choose **🛍️ One product** → *Next: add your product* → name, photo, price and the three discounts (sensible steps are pre-filled; an empty early-bird end date is filled in automatically). *My events* shows **Product & discounts**, **Orders** and **Scan orders**. The scanner reads ticket and order QR codes.

**API:** `GET /api/events/:id/product`, `PUT|DELETE /api/events/:id/order`, `GET /api/orders/mine`, `GET /api/orders/:code`, `POST /api/orders/:code/collect`, `GET /api/events/:id/orders`, `PUT /api/events/:id/product`. Database migration 8 adds `events.sale_mode`, `event_products` and `product_orders`. Tests: `test/v10.test.js` (8 tests).

## What's new in v9 (final presentation)

Based on the professor's feedback: **experience first, then interface.**

- **A celebration when you join.** Confetti and a friendly "You're in!" pop-up welcome the new member by name. It gives two clear choices: *Read our story* or *See the events*. Booking a ticket also gets a short confetti burst. People who turn on "reduce motion" don't get the animation.
- **The story comes first.** The welcome page now opens with the community's full story (a couple of paragraphs) and an *At a glance* panel: type, where we meet, members ("including you!"), upcoming events, who runs it and when it started. After that come the 3-step "what happens next" guide, the events, and inviting a friend.
- **Fuller stories** for all the demo communities, so the welcome page has something real to read.
- **Share buttons with icons.** WhatsApp, Facebook, X, LinkedIn and Copy link now have simple coloured icons next to their names, so people recognise them at a glance. The icons are drawn in the app, not the companies' official logos.

## What's new in v8 — easier for new users

v8 is about user experience: every person sees only what they need, and joining or booking ends on a clear page of its own.

| Change | What the user sees |
|---|---|
| **Welcome page after joining** (`my-community.html?id=`) | Joining a community opens its own page: "Welcome to Weekend Run Club, Amina!", three steps for what happens next (joined ✓ → book an event → show your ticket at the door), the community's events as big cards with one button each ("Book my place · Free", "Get a ticket · £3", "You're going · Show ticket"), where it meets, invite a friend, leave. Members opening the public page see "✓ You are a member" at the top. |
| **Join button at the top** | The community page has "Join this community · Free" right under the description, so nobody scrolls to find it. |
| **One-step booking** | A non-member on an event page taps one button: free events → "Book my place · Free" (joins and books in one go); paid events → "Join and continue" then choose a ticket. No more "Step 1 of 2". |
| **"You're going" page** (`going.html?event=`) | After every booking (free or paid): a big tick, the event name, when / where / community in large type, the QR ticket, "On the day" in three steps, add to calendar, invite a friend. |
| **My page** (`me.html`) | Replaces the small dashboard at the bottom of the explore page: greeting, "Your first steps" for new people, the next event with "Show my ticket", my tickets, my communities as photo cards, events picked for you, past events to rate. New participants land here after signing up. |
| **Menus by role** (`js/roles.js`, on every page) | Visitor: Home · Explore · Events · For organizers. Participant: Home · Explore · Events · My communities · My tickets (no organizer links). Organizer: Dashboard · My communities · My events · Scan tickets · Analytics (no participant links). Admin: Admin dashboard · Moderation. |
| **Personal homepage** | A signed-in participant's homepage starts with "Hi Amina 👋", their next event and three big shortcuts; the introduction for visitors is hidden. An organizer's home is their dashboard. |
| **Organizer getting started** | New organizers see three steps on their dashboard (create your community → publish your first event → share it and scan tickets), ticked off as they go. |
| **Plain words, bigger buttons** | Buttons say what happens ("Book my place · Free", "Show my ticket"); main buttons are at least 48 px tall; the menu stays visible on phones and wraps on tablets. |

## What's new in v7 — moderation, "For you", installable app, add to calendar

| Feature | Where | How it works |
|---|---|---|
| **Report an event** | *⚑ Report this event* at the bottom of every event page | Any logged-in participant or organizer can report an event (spam, misleading details, offensive, scam, safety, other). One open report per person per event. Reports go to the admin, not the organizer. |
| **Admin moderation** | `admin.html` → **🛡️ Moderation** tab (a badge shows open reports; the overview shows an alert) | For each report the admin can **hide the event**, **suspend the organizer** or **dismiss** it. Whoever reported it gets a 🔔 notification with the outcome. The admin can also search accounts, **suspend / restore** anyone, and **make hidden events visible** again. Every action is written to a **moderation log** (who, what, why, when). |
| **Hidden events & suspended accounts** | Everywhere | A hidden event disappears from all public lists, trending, community pages and calendar export, and stops taking bookings (`UNDER_REVIEW`). The organizer sees why; ticket holders can still open it and their tickets stay valid. A suspended account cannot log in and existing sessions stop working (`ACCOUNT_SUSPENDED`). A suspended organizer's communities and events are hidden until they are restored. |
| **"For you" picks** | Homepage, for logged-in participants | Upcoming events scored from the communities you joined, the categories you booked before, the distance from the places you usually go, and live deals. Each card says why it was picked. Events you already booked, full events and hidden events are left out. With no history yet, it shows popular events instead. |
| **Installable app** | Any page → *📲 Install the app* (footer), or the install banner on Android / desktop Chrome | Web app manifest, icons and a service worker. Installs to the home screen and opens full-screen. Pages, styles and scripts are saved after the first visit and load with no signal; API data is never cached by the service worker. |
| **My tickets (offline)** | `tickets.html` (footer link, app shortcut, homepage "For you" header) | All upcoming QR tickets on one page. They are saved on the device when you open the page or your dashboard, so they open and scan with **no signal at the door**. Logging out removes them from the device. |
| **Add to calendar** | Event page, your ticket, My tickets | Menu with **Google Calendar**, **Outlook** and an **.ics file** for Apple Calendar and others. Times are UK time (Europe/London, so BST/GMT is right) and the file adds a reminder 2 hours before. |

**Demo:** the starter data includes two open reports about one of Sara Khan's events, so the moderation queue has something to review straight away.

## What's new in v6 — admin dashboard, commission & payouts

| Feature | Where | How it works |
|---|---|---|
| **Platform admin** | `admin.html` — log in as `admin@communityconnect.local` / `Admin12345` (development; set `ADMIN_PASSWORD` in production) | Admins live in their own `admins` table and get an admin-only token. Dashboard: participants, organizers, communities, events, tickets, attendance, gross sales, **platform revenue**, money held, ready to pay, paid out, refunds, monthly charts, top organizers/communities, newest sign-ups. |
| **Commission (platform fee)** | Every paid ticket | The customer pays Community Connect. Each paid ticket stores `platform_fee_pence` (10% by default, `PLATFORM_FEE_PERCENT`), `organizer_net_pence` and the rate used, so changing the rate never changes old sales. |
| **Organizer payouts** | Admin → *Organizer payouts*; organizer → *Analytics → Your earnings & payouts* | Status: **Pending** (event not held yet — money held) → **Ready** (event finished) → **Paid** (admin clicks *Mark as paid*, with an optional bank reference; the organizer gets a 🔔 notification). Paid payouts are frozen. |
| **Cancel event with refunds** | Organizer → *My events → Cancel event* | Every paid ticket is refunded (Stripe refunds in Stripe mode), free places are cancelled, everyone (and the waitlist) is notified, the event disappears from listings and no payout is created. |
| **Continue with Google** | Every login form | Google Identity Services button; the server verifies the Google ID token (audience = our client id, verified email). New emails get an account, existing ones are linked. Hidden until `GOOGLE_CLIENT_ID` is set. |
| **Show / hide password** | Every password field | Eye button toggles the password; it hides again after submitting. |
| **More demo data** | Everywhere | 10 more upcoming events across all communities, and two more organizers (Sara Khan — Leeds Board Gamers, Tom Reed — Durham Photo Walks) with past sales and payout history. Added automatically to existing databases too. |

**In a real business** the money would go through **Stripe Connect** (organizers connect their own Stripe account; Stripe holds the funds, deducts our fee and pays out), because holding other people's money can need financial authorisation. The demo uses the same calculations and statuses without real money.

### Setting up Continue with Google (10 minutes)
1. Go to https://console.cloud.google.com → create a project (e.g. *Community Connect*).
2. *APIs & Services → OAuth consent screen* → External → app name, your email → Save (testing mode is fine; add your own Google account as a test user).
3. *APIs & Services → Credentials → Create credentials → OAuth client ID* → **Web application**.
4. *Authorised JavaScript origins*: `http://localhost:3000` and your Render URL (e.g. `https://community-connect-xxxx.onrender.com`). No redirect URI is needed.
5. Copy the **Client ID** (ends in `.apps.googleusercontent.com`) into `.env` as `GOOGLE_CLIENT_ID=…` and into Render → *Environment*. Restart / redeploy.

## What's new in v5 (presentation build)

| Feature | Where to see it | How it works |
|---|---|---|
| **QR e-tickets** | After paying (payment page), event page, *My dashboard → 🎟 QR ticket* | Every booking gets a secret random 24-character `ticket_code`. The QR code (drawn by our own encoder, `public/js/qr.js`, no library) holds the link `…/checkin.html?code=…`. Download as SVG or print. |
| **Door check-in by scanning** | Organizer: *My events → 📷 Scan tickets* or open `checkin.html` | Scan with the laptop/phone camera (BarcodeDetector) or the phone's camera app, or type the code. Green = checked in, amber = already used, red = invalid / another organizer's event. Opens 36 h before the start. Attendance and analytics update instantly. |
| **Featured & trending** | Homepage *Hot right now* (🔥 Trending / ★ Featured / ⚡ Deals) | Trending = most bookings in the last 48 h + how full. Organizer: *My events → ☆ Feature*. Badges: Featured, Flash sale, Selling fast, Only X left, Sold out, New. |
| **Flash sale** | Organizer: *My events → ⚡ Flash sale* | Choose % off and how long; members get a notification; a live countdown appears. The cheapest live price wins (flash sale vs early bird vs standard). |
| **Bring a friend** | After buying a ticket | Personal link `event.html?id=…&ref=CODE`. The friend gets 10% off (not combined with promo codes); the referrer is notified; analytics shows top referrers and referral revenue. |
| **Share buttons** | Every event page | WhatsApp, Facebook, X, LinkedIn, copy link and the phone's share sheet. |
| **Waitlist** | Event page when full | Join the queue and see your position. When someone cancels (or capacity is raised) the first person gets a 🔔 notification and the place is held for 2 hours. |
| **Notifications bell 🔔** | Header on every page when logged in | Ticket confirmed, friend booked, waitlist offer, flash sale, new event in your community, checked in, and an automatic reminder 24 h before your event. |
| **Map view** | *Explore communities → 🗺 Map* | OpenStreetMap tiles drawn directly (no map library) with a pin per community; drag, zoom, click a pin for details. |

**Demo data for the presentation** (kept fresh automatically every time the server starts):
- *Open Evening & Networking* (Teesside Tech Collective) always takes place within the next ~26 hours, already has 9 paid tickets and promo code `OPEN50` — so QR check-in works live.
- *November Book Night* always has a live **40% flash sale** with a countdown.
- *Build Something Weekend* is **featured**.

**5-minute v5 demo:** register a participant → join *Teesside Tech Collective* → open *Open Evening* → buy (card 4242 4242 4242 4242) → QR ticket + invite link appear → open the 🔔 bell → log in as `demo-organizer@communityconnect.local` / `Demo12345` → *My events → 📷 Scan tickets* → scan the QR from your phone screen (or paste the code) → green tick, “1 of 10 checked in” → *Analytics* shows QR check-ins, referrals and waitlists.

## 6. Features and how they work

| Area | Implementation |
|---|---|
| Accounts | Participant / organizer registration, login, persistent login (token in `localStorage`), logout. Email unique (case-insensitive). Passwords: bcrypt, at least 8 characters with a letter and a number. |
| Roles | Enforced by the **backend**: organizers can't join or register; participants can't create communities or events; organizers can only edit or delete their own communities and events (403 otherwise). |
| Discovery | `GET /api/communities` with `lat`, `lon`, `radius` (1–50 miles) and `category`. The server filters by real distance (haversine) and sorts nearest first. |
| Location search | Autocomplete via `/api/locations/search` → **postcodes.io** (ONS / Ordnance Survey open data: towns, cities, full and partial postcodes). Pressing **Search**/Enter can also fall back to **Nominatim**, never for autocomplete, at most **1 request/second app-wide**, with a User-Agent and cached results, following the OSM usage policy. Results are cached on the server for 24 hours and in the browser. The browser debounces typing (320 ms) and cancels stale requests. |
| Photos | Organizers upload a JPG/PNG/WebP/GIF. It's resized in the browser to at most 1600 px, checked on the server by file signature, size-limited to 4 MB and stored in `data/uploads/`, or they paste an `https://` link. The URL is saved in the database. Every photo is shown **whole** (`object-fit: contain`) over a blurred copy of itself, so frames are consistent and nothing is cropped. Broken links fall back to a placeholder. |
| Events | Public previews (name, community, date, time, venue, description, photo) for everyone. Registration requires a participant account **and** membership of the community (checked by the server). Dates must be real, not in the past and at most two years ahead. |
| Dashboards | Participant: joined communities (leave), registered events (cancel). Organizer: stats, communities (view/edit/delete/add event), events with registration counts (view/delete). |

### New in version 3: analytics and organizer tools

| Feature | Where to find it | How it works |
|---|---|---|
| **Analytics dashboard** | Organizer → **Analytics** (opens first when you have events) | Key figures (revenue, registrations, attendance rate, rating, members, upcoming bookings) plus graphs: registered vs attended per past event, ticket revenue by month, attendance by month, member growth, revenue by community, and places booked for upcoming events. Hover any graph for details. Switch between 6 and 12 months. **Download CSV** exports the data. |
| **Run again** | Organizer → **My events** → **↻ Run again** (also in the analytics table) | One click copies the event — name, time, venue, description, photo, price and capacity — to the next free week. Edit it afterwards if needed. |
| **Edit events** | My events → **Edit** (upcoming events) | Change any detail. Capacity can't go below the number already booked. |
| **Ticket prices and revenue** | Price (£) when publishing an event | The price is recorded with each registration and shown as revenue in analytics. *Payments are recorded, not charged online — "pay on the day". Real card payments would need a provider such as Stripe.* |
| **Capacity** | Capacity when publishing an event | Shows "places left"; registration closes automatically when full (checked safely inside a database transaction). |
| **Attendance check-in** | My events → **Attendance** (after the event starts) | Tick who came, or **Mark everyone as attended**. This produces the attendance rate. |
| **Ratings** | Participant dashboard → **Rate it** | People marked as attended can give 1–5 stars and a comment. Average ratings appear in analytics and on the event page. |
| **Add to calendar** | Event page → **📅 Add to calendar** | Downloads an `.ics` file for Google, Outlook or Apple Calendar. |
| **Recommended for you** | Participant dashboard | Suggests up to 3 communities based on the categories you joined, distance and upcoming events. |

### New in version 4: ticket sales, promotion and payments

| Feature | Where to find it | How it works |
|---|---|---|
| **Online payment** | Event page → **Buy ticket** → checkout → e-ticket | Paid events are booked by paying online. Your place is held for 30 minutes while you pay. After payment you get an e-ticket (`CC-0018-00032`) saved in your dashboard. |
| **Early-bird pricing** | Organizer → Publish an event → *Tickets & promotion* | Set a standard price plus a cheaper early-bird price, when it ends, and (optionally) how many early-bird tickets. The price switches to standard automatically when time runs out or the tickets are gone. |
| **Countdown timers** | Event page (big timer), event cards (small timer) | "Early-bird price ends in 02 days 05 hrs…" and "Event starts in…", ticking every second to encourage people to book. |
| **Promo codes** | My events → **% Promo codes** | Create codes like `STUDENT20` (20% off), optionally limited to a number of uses. Buyers enter them in the ticket panel. |
| **Sales analytics** | Analytics → *Ticket sales by type*, *Promo codes used* | Revenue and tickets for early-bird vs standard, and which promo codes were used with the discount given. |
| **Run again** | (from v3) | Now also copies the early-bird timing (same gap before the event) and the promo codes. |

**Two payment modes:**
- **Demo mode (default — no setup, no real money).** A built-in test checkout. Use card `4242 4242 4242 4242`, any future expiry (e.g. `12/30`), any 3-digit code. `4000 0000 0000 0002` shows a declined card. Card details are checked, never stored.
- **Stripe (real card payments).** Create a free account at stripe.com, copy the **test** secret key (starts `sk_test_`) and set `STRIPE_SECRET_KEY` in `.env` or Render → Environment. Set `PUBLIC_URL` to your site address (e.g. `https://community-connect-xxxx.onrender.com`). Buyers are sent to Stripe Checkout and returned to `payment.html`, where the server confirms the payment with Stripe. Stripe test cards work the same way (`4242…`). Before taking real money, also add a Stripe webhook and terms/refund policy.

**Demo data for analytics:** a new, empty database gets 15 past events with registrations, attendance, revenue and ratings from 30 demo members. Log in as the demo organizer to see the graphs:
- Locally: `demo-organizer@communityconnect.local` / `Demo12345` (printed in the terminal on first start).
- On Render (production): set the environment variable `SEED_ORGANIZER_PASSWORD` (e.g. `Demo12345`) — without it the demo organizer gets a random password.
- If your local database was created by an older version, the demo history isn't added. Stop the server and delete `data/community-connect.sqlite*` to start fresh (**this deletes all accounts**).

## 7. Configuration (`.env`)

Copy `.env.example` to `.env`. All values are optional in development. Key ones: `PORT`, `JWT_SECRET`, `DATABASE_PATH`, `SEED_DEMO_DATA`, `SEED_ORGANIZER_PASSWORD`, `GEOCODER_USER_AGENT`, `GEOCODER_CONTACT_EMAIL`.

If `JWT_SECRET` is empty in development, a random secret is generated once in `data/.dev-jwt-secret`, so logins survive restarts and no secret is hardcoded in the code.

## 8. Database

SQLite file: `data/community-connect.sqlite`. If an **older** `community-connect.sqlite` exists in the project root, from the original starter, it is used automatically so existing accounts aren't lost.

Tables: `users`, `communities`, `memberships` (primary key user+community → no duplicates), `events` (with `price_pence`, `capacity`, `repeated_from`), `event_registrations` (primary key user+event → no duplicates; with `attended`, `checked_in_at`, `amount_pence`), `event_feedback` (one 1–5 rating per person per event), `event_promo_codes` (code, % off, max uses). Registrations also store `ticket_type`, `list_price_pence`, `promo_code`, `payment_status` (free / pending / paid), `payment_ref` and `paid_at`. Foreign keys are enforced with `ON DELETE CASCADE`. Deleting a community removes its events, memberships and registrations, so nothing is left orphaned.

**Migrations** are versioned (`PRAGMA user_version`) and additive only. They never drop tables or rows, and run automatically on start. Migration 2 adds photos, postcode, status, timestamps and indexes; migration 3 adds prices, capacity, attendance, amounts paid and the feedback table; migration 4 adds early-bird pricing, promo codes and payment status; migration 5 adds `ticket_code` (QR), `referral_code`, `referred_by`, `checked_in_by` on registrations, `featured`, `flash_percent`, `flash_until` on events, and two new tables: `event_waitlist` (user, event, waiting/offered) and `notifications` (bell). A database trigger gives every new registration a random ticket code and referral code. Migration 6 adds the `admins` and `payouts` tables, `platform_fee_pence` / `organizer_net_pence` / `fee_percent` / `refunded_at` on registrations, `cancelled_at` / `cancel_reason` on events and `google_sub` on users. Migration 7 adds `suspended_at` / `suspended_reason` on users, `hidden_at` / `hidden_reason` on events, and two new tables: `reports` (reporter, event, reason, details, status open/actioned/dismissed, outcome, admin note) and `moderation_log` (every admin moderation action).

To inspect the data, use the VS Code extension "SQLite Viewer", or [DB Browser for SQLite](https://sqlitebrowser.org/), and open `data/community-connect.sqlite`. Stop the server first if you want to edit data.

To start completely fresh: stop the server and delete `data/community-connect.sqlite*` (this deletes all accounts).

## 9. API

See **[docs/API.md](docs/API.md)** for every endpoint with request and response examples.

## 10. Testing

`npm test` runs `test/api.test.js` (49 tests), `test/v5.test.js` (11 tests: QR check-in, referrals, flash sales, featured/trending, waitlist, notifications) `test/v6.test.js` (7 tests: admin, commission, payouts, cancellation with refunds, Continue with Google, demo data) and `test/v7.test.js` (10 tests: reports, hiding events, suspending accounts, moderation log, For you, calendar links, installable app files) — **77 in total**. The browser test has **59 steps**.

- `npm test` runs **49 automated API tests**: registration/login, validation, permissions, joining, registration, location search, distance filtering, uploads, restart persistence, cascades, migrations, and damaged-database and geocoder-outage handling.
- Optional browser test (42 steps across desktop, tablet and mobile, including analytics, run again, attendance, ratings, early bird, promo codes, countdown and checkout):
  ```bash
  npm install --no-save playwright
  npx playwright install chromium
  node test/e2e.browser.js
  ```
- Results: **[docs/TESTING-REPORT.md](docs/TESTING-REPORT.md)**.

## 11. Troubleshooting

| Problem | Fix |
|---|---|
| `npm install` fails building `better-sqlite3` (mentions node-gyp / Python / Visual Studio) | You are probably on a very new or very old Node.js. Install **Node 22 or 24 LTS**, delete `node_modules` and `package-lock.json`, run `npm install` again. |
| `Port 3000 is already in use` | Close the other server, or set `PORT=3001` in `.env`. |
| "A required package is missing" | Run `npm install` in the project folder (the one with `package.json`). |
| Location search says it is unavailable | Check your internet connection. The offline town list still covers major towns. |
| Photos from Unsplash don't show | They need internet. Uploaded photos are stored locally and always work. |
| Logged out unexpectedly | Logins last 7 days (`JWT_EXPIRES_IN`). Changing `JWT_SECRET` logs everyone out. |

## 12. Before production deployment

This build is ready for a university demonstration on `localhost`. Before putting it on the public internet:

- Set `NODE_ENV=production` and a strong random `JWT_SECRET` (the server refuses to start in production without it).
- Serve over **HTTPS** behind a reverse proxy (set `TRUST_PROXY=true`).
- Set `GEOCODER_USER_AGENT` / `GEOCODER_CONTACT_EMAIL` to real contact details. For real traffic, use a commercial geocoder or your own Nominatim instance. The public one allows 1 request/second for the whole application.
- Add email verification, password reset, organizer verification and content moderation.
- Move rate-limiting to a shared store (e.g. Redis) if you run more than one server process.
- Consider storing tokens in `HttpOnly` cookies with CSRF protection instead of `localStorage`.
- Back up `data/` (database and uploads) regularly, and add a privacy policy (UK GDPR).
- Unused uploaded photos aren't cleaned up automatically. Add a periodic clean-up job.

## Credits

Location data: [postcodes.io](https://postcodes.io) (Office for National Statistics and Ordnance Survey open data, Open Government Licence) and © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors via Nominatim. Starter photographs: Unsplash.

## 13. Known limitations

- No email verification, password reset or account deletion screen yet.
- Payments run in demo mode unless a Stripe key is set. Refunds are handled by the organizer outside the app; there is no Stripe webhook yet (the payment is confirmed when the buyer returns to the site).
- Communities are published immediately. There is no draft or moderation step.
- Live geocoding depends on postcodes.io and Nominatim being reachable. Offline, only about 60 larger UK towns are recognised.
- Distances are straight-line ("as the crow flies"), not travel distance.
- Rate limiting and the geocoding cache are in memory: they reset on restart and assume a single server process.
- Uploaded photos that are later replaced are not deleted from `data/uploads/`.
