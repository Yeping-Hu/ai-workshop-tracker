# Email alerts — operations runbook

Everything a maintainer needs to run, debug, or dismantle the optional email
alerts satellite. For *why* it is built this way, see the "Email alerts
(optional satellite)" section of [ARCHITECTURE.md](ARCHITECTURE.md); for the
original design decisions, [the original plan](plans/email-alerts.md).

The one-line summary: **the tracker does not depend on this.** Delete `alerts/`,
the three alerts workflows and the `PUBLIC_ALERTS_API` build variable, and the
site is what it was — except `/changes/`, which is fed by this job and would
render its empty state (see the removal list at the end).

## Current deployment

Provisioned 2026-08-14, moved to the account that owns the domain 2026-08-17.
None of these are secrets — the Turnstile *site* key and the Worker URL are both
public by design, and a D1 database id is useless without an account credential.

| | |
|---|---|
| Worker | `aiwt-alerts` → `https://api.aiworkshoptracker.com` |
| D1 database | `aiwt-alerts` (region WNAM), id in `alerts/worker/wrangler.toml` |
| Turnstile widget | `aiworkshoptracker-alerts`, managed mode, hosts `aiworkshoptracker.com` + `localhost` |
| Turnstile site key | `0x4AAAAAAESHV3-Jgf08N7Z8` |

Worker secrets set: `HMAC_SECRET`, `ADMIN_TOKEN`, `TURNSTILE_SECRET`,
`RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`. Until all five exist, `sendEmail()`
returns a failure for every message and no mail leaves the Worker.

### Why the Worker must not live on `workers.dev`

It did until 2026-08-17, in a second Cloudflare account that held no zones, and
mail to a strictly-filtered organisational domain silently disappeared. A
controlled comparison found the cause — the sender was never the problem:

| Message | Its one link points at | Delivered to that domain |
|---|---|---|
| Weekly digest | `aiworkshoptracker.com` | yes |
| Sign-in link | `aiworkshoptracker.com/saved/#t=` | yes |
| Confirmation | `aiwt-alerts…workers.dev/confirm?token=` | **no** |

Same sender, same minute, SPF/DKIM/DMARC all passing, and Resend reporting
"Delivered" — the recipient's gateway accepted the message at SMTP time and
quarantined it afterwards. Gmail, a `.edu` and a `163.com` address took all
three. What set the confirmation apart is that its sole call to action was an
opaque-token link on a free hosting subdomain, which is the exact shape of a
credential-phishing message.

This is not confined to confirmations: unsubscribe links and the
`List-Unsubscribe` header carry the same origin, so the API's hostname is part
of the deliverability of *every* message.

A Worker custom domain requires the zone in the same account, which is why the
Worker now lives beside `aiworkshoptracker.com` rather than the zone moving to
it. `workers_dev = false` in `wrangler.toml` keeps the old hostname from being
republished by accident. **Do not re-enable it**, and if the Worker is ever
recreated, attach the custom domain before sending any mail.

To redo the move, see [Moving to another Cloudflare account](#moving-to-another-cloudflare-account).

Verify the mail records before asking a provider to verify the domain:

```bash
node scripts/alerts_dns_check.mjs
```

It resolves against 1.1.1.1/8.8.8.8 rather than the local cache, and looks
specifically for the doubled-suffix mistake — Cloudflare appends the zone to
whatever you type, so pasting `send.mail.aiworkshoptracker.com` creates
`send.mail.aiworkshoptracker.com.aiworkshoptracker.com` and the provider just
reports "unverified".

## What exists

| Piece | Where | Notes |
|---|---|---|
| Shared logic | `alerts/{config,tokens,match,diff,render}.mjs` | Pure, dependency-free, runs in both the Worker and Node |
| Id allowlist | `alerts/ids.json` | Generated — `node scripts/gen_alerts_ids.mjs` |
| Worker | `alerts/worker/` | Cloudflare Worker `aiwt-alerts` + D1 database `aiwt-alerts` |
| Pipeline | `scripts/alerts_run.mjs` | Run daily by `.github/workflows/alerts.yml` |
| Site UI | `site/src/components/AlertsSignup.astro`, `site/src/pages/alerts/`, `site/src/pages/find.astro` + `site/src/scripts/find.js` (the paper matcher's page) | All hidden when `PUBLIC_ALERTS_API` is empty; `/find/` stays reachable and says the matcher is off |
| Paper matcher | `alerts/fit.mjs` + `/match` in the Worker | "Find workshops for your paper": the endpoint reads the site's `/api/match-candidates.json`, asks Jev two typed questions (`lib/jev.mjs`, bundled), stores and logs nothing of the paper. Needs the `TYPESAFE_API_KEY` Worker secret; answers 503 without it. ARCHITECTURE.md, "Find workshops for your paper" |
| Tests | `scripts/alerts_*_test.mjs` | The pure-logic suites run in `.github/workflows/alerts-ci.yml`; `alerts_ui_test.mjs` needs a built site and runs in `pr-build-check.yml` |

## First-time setup

Do these in order. Steps 1–3 are Cloudflare/Resend account work; nothing in the
repo needs editing except `database_id`.

1. **D1 + Worker**

   ```bash
   cd alerts/worker
   npx wrangler d1 create aiwt-alerts          # paste the id into wrangler.toml
   npx wrangler d1 execute aiwt-alerts --remote --file=./schema.sql
   ```

2. **Secrets** (all `npx wrangler secret put <NAME>` from `alerts/worker/`)

   | Secret | Value |
   |---|---|
   | `HMAC_SECRET` | 32+ random bytes, hex — `openssl rand -hex 32` |
   | `ADMIN_TOKEN` | random; the same value goes in the repo secret `ALERTS_ADMIN_TOKEN` |
   | `TURNSTILE_SECRET` | from the Turnstile widget |
   | `RESEND_API_KEY` | from Resend |
   | `RESEND_WEBHOOK_SECRET` | from the Resend webhook (`whsec_…`) |
   | `TYPESAFE_API_KEY` | the TypeSafe key, for `/match` (the paper matcher). Optional: without it the endpoint answers 503 and the `/find/` page says the matcher is off. The same key the repo secret holds for the pipeline jobs |

3. **Domain + mail.** Verify `mail.aiworkshoptracker.com` in Resend and publish
   the DKIM/SPF/return-path records it gives you, plus a DMARC TXT starting at
   `p=none; rua=mailto:…`. Point a Resend webhook at
   `https://<worker-host>/webhooks/resend`. Sending from the subdomain keeps the
   apex domain's reputation clear of anything the alerts do.

4. **Repo secrets:** `ALERTS_API_BASE` (the Worker's URL, no trailing slash),
   `ALERTS_ADMIN_TOKEN`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
   The pipeline reads the feed from `SITE_ORIGIN` in `alerts/config.mjs`;
   `WORKSHOPS_JSON_URL` overrides that for a local run against a preview.

4b. **Worker vars** (`[vars]` in `alerts/worker/wrangler.toml`, all public
   identifiers): `SITE_ORIGIN` (links in every email), `MAIL_FROM` (the sender;
   the site's `ALERTS_FROM` in `site/src/lib/site.ts` must match it, since the
   signup copy is display text with no view of the Worker), `GOATCOUNTER_SITE`
   (which site the dashboard's traffic section reads — pairs with the
   `GOATCOUNTER_TOKEN` secret), and `ACCESS_TEAM` / `ACCESS_AUD` (the dashboard
   lock, see below).

5. **Build variables** in the site's build environment: `PUBLIC_ALERTS_API` and
   `PUBLIC_TURNSTILE_SITE_KEY`. Until these are set, the site builds with no
   alerts UI at all — which is the correct state for a fork.

6. **Postal address.** CAN-SPAM wants a physical address in bulk mail. Set
   `POSTAL_ADDRESS` in `alerts/render.mjs` to a PO box or registered-agent
   address (**not** a home address). The footer omits the line while it is empty.

7. **Deploy:** push to `main` (the deploy workflow fires on `alerts/**`) or
   `npx wrangler deploy` from `alerts/worker/`.

### Schema migrations

`schema.sql` uses `CREATE TABLE IF NOT EXISTS`, which will **not** add a column
to a database that already exists. A new column needs an explicit `ALTER TABLE`
against the live database *before* deploying a Worker that selects it:

```bash
npx wrangler d1 execute aiwt-alerts --remote \
  --command "ALTER TABLE subscribers ADD COLUMN scope TEXT NOT NULL DEFAULT 'all'"
```

```bash
npx wrangler d1 execute aiwt-alerts --remote \
  --command "ALTER TABLE subscribers ADD COLUMN tz TEXT"
```

Applied so far: `subscribers.scope` and `subscribers.tz` (both 2026-08-15).
Each is safe to run ahead of the deploy — `scope` defaults to the previous
behaviour, and a NULL `tz` renders as UTC, which is what every row got before
the column existed.

### Times in emails

Email cannot run JavaScript, so a subscriber's local time has to be baked in at
send. `subscribers.tz` holds an IANA zone name (`America/Los_Angeles`) captured
from their browser, and `fmtWhen()` renders `16 Sep 2026, 16:59 PDT (23:59 UTC)`.
With no zone stored it falls back to UTC only.

The **name** is stored rather than an offset so each deadline resolves its own
DST — an offset captured in July would be an hour wrong for a January deadline.

It stays current on its own: `/me` returns the stored zone, and the reconcile in
`favorites.js` runs on every page load from a linked device, sending one
`/update` when the browser disagrees. Someone who moves is corrected on their
next visit. `/update` is a partial update, so that call carries only `tz` and
leaves every preference untouched. The manage page displays the zone in use, so
a wrong time is diagnosable rather than mysterious.

## Local development

`wrangler dev --env dev` from `alerts/worker/` runs the Worker locally; the
`dev` environment sets `DEV=1`, which is what lets `http://localhost:4321` (the
Astro dev server) through the CORS allowlist. Point the site at it with
`PUBLIC_ALERTS_API=http://127.0.0.1:8787`.

**Turnstile is fail-closed**, deliberately: with no `TURNSTILE_SECRET` set, the
Worker refuses every `/subscribe` and `/magic-link` request rather than becoming
an open relay that mails confirmation links to arbitrary addresses. So a local
Worker with no secret cannot complete a signup at all.

For local work and automated tests, use Cloudflare's published **Turnstile
dummy sitekeys and secret keys** — there are variants that always pass, always
fail, and always report a duplicate token, and they work on any domain including
`localhost`. The current values are on Cloudflare's own page and are not
reproduced here so they cannot go stale:

> <https://developers.cloudflare.com/turnstile/troubleshooting/testing/>

Set the always-passes secret with `wrangler secret put TURNSTILE_SECRET` (or in
`.dev.vars`, which is gitignored) and the matching sitekey as
`PUBLIC_TURNSTILE_SITE_KEY` in the site build. Never use a dummy key in
production: it passes everything, which is exactly the open relay the
fail-closed behavior exists to prevent.

## Signing in, and where each link goes

`site/src/scripts/alerts-session.js` is the **only** place that reads a `#t=`
fragment and writes the sign-in token. It is loaded on every page when the
feature is configured, so any page can be a landing page — which is what lets a
sign-in link point at the saved list rather than a settings form. It exchanges a
one-shot `magic` token for the durable `manage` one, clears the fragment before
any network call, unlinks on a 401, and then reconciles the saved list.

Two link types that must not converge:

| Link | Token | Lands on |
|---|---|---|
| Sign-in link (`/magic-link`, and re-subscribing an existing address) | `magic`, 15 min, single use | `/saved/` |
| "Manage preferences" in a digest footer | `manage`, nonce-bound | `/alerts/manage/` |

`scripts/alerts_session_test.mjs` pins both, and pins that no second module
writes the token. That is a structural check rather than a behavioural one: the
saved-list merge once existed in two places, the fix went to one, and the other
silently kept the old behaviour. A second copy is the failure mode worth a test.

Every page's signup block hides itself once the browser is linked and shows
"Alerts on for … · your saved list · manage" instead, so a signed-in visitor is
never shown a signup offer.

### The ordering rule, and why it has its own tests

The session module is a bundled `<script src>`, so Astro emits it as
`type="module"` — **deferred**. Every `is:inline` block on a page is a classic
script and runs *during* parsing, so all of them run **before** it. Two
consequences, both of which have bitten:

- A page that reads `window.awtAlertsSession()` on load sees `undefined` and
  paints "signed out". Fixed by the module calling `announce()` on init, which
  every consumer listens for.
- A page that reads `window.awtAlertsAdopt` sees `undefined` — and `await
  undefined` does not wait, it resolves instantly to nothing. `/alerts/confirmed/`
  read `.linked` off that and told every subscriber "this device is not linked",
  on every visit, while the linking succeeded moments later. The `announce()`
  fix did not cover it, because this consumer awaits a promise instead of
  listening for an event.

So `ALERTS_BOOTSTRAP` in `Base.astro` creates that promise in an inline `<head>`
script, before any consumer can exist, and the module resolves it rather than
reassigning it — reassignment would leave anyone already holding the bootstrap's
promise waiting out its 3-second fallback.

**The position is the fix**, so the tests assert position, not presence: the
bootstrap must sit inside `<head>` and ahead of `<slot />`, since page content
renders there, before Base's own scripts near `</body>`. Anything that reads the
session on load needs to survive running first — if in doubt, listen for
`awt:alerts-session` as well.

## What a subscription can express

Two independent axes. `scope` is *what* you hear about; `cadence` is *when*.

| `scope` | Covers |
|---|---|
| `all` (default) | The conference/topic filters — empty means everything — **plus** anything the subscriber saved, whatever the filters say |
| `starred` | Only saved workshops. Exists because empty filters mean "everything", so there was otherwise no way to ask for nothing-but-my-saved-list |

Three **independent** notifications, any combination:

| Notification | Sends |
|---|---|
| `weekly` | The Monday digest |
| `urgent` | A saved workshop's deadline is within 72 h |
| `changes` | Same-day, when a saved workshop's deadline moves |

An edition recorded as `not_running` is skipped, however imminent its stored
deadline: a rejected workshop proposal keeps a live OpenReview group whose
deadline ticks down like any other, and mailing someone about it would be worse
than saying nothing. The skip lives in `closingWithin()` — the one definition of
"imminent" shared by this 72 h pass and the digest's "closing soon" section — so
the two can never disagree about it. Marking an entry is otherwise **silent**: no
mail is sent to say a workshop stopped running, which is a deliberate gap rather
than an oversight (`alerts_diff_test.mjs` pins it, so a refactor cannot start
mailing by accident).

They were a single-choice `cadence`, which forced artificial combinations and
mislabelled one of them — `starred_changes` also sent the 72 h alert while its
label said "only when a deadline changes". Independent flags make every
combination reachable and each honestly named.

**Encoding.** The `cadence` column now stores a canonical comma-joined subset
(`weekly,urgent`), or `off` when nothing is enabled — so this needed no
migration. The four historical values are still parsed on read, forever:

| Legacy value | Parses to |
|---|---|
| `weekly` | weekly |
| `weekly_urgent` | weekly + urgent |
| `starred_changes` | urgent + changes (what it always did) |
| `off` | nothing |

Turning everything off *is* pausing; there is no separate paused state, and
`isMailable()` is "confirmed, not suppressed, at least one notification on".
`/subscribe` rejects an empty set (`no_notifications`) — confirming by email and
then never hearing anything is worse than an error — while `/update` accepts it
as pause. Paused rows always store `off`, so `/admin/subscribers`' `cadence !=
'off'` filter still holds.

Saved workshops are always included under `scope: 'all'` — that is
`matchesSubscriber`'s starred bypass, not something the subscriber configures.

Same-day change mail is deduped through `urgent_log` on the event's new
deadline value, under a `chg:` slug prefix so it cannot collide with the 72 h
alert's rows. Running the pipeline twice in one day therefore sends once.

## Daily operation

`alerts.yml` runs at 06:30 UTC, 73 minutes after `deploy.yml`'s 05:17 rebuild —
the offset exists so the diff always reads *today's* `workshops.json`. **If
deploy.yml's cron moves, move this one too.**

The offset is a hope, not a guarantee: GitHub starts scheduled jobs hours late
on a busy day, in either order. So the run checks rather than assumes. The feed
carries its build stamp (`generated_at`) and the snapshot keeps the stamp it was
projected from; if the two are equal the site has not been rebuilt since the
last run, and the job re-fetches every two minutes for up to thirty
(`ALERTS_FEED_WAIT_MS` / `ALERTS_FEED_POLL_MS`, both overridable — set the first
to `0` locally). If the rebuild still has not landed it logs a `::warning::` and
proceeds: the diff is empty by construction, urgent alerts still go out on the
data in hand, and the next day's run diffs both days. It never fails the job,
and it never re-triggers itself: the next day's run picks up whatever this one
could not.

Each run: fetch the feed → diff against the stored snapshot → record events →
urgent pass → weekly pass (this week's edition, to whoever has not had it yet)
→ maintenance. A failure fails the job loudly; GitHub's failure email is the
alert channel, as with every other job here.

The weekly window is anchored to the week's Monday (`WEEKLY_DOW`): `until` is
the most recent Monday on or before the run and `since` the six days before it,
both inclusive. Every run in a week therefore names the same edition — the
scheduled Monday run, a Tuesday dispatch that sends the digest a failed Monday
run did not, and a Sunday dry run republishing the page after a rendering fix
all produce the same seven days — and consecutive editions tile with no overlap
and no gap. A window measured back from the run clock could promise neither:
it shifted a day for every day a run was late, and the next Monday repeated
whatever the late one had reported.

Six days back from that Monday, not seven. Events are dated by the run that
observed them, Monday's run records Monday's events *before* it builds Monday's
edition, and the store is queried with `observed >= since` — so a seven-day
look-back started on the previous edition's day and reported it twice. It did,
on 2026-09-07: 15 of that digest's 72 events were repeats of the 31 August one,
and the run went red at *Validate before publishing* because four of them were
`announced` rows for workshops older than the window, so `/changes/` kept the
previous edition. `weeklyWindow()` in `alerts/diff.mjs` is the one definition,
used by the pipeline's query and the `since`/`until` it writes, by the digest's
label and passed-deadline cut-off, and — through the committed feed — by
`/changes/`. `windowLabel()` in `lib/events.mjs` then names the week in the
same words on both surfaces ("1 Sep 2026 – 7 Sep 2026"); before it, the mail
formatted both ends from the run clock while the page formatted one end through
the browser's locale tables, and the two disagreed by a day and a spelling.

**The weekly pass runs on every run, and is idempotent on the edition.** It
used to run on Mondays only, which made three things fragile: a Monday run the
scheduler started after midnight UTC skipped the week entirely, a Monday run
that failed before the pass did the same, and a run that failed *after*
sending (2026-09-07) left the page on the previous edition until someone
dispatched a republish. Now every run asks "has this edition been handled?"
and does only what is missing. Each subscriber is mailed an edition once — a
`wk:<until>` row in `urgent_log`, the same dedupe the same-day change mail
uses under `chg:` — with the audience fixed at the edition's close (confirmed
by the end of that Monday), so a Tuesday catch-up mails exactly who Monday
would have, and a Wednesday signup waits for the next edition rather than
receiving a days-old one. An empty digest is logged as handled too. The feed
is rewritten only when the edition differs from the committed file, so a quiet
Tuesday commits nothing. Re-running the job is therefore safe on any day.
Editions that closed before `WEEKLY_LOG_SINCE` (2026-09-08) were mailed by
code that kept no log and are treated as handled — the log's silence about
them means "sent", not "missed" — which is what kept the first run of the log
from mailing everyone the 7 September digest a second time.

The mail goes out before the feed is validated, on purpose: the digest is the
week's mail and the page its published copy, and a feed the validator refuses
costs the page one edition (it keeps the previous one) rather than costing every
subscriber their Monday. A red run at that step therefore means the mail went
and the page did not — see [below](#red-at-validate-before-publishing-after-the-mail-went-out).

**Dry run any time:** Actions → *Email alerts* → Run workflow. `dry_run` defaults
to true on manual runs; add `force_weekly` to preview every subscriber's
digest for this week's edition with the send-log ignored (the flag does nothing
on a real run — an edition is mailed once regardless). A dry run renders
everything and prints subjects and counts, but sends nothing, writes no
snapshot, and logs nothing — not urgents, not the edition.

### Reading the log

**The repository is public, so these logs are public.** Dataset facts are
printed exactly — workshops, events and slugs are on the site already, so hiding
them would cost debuggability and protect nothing. Everything derived from the
subscriber list is withheld:

```
1. feed: 924 workshops (generated 2026-08-17T05:50:29.336Z)
2. diff: 3 event(s) {"extended":1,"deadline_announced":1,"announced":1}
3. subscribers: some mailable
4. urgent: some sent, none failed (some already sent earlier)
5. weekly: some sent, none failed, none skipped (empty)
```

`none` and `some` stay distinguishable on purpose: "ran but sent nothing" and
"sent something" are the two states worth telling apart from a log, and a
failure still fails the job loudly by exit code.

Run it locally with **`ALERTS_VERBOSE=1`** for exact counts and one line per
recipient. Never set that in a workflow.

```
3. subscribers: 5 mailable
   digest #1: "14 deadline changes in your areas" (14 matched event(s))
   ...
5. weekly: 5 sent, 0 failed, 0 skipped (empty)
```

"Skipped (empty)" is the normal majority on a quiet week — a subscriber with
nothing to report gets no email at all.

Three rules are enforced in `scripts/alerts_run.mjs` at the output helpers
rather than at each call site, and pinned by `scripts/alerts_log_test.mjs`:

1. **No address**, on any path to stdout including errors.
2. **No count derived from the list** — `priv()` renders it qualitatively.
3. **No per-recipient lines.** This is the one that is easy to get wrong:
   redacting the numbers on those lines achieves nothing, because *counting the
   lines* recovers the subscriber total exactly. They are suppressed entirely.

### Who can see the list

| Route | Who | Notes |
|---|---|---|
| D1 `aiwt-alerts` | the Cloudflare account owning the zone | the only copy since the second account was decommissioned |
| `GET /admin/subscribers` | bearer `ADMIN_TOKEN` | also refuses any request carrying an `Origin`, so no web page can reach it |
| `ALERTS_ADMIN_TOKEN` repo secret | anyone with **write** access to the repo | inherent — a collaborator can push a workflow that dumps it. Worth reviewing the collaborator list periodically |
| Resend dashboard | the Resend login | shows recipient addresses of delivered mail |
| Public Actions logs | everybody | constrained to the three rules above |

No browser endpoint reveals whether an address is subscribed — they answer
identically either way, deliberately, so the API cannot be used to enumerate
subscribers. The `events` table holds no PII. Fork pull requests cannot read
secrets, and no workflow uses `pull_request_target`.

Residual, accepted as not worth the churn: `rl` bucket keys embed plaintext
addresses (`magic:someone@example.com:496368`) and expire within the hour.

Counts printed by runs *before* this was tightened remain public. Deleting those
old workflow-run logs, or making the repository private, are the only ways to
retract them.

## How many people are subscribed

```bash
node scripts/alerts_stats.mjs          # counts only, never an address
node scripts/alerts_stats.mjs --days 7 # signups in a shorter window
```

Aggregates only: totals, how many are confirmed vs awaiting confirmation vs
suppressed vs paused, which notifications they picked, and a per-day signup
sparkline. It reads D1 directly through wrangler rather than `/admin/subscribers`,
because that endpoint deliberately returns only *mailable* rows — it exists to
feed the digest — so it cannot see people who are pending, paused or suppressed,
which is most of what you want when asking whether signup is working.

**MAILABLE** is the number that matters: confirmed, not suppressed, not paused.
It is also the number to watch against Resend's free tier (100/day), since the
weekly digest sends one message per subscriber with something to report.

Two other views, neither of which needs this repo:

- **Resend dashboard** — delivery, bounces, complaints, and how close the daily
  send limit is. The authoritative source for anything about delivery.
- **GoatCounter**, if enabled — page views for `/alerts/`, which is the top of
  the funnel that `alerts_stats.mjs` shows the bottom of.

### The dashboard

<https://api.aiworkshoptracker.com/dashboard> — the same figures as the script,
plus where subscribers are and site traffic, on one page that works on a phone.

The **Paper matcher** card is how often `/find/` was used in the window:
searches (answered plus ended "unavailable"), requests turned away by a rate
limit, and what Jev billed — requests, input tokens, and the spend at the price
`lib/jev.mjs` records, which is an estimate of the bill rather than the bill.
It is read from the matcher's daily tally (`alerts/usage.mjs`; ARCHITECTURE.md,
"What is kept is a count"), which starts with the first search after the
Worker that introduced it deployed — earlier use was never recorded anywhere.
A flagged "Ended unavailable" is a visitor who was told the matcher is off; the
cause is under "The paper matcher says it is unavailable" below. Only requests that
passed Turnstile are counted, so the card is people, not probes.

The **How they heard** card is the sign-up form's optional "How did you hear
about AI Workshop Tracker?", counted once per address at its first
confirmation as a monthly tally in `kv` (`heard:<YYYY-MM>:<answer>`, `none`
when the question was left blank; `alerts/heard.mjs`, ARCHITECTURE.md "Email
alerts"). The answer is never stored with the address, so there is nothing to
look up per subscriber. No migration: the first confirmation after the Worker
that introduced it deployed is the first one counted. To read it without the
dashboard:

```bash
npx wrangler d1 execute aiwt-alerts --remote --command "SELECT k, v FROM kv WHERE k LIKE 'heard:%' ORDER BY k"
```

The queries behind it live in `alerts/stats.mjs` and are shared with
`scripts/alerts_stats.mjs`, so the page and the terminal cannot drift into
disagreeing about how many people are subscribed. The script still reads D1
directly through wrangler, which is deliberate: it keeps working when the Worker
does not.

**Why it is safe to host a page showing subscriber data.** Three independent
things, in order of what fails first:

1. **Cloudflare Access** authenticates at the edge. An unauthenticated request
   gets a login screen and never reaches the Worker.
2. **The Worker verifies the Access token anyway** (`src/access.mjs`). Access
   protects a *hostname*; if the Worker ever became reachable by another route,
   configuration alone would be bypassed. The algorithm is pinned to RS256 and
   the `aud` claim is checked, so a token minted for a different Access
   application is refused. Missing configuration fails **closed**.
3. **Nothing behind it can return an address.** Every stats query selects a
   `COUNT`, a date prefix, or a bucketed timezone.
   `scripts/alerts_dashboard_test.mjs` fails the build if one mentions `email`,
   or if `collectStats` runs an inline `SELECT` that dodges the shared queries.

That third one is the point. Access is a lock configured in a dashboard nobody
can review from the repo; the no-address rule is enforced by a test. If the lock
were ever wrong, what leaks is counts, not people. **Full addresses are
deliberately not available on this page** — use `alerts_stats.mjs` or query D1.

Honest limits: whoever can read the maintainer's email can request the login
PIN; Cloudflare sees the traffic, as it already does for the whole domain; and a
session stays valid on a device until it expires or is revoked (Zero Trust →
Logs → Access, or shorten the session duration on the application).

Regions come from the IANA timezone the browser reported at signup, bucketed to
a continent. **No IP geolocation anywhere**, and continent-level on purpose:
with a small list, "Europe/Zurich × 1" identifies a person about as well as
their address does.

The page loads nothing from anywhere — no scripts, fonts, or images — because
every external request would tell a third party that this page exists and when
it is read. Traffic is cached in `kv` for 15 minutes, and if GoatCounter is
down or unset, that section says so and the rest still renders.

#### Setting it up

Neither step can be done from this repo: Access is a Zero Trust dashboard flow,
and the GoatCounter token belongs to that account.

1. Cloudflare dashboard → **Zero Trust** → pick a team domain (one time only).
2. **Access → Applications → Add an application → Self-hosted.**
   Domain `api.aiworkshoptracker.com`, path `dashboard`.
3. Policy: **Allow**, Include → **Emails** → your address. Login method: the
   one-time PIN needs no identity provider.
4. From the application's Overview, copy the **Application Audience (AUD) tag**
   and the team name into `alerts/worker/wrangler.toml`:

   ```toml
   ACCESS_TEAM = "your-team"      # <team>.cloudflareaccess.com
   ACCESS_AUD  = "<the AUD tag>"
   ```

   Both are public identifiers, not credentials — an audience tag names an
   application, it does not grant entry to one.
5. Optional, for the traffic section: GoatCounter → **Settings → API** → create
   a token, then `npx wrangler secret put GOATCOUNTER_TOKEN`.
6. `npx wrangler deploy` from `alerts/worker/`.

Until steps 1–4 are done the route returns **403 to everything**, which is the
correct state for an unconfigured deploy — verify with:

```bash
curl -o /dev/null -w '%{http_code}\n' https://api.aiworkshoptracker.com/dashboard
curl -o /dev/null -w '%{http_code}\n' -H 'Cf-Access-Jwt-Assertion: garbage' \
  https://api.aiworkshoptracker.com/dashboard
```

## Things that go wrong

### "shrink guard: live dataset shrank to N from M"

The job aborted before writing anything, because the feed came back much smaller
than the stored snapshot. Almost always a bad deploy or a truncated fetch, not
200 deleted workshops.

1. Open `https://aiworkshoptracker.com/api/workshops.json` and check `count`.
2. If the feed is genuinely wrong, fix the site build; the next run recovers on
   its own — no state was touched.
3. If the dataset really did shrink that much (a mass deletion you intended),
   re-run after the next successful deploy; the guard is a ratio, so it clears
   once the snapshot catches up. Do **not** lower `SNAPSHOT_SHRINK_GUARD` to get
   past one incident.

### Red at "Validate before publishing", after the mail went out

The pipeline step succeeded — its `5. weekly:` lines say what was sent — and
`scripts/validate_changes_feed.mjs` then refused the feed it wrote, so nothing
was committed and `/changes/` still shows the previous edition. The messages
name the rows. Fix whatever produced them (on 2026-09-07 it was the window
overlap described under [Daily operation](#daily-operation)) and push; the
next daily run commits the edition on its own. To do it sooner, dispatch with
`dry_run` on any day — no `force_weekly` needed. Re-running the job is safe
either way: each subscriber is mailed an edition once, logged in `urgent_log`
under `wk:<until>`.

This should now be rare. Every row the pipeline writes carries the day it was
`observed`, so the validator's checks on a real row are exact — it belongs to
the window, and a workshop was not seen before its file existed — however late
the pipeline ran. The heuristic that refused the 2026-09-07 rows (a "new"
workshop whose file is older than the window) is a **warning** for rows that
say when they were seen, and an error only for rows that do not, which is what
a hand-written file looks like.

### The first run announced nothing

Correct. With no snapshot, everything looks new, so the first run seeds silently
and sends on the *second* run. Same after a snapshot is deliberately cleared.

### A subscriber says they got nothing

In order of likelihood: their digest was empty (quiet week — by design); they
never confirmed (unconfirmed rows are deleted after 48 h); a hard bounce set
`suppressed_at`; or they paused (`cadence='off'`). Check with:

```bash
npx wrangler d1 execute aiwt-alerts --remote \
  --command "SELECT confirmed_at, suppressed_at, cadence FROM subscribers WHERE email='…'"
```

### Duplicate urgent alerts

`urgent_log` is keyed `(email, slug, deadline_utc)`, so the same deadline value
can only alert once — an *extension* changes the value and deliberately re-arms
it. Two alerts for the same workshop within days is usually two real deadline
values, not a bug.

### The paper matcher says it is unavailable

`/find/` shows "unavailable" with a cause in parentheses; that cause is the
`detail` of the Worker's 503, and it is one of four:

| `detail` | Cause | Fix |
|---|---|---|
| `no TYPESAFE_API_KEY on the Worker` | the secret was never set, or was lost in an account move | `npx wrangler secret put TYPESAFE_API_KEY` from `alerts/worker/` — no redeploy needed |
| `the candidates feed could not be read` | `/api/match-candidates.json` is missing or malformed on `SITE_ORIGIN` — a deploy that failed, or a site built without the route | open the URL; redeploy the site. The Worker keeps serving a feed it already holds, so this only shows on a fresh isolate |
| `the model answered HTTP 401 (…)` (or another status) | TypeSafe rejected the request: a revoked key, a key pasted with a stray character, an exhausted balance | set the secret again, or top up; the text in parentheses is the API's own message |
| `the model did not answer` | every request succeeded but no answer could be read — the response shape changed upstream | see ARCHITECTURE.md, "An answer is read by index"; fix the reader and pin the new shape in `scripts/alerts_fit_test.mjs` |

The other answers are not faults: `captcha` (403) is Turnstile declining the
visitor, `rate_limited` (429) is one address past twenty requests in an hour,
and `busy` (429) is the day's five hundred spent (`alerts/config.mjs`) — it
resets at 00:00 UTC, and raising it is a decision about money, not a fix.

To reproduce the production path without touching the deployed Worker, run
the same code on Cloudflare's edge with Turnstile's always-passes test secret
(from the Cloudflare page linked under "Local development") and the key from
your shell:

```bash
npx wrangler dev --remote --env dev --port 8799 --var TURNSTILE_SECRET:<always-passes secret> --var TYPESAFE_API_KEY:"$TYPESAFE_API_KEY"
```

then `POST http://127.0.0.1:8799/match` with a `title`, an `abstract` and any
non-empty `turnstile_token`. It answers in under a second when healthy. The
`dev` environment binds the production D1, and `/match` writes only its
rate-limit counters and its daily tally there — so a search made this way
shows on the dashboard like any other. `wrangler tail` on the deployed Worker shows the
client's `::warning::` line for every failed request to Jev and Turnstile's
rejection codes — never a token, an address or the paper. Nothing opens an
issue for this: the "Jev did not answer" issue belongs to the scheduled jobs,
and the matcher's failures are visible to whoever is using it.

## Manual operations

**Delete one subscriber** (a support request, or a GDPR erasure by hand):

```bash
npx wrangler d1 execute aiwt-alerts --remote \
  --command "DELETE FROM subscribers WHERE email='…'; DELETE FROM urgent_log WHERE email='…'"
```

The self-service path is the manage page's "Unsubscribe & delete my data", and
every email's one-click unsubscribe does the same thing. There is no deactivated
state — unsubscribing is a `DELETE`.

**Rotate a secret.** `wrangler secret put <NAME>` and redeploy.

- `HMAC_SECRET` invalidates **every** outstanding token: confirmation links,
  sign-in links, unsubscribe links in already-delivered mail, and every linked
  device. Subscriptions survive; people re-link with a fresh sign-in link. Only
  do this on a suspected compromise.
- `ADMIN_TOKEN` must be changed in the Worker and in the repo secret
  `ALERTS_ADMIN_TOKEN` together, or the next pipeline run 401s.

**Revoke one person's tokens** without deleting them: rotate their nonce.

```bash
npx wrangler d1 execute aiwt-alerts --remote \
  --command "UPDATE subscribers SET nonce=lower(hex(randomblob(16))) WHERE email='…'"
```

**Re-send this week's digest to one person** (it bounced, or they asked): drop
their send-log row for the edition and the next run mails it again.

```bash
npx wrangler d1 execute aiwt-alerts --remote \
  --command "DELETE FROM urgent_log WHERE email='…' AND slug='wk:2026-09-07'"
```

**Reset the snapshot** (forces a silent re-seed on the next run):

```bash
npx wrangler d1 execute aiwt-alerts --remote --command "DELETE FROM kv WHERE k='snapshot'"
```

## Moving to another Cloudflare account

Done once, on 2026-08-17, for the reason in
[Why the Worker must not live on `workers.dev`](#why-the-worker-must-not-live-on-workersdev).
Order matters: the old Worker keeps serving throughout, so the only visible
moment is step 7.

1. **Export D1.** `npx wrangler d1 export aiwt-alerts --remote --output=full.sql`
   from the old account.
2. **Split the `kv` snapshot out of the dump.** A single row holds ~450KB of
   projected feed, and importing it fails with `SQLITE_TOOBIG` — D1 caps the
   size of one statement, not of the database. Strip lines matching
   `INSERT INTO "kv"` (wrangler quotes the table name) into a separate file and
   import the remainder.
3. **In the new account:** create the D1, apply `schema.sql`, import the
   stripped dump, and paste the new `database_id` into `wrangler.toml`. Confirm
   it took — a stale id silently writes to the *old* database and everything
   looks fine until it doesn't.
4. **Create a Turnstile widget** there. Site keys are account-scoped; the old
   one fails validation against the new secret, and the failure surfaces to
   users as "the anti-spam check didn't pass".
5. **Set all five secrets.** `HMAC_SECRET` cannot be read back out of a Worker,
   so it is necessarily new — see the warning below. `RESEND_WEBHOOK_SECRET` is
   also new, because a Resend webhook URL is immutable and the endpoint has to
   be deleted and recreated.
6. **Deploy with the custom domain attached** (`workers_dev = false` plus the
   `[[routes]]` block), then restore the snapshot through
   `PUT /admin/kv/snapshot` — the admin API has no statement-size limit. Skip
   this and the next run re-seeds silently, missing a day of deadline changes.
7. **Switch the site over**: repo *variables* `ALERTS_API` and
   `TURNSTILE_SITE_KEY`, repo *secrets* `ALERTS_API_BASE`, `ALERTS_ADMIN_TOKEN`,
   `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. The two variables are baked
   in at build time, so this needs a deploy, not just a settings change.
8. **Repoint the Resend webhook** at the new origin.
9. Verify, then delete the old Worker and D1.

> **A new `HMAC_SECRET` invalidates every token in circulation.** Linked devices
> sign out, and unsubscribe links in already-delivered mail stop working. The
> second is the one that matters: a dead unsubscribe link earns spam
> complaints. With a small list, re-sending is cheap insurance; with a large
> one, carry the old secret over as a verify-only fallback first.

## The `events` table

Append-only, no PII: one row per dataset change we observed, with the same
"`observed` is when *we* noticed, not when organizers changed it" semantics as
`deadline_history` in the workshop YAML. It powers the weekly digest's "what
changed this week" and the public [`/changes/`](https://aiworkshoptracker.com/changes/)
page (ARCHITECTURE.md, "`/changes/` — the same week, as a public page"). Rows
older than 90 days are pruned by the daily maintenance call, and so are
`urgent_log` rows older than that — they dedupe the 72 h alert on a deadline
value, and one that old has long passed.

## Growing past the free tier

Resend's free tier is **100 emails/day**. The weekly digest sends one message per
subscriber with something to report, so the practical ceiling is around 90
subscribers on a busy Monday. Before then, either upgrade Resend (~$20/mo) or
implement the SES adapter — `sendBatchSes()` in `alerts/worker/src/mail.mjs` is
the stub, and `sendBatch()` is the only function that needs repointing. SES needs
SigV4 signing (`aws4fetch` works in Workers) and a support ticket to leave the
sandbox, and has no true batch endpoint, so keep the "one result per message, in
order" contract or `urgent_log` will record sends that never happened.

`MAX_SUBSCRIBERS` (5000, in `alerts/config.mjs`) is a separate, much higher
backstop against a signup flood; it is not the provider limit.

## Removing the feature entirely

1. Unset `PUBLIC_ALERTS_API` and rebuild — every trace disappears from the site.
2. Delete `.github/workflows/alerts.yml`, `alerts-worker-deploy.yml`, `alerts-ci.yml`.
3. `npx wrangler delete` the Worker and drop the D1 database.
4. Delete `alerts/`, `scripts/alerts_*`, `scripts/gen_alerts_ids.mjs`,
   `site/src/components/AlertsSignup.astro`, `site/src/pages/alerts/`,
   `site/src/scripts/alerts-session.js`, `site/src/scripts/star-merge.js`, and
   the sync block in `site/src/scripts/favorites.js`. The paper matcher goes
   with it: `site/src/pages/find.astro`, `site/src/scripts/find.js`,
   `scripts/find_ui_test.mjs`, the `/find/` link in `site/src/pages/index.astro`,
   `site/src/pages/api/match-candidates.json.ts` with `lib/match_candidates.mjs`
   and its test, and `lib/paper_meta.mjs` with its test.
5. Decide about `/changes/`. `site/src/pages/changes.astro` renders
   `data/changes.json`, which only this job writes; with the job gone the page
   shows its empty state forever. Either delete the page together with
   `data/changes.json`, `scripts/validate_changes_feed.mjs` and
   `scripts/changes_feed_test.mjs`, or keep the file as the last published week.

Nothing else references them. Saved lists in visitors' browsers keep working —
they never depended on the server.
