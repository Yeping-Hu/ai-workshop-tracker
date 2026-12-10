# Automation

Scheduled GitHub Actions do the routine data work unattended, so the maintainer's
job is the part that needs judgement: reviewing PRs and working through the
auto-updated "Data health" issues (~1–2 h/week in deadline season, less
otherwise).

**Publishing is zero-touch for OpenReview data and for the main-conference facts
the community trackers hold.** The weekly discovery job, the daily
imminent-deadline re-check, the daily editions sync and the monthly paper refresh
validate their changes and, on success, commit straight to `main` and trigger a
deploy — newly announced workshops and conference deadlines appear on the site
with no human action. If validation fails, nothing is committed and GitHub emails
the repo owner (that email is the alert channel; the editions sync also opens a
`data-health` issue, see below). Community submissions via the issue form still arrive as pull requests
for human review, as do dependency updates.

About's "How often is AI Workshop Tracker updated?" answer states the cadence of
six of the jobs below (deploy, the imminent re-check, the editions sync,
discovery, the official-list check, the paper refresh) from `CADENCE` in
`site/src/lib/facts.mjs`; `scripts/site_facts_test.mjs` fails when one of their
schedules no longer matches what the page says, naming the sentence.

| Workflow | Trigger | What it does |
|---|---|---|
| `validate.yml` | PRs & pushes touching data, `schema/`, `scripts/`, `lib/` or a workflow | Schema + sanity checks and every standalone suite; comments fixes on the PR. Workflows are in the trigger because a dozen suites read them and one runs the JavaScript inside two of them |
| `pr-build-check.yml` | PRs & pushes to `main` | Builds the site, then runs the suites that need `site/dist` (`pagefind_index_test.mjs`, `saved_repair_test.mjs`) and the three browser suites — `ui_test.mjs` on the fork build, `alerts_ui_test.mjs` and `shipped_ui_test.mjs` on the alerts-configured one. The only job that asserts anything about the page it ships; it runs on pushes because work lands here without a PR |
| `smoke.yml` | after each deploy, daily, manual | Runs `scripts/smoke_test.mjs` against the **live** site — the only check that sees what a reader gets rather than a locally built artefact: the pages answer, the board and search work, `/conference/` lists the deadlines, a DOI resolves to BibTeX through the live registries, the vendored MathJax renders. Opens or updates a `smoke`-labelled issue on failure, closes it on the next green run |
| `deploy.yml` | push to `main`, daily, manual | Build & deploy (daily run refreshes derived statuses) |
| `discover.yml` | weekly | Discovers new workshops/venues/deadlines from OpenReview, backfills a `website`/deadline/tracks that organizers published after the venue was imported, and syncs extensions (later-only); each new venue's topics are judged by Jev, with the keyword table standing in when Jev cannot be asked — and the run ends by re-judging any entry still marked as tagged that way (`retag_topics.mjs --pending`), so an outage costs its imports a week, not their topics → commits to `main`. Opens the `data-health` issue "Jev did not answer" when requests to Jev failed — quoting the error and listing, with links, the workshops still waiting for a judgment (`scripts/waiting_topics.mjs`) — closed by the next run in which every request succeeded |
| `recheck-imminent.yml` | daily | Re-checks only deadlines within `[−7d, +14d]` for extensions (one lookup each, later-only) → commits to `main` |
| `backfill-deadlines.yml` | daily | `scripts/backfill_deadlines.mjs` — fills a **blank** `submission_deadline` for OpenReview-linked, single-deadline entries (fill-only, never overwrites) → commits to `main` |
| `sync-tracks.yml` | daily | `scripts/sync_tracks.mjs` — refreshes the per-track deadlines of **multi-track** venues from their sub-track child groups (fill blanks, later-only per track), re-deriving the headline → commits to `main` |
| `sync-proposal-calls.yml` | daily | `scripts/sync_proposal_calls.mjs` — keeps `data/proposal_calls.yml` (each conference's call-for-workshop-proposals deadline) in step with the proposal venue OpenReview registers under the conference's prefix: records a cycle once its deadline is published, later-only afterwards, freeze on hand edit → commits to `main` |
| `sync-editions.yml` | daily | `scripts/sync_editions.mjs` — keeps the main conference's facts in `data/editions.yml` (paper and abstract deadlines, notification, dates, place, website) and the acceptance-rate history in `data/acceptance_rates.yml` in step with the community trackers ccfddl/ccf-deadlines (deadlines and acceptance rates), huggingface/ai-deadlines and lixin4ever/Conference-Acceptance-Rate (older acceptance rates): a row appears for this year and next once an edition's dates are known, blanks are filled, bot values follow the trackers (deadlines later-only), a person's values are frozen → commits to `main`. Keeps one `data-health` issue of what needs a person ("conference editions to review") and opens another if the job itself fails |
| `openreview-refresh.yml` | monthly | Re-fetch paper caches for recent years (`scripts/fetch_openreview.mjs --recent`) → commits to `main` |
| `issue-to-pr.yml` | "Add a workshop" issue form | Converts the form to a YAML file + PR, validates, reports back |
| `edit-to-pr.yml` | "Edit a workshop" issue form | Applies the edit to the existing YAML + PR (timezone-safe), validates, reports back |
| `resync-deadline.yml` | manual | Re-pull one workshop's deadline from OpenReview's duedate (either direction) |
| `deadline-review.yml` | daily | One consolidated issue listing deadlines that need a human decision — including ones OpenReview reopened after they had closed, where the site says shut and OpenReview says open — daily because it is the only job that ever looks at a **human-edited** deadline, which freeze-on-touch excludes from every automatic sync. Comments when a workshop first appears, since editing an issue body notifies nobody, and hides that comment once everything it named has left the issue (see *A ping is hidden once it has done its job*). Also reports a `website` that changed on OpenReview (reported, never applied), a stored `openreview_venue_id` that no longer resolves — with the verified replacement when the workshop merely moved namespaces, or the not-running decision when the entry was already acknowledged as absent from the official list, since off the list *and* gone from the conference's OpenReview namespace is what an independent event looks like (see *An OpenReview venue is not proof a workshop was accepted*) — and names any entry OpenReview could not answer for rather than counting it. A run OpenReview answered nothing in leaves the issue as it was, and only review rows count as new (see *An empty answer is not an answer*). |
| `official-list-check.yml` | weekly | Reconciles the corpus against each conference-edition's **official accepted-workshop list** (`data/editions.yml` → `workshop_list_url`), and proposes one from the conference's `announcement_feed` where none is configured and the conference has not ended. One consolidated issue: entries we track that are not on the list (ranked so a still-open call comes first), acknowledged entries whose venue has since left the conference's OpenReview namespace (the independent-event signature — see below), listed workshops we do not track, and title/website drift; comments on what is new and hides those comments once resolved, like `deadline-review.yml`. Reports only — see below. |
| `official-list-decision.yml` | manual | Records one decision the official-list report asked for — `not_running` / `review_ack.official_list` via `scripts/mark_not_running.mjs` (a later verdict supersedes the earlier one in either direction, so a changed mind never fails the dispatch), or adopting/declining a drifted name or website via `scripts/apply_official_list.mjs` → commits to `main` |
| `series-audit.yml` | weekly, manual | `scripts/series_audit.mjs` — asks Jev whether each candidate pair of entries (a shared OpenReview stem across conferences, or agreeing names across years in one conference; nothing already linked) is one workshop series, records every answer in `data/series_links.yml` → commits to `main`, and keeps one `data-health` issue ("workshop series to confirm") of the pairs between 0.4 and 0.9. The build links what cleared 0.9 (ARCHITECTURE.md, "Related entries", signal 5). Dispatching it with two slugs and `same`/`different` records a person's verdict, which outranks the model. Without a `TYPESAFE_API_KEY` it asks nothing; when requests to Jev failed it opens the same "Jev did not answer" issue discovery does, waiting-workshops list included, since whichever job runs last rewrites the body |
| `stale-check.yml` | weekly | One consolidated issue listing entries needing follow-up |
| `link-check.yml` | monthly | One consolidated issue listing broken URLs Before running, `scripts/lychee_exclusions.mjs` appends every `review_ack.website` to `.lycheeignore`, so a URL deliberately removed as dead is not re-reported each month. |
| `alerts.yml` | daily, manual | `scripts/alerts_run.mjs` — diffs `/api/workshops.json` against yesterday's snapshot, records events, sends urgent starred-deadline alerts, and the week's digest — an edition closes each Monday and is mailed to each subscriber once, on the first run on or after it — committing that edition's `data/changes.json` for the `/changes/` page. |
| `alerts-worker-deploy.yml` | push touching `alerts/**`, `lib/identity.mjs`, `lib/events.mjs` or `lib/jev.mjs`; manual | `wrangler deploy` of the alerts Worker, after checking `alerts/ids.json` is in sync with the data vocabulary. The three `lib/` files are inside the Worker bundle (`lib/jev.mjs` for the paper matcher's `/match`) |
| `alerts-ci.yml` | PRs & pushes touching `alerts/**`, `scripts/alerts_*`, the `lib/` files the Worker bundles, the two site sync scripts, or the conference/topic vocabularies | The thirteen pure-logic alerts suites (tokens, diff, matching, rendering, sending, rate limits, mail, star-merge, session, dashboard, log hygiene, the paper matcher, the "how did you hear" tally) plus the ids sync check |

## A ping is hidden once it has done its job

Three workflows keep one self-maintaining issue each and rewrite its body on
every run: `deadline-review.yml`, `official-list-check.yml` and
`sync-editions.yml`. Editing a body notifies nobody, so each also comments when
an item first appears ("New since the last run — …"), and that comment is the
part that reaches anyone. It also outlives its news. Items get synced,
acknowledged or fixed, while the issue stays open as long as anything else is
listed, so the comments piled up: *deadlines to review* had collected nineteen
by 2026-10-17, one of them 946 lines long. Deleting them did not help. GitHub
records the deletion of someone else's comment as a timeline line of its own,
so the maintainer's twenty deletions became twenty "deleted a comment" lines.

So each run now hides (minimises, reason "resolved") every earlier ping none of
whose items is still in the body, and hides them all when it closes the issue.
A hidden comment collapses to one line anyone can expand, nothing is deleted,
and a ping that still names an open item stays as it is. Hiding is
housekeeping and never fails a run: if GitHub refuses (the workflow token's
right to minimise is not documented), the step warns once and carries on, and
the issue is exactly what it would have been without this.

What counts as an item differs per issue: entry files on review rows for the
deadline review, entry files and candidate list URLs for the official list, the
stable keys in the report's trailing comment for the editions review. Each rule
lives in `scripts/issue_pings.mjs`, imported by the workflow's issue step,
because the same rule decides both "new since the last run" and "resolved" —
two copies would eventually disagree, hiding a ping whose item is still listed.
`scripts/issue_pings_test.mjs` runs all three issue steps for real against a mock
client, feeding back the pings each one posts. The six pings already resolved
on 2026-10-19 were hidden by hand the same way.

## An OpenReview venue is not proof a workshop was accepted

Every workshop record comes from an OpenReview venue group. OpenReview creates
those during a conference's **proposal** phase, so a **rejected** proposal keeps a
live group with an open `/-/Submission` invitation and a duedate that ticks down
exactly like an accepted workshop's. Discovery cannot tell them apart, and until
`official-list-check.yml` there was no second opinion anywhere in the pipeline:
NeurIPS 2026 accepted 102 workshops, OpenReview exposed 119 venue groups, and the
site advertised an Open call for a workshop whose own website had 404'd.

Three things follow, and they are the whole design:

- **Discovery is unchanged and stays the only thing that creates a record.** The
  reconciliation is additive. A conference-year with no configured list — and no
  announcement feed to propose one — is simply not reconciled, exactly as before.
- **The check reports; it never applies.** An official list is authoritative for
  *presence*, not for *absence*. A workshop can be running and merely not be a
  "workshop" in that list's sense: affinity events (WiML, QueerInAI, LXAI…) and
  competitions are legitimately off-list, and the conference still hosts them
  under its own OpenReview namespace (`NeurIPS.cc/2026/Workshop/WiML`). So
  off-list means *a human should look*, and the two verdicts are recorded by
  dispatching `official-list-decision.yml`: `not_running` for an edition that is
  not the conference's, `review_ack.official_list` for one that is and should
  stop being reported.
- **Off the list *and* outside the conference's namespace is the organisers' own
  statement.** The line between the two verdicts is the OpenReview namespace,
  not anyone's reading of a website. UniReps 2026 and ML4PS 2026 were both
  imported from `NeurIPS.cc/2026/Workshop` during the proposal phase, were absent
  from the 102 accepted, and within days had moved to their own namespaces
  (`UniReps.org/2026/Workshop`, `ML4PS/2026/Workshop`) with websites that no
  longer claimed NeurIPS. Such an event is independent — co-located in time and
  city, not the conference's workshop — and is recorded `not_running`
  (`not_on_official_list`, with a `note` saying where it runs, so the page keeps
  pointing readers at the real call). The corpus bears the criterion out: when
  the rule was written (2026-09-04) 935 of 936 OpenReview-linked entries sat in
  their conference's namespace, and the one that did not was ML4PS. Both checks
  apply it — `hostedByConference()` in `lib/official_match.mjs` is the predicate:
  the weekly one reports an acknowledged entry whose id has left the namespace
  (`independent`) and says outright which verdict an off-list entry outside it
  should get, the daily review reports an acknowledged entry whose group has
  gone, and each asks for the decision rather than a new id. Still a human's
  dispatch, because a wrong marking hides a live call and does not self-heal —
  every job skips a marked entry.
- **A name or website that disagrees with the list is classified, not just
  reported.** Three real NeurIPS 2026 cases were three different situations, so
  "always adopt the list" is wrong: our stub name loses to the official title
  (AgenticOS), our venue-noisy name loses to it (BabyVLM), and our real name
  BEATS `AI4Mat-NeurIPS-2026`, which is acronym+venue+year — the very shape
  `stripVenueFromName` strips everywhere else. `classifyNameDrift` decides from
  the two token sets alone (`nameTokens` already discards venue words and the
  year); `classifyWebsiteDrift` adopts only when our stored URL is the
  conference's own site, i.e. a placeholder. Anything else stays a person's call.
  Note the fix for a venue-noisy stored name is to take the official title, NOT
  to widen the stripper: roughly one stored name in seven carries a conference
  name or year and nearly all do so legitimately ("4th CoRL Workshop on…",
  "co-located with NeurIPS 2025"), so a stripper aggressive enough to catch the
  handful of bad ones would mangle correct ones.
- **A track is named for its track, not for the list.** A workshop's separate
  track files all match its one listed entry, and the list prints one title and
  one URL per workshop. So once a sibling carries the official title (or URL), a
  track whose name (or site) says something else is not reported:
  "FAST TRACK BabyVLM…" and "VLM4RWD Challenges" were, and the report told the
  first to adopt the workshop's title, which would have given two entries one
  name. Until some sibling carries the title, each one that differs is still
  reported; taking it for the main entry quiets the tracks on the next run.
  On 2026-10-19, 13 listed workshops were matched by 29 of our track files, and
  those two were the only name rows the rule removed.
- **A marked entry is never deleted.** Its OpenReview group is still live, so the
  next weekly crawl would re-create a deleted file — the same lesson
  `merged_venue_ids` records for duplicates. Keeping the file is what makes the
  decision stick, and it keeps the page alive for anyone who already starred or
  linked it. Eight scripts skip a marked entry — six through the exported
  `isNotRunning()` predicate, plus `stale_check.mjs` (which reads the derived
  status) and `lychee_exclusions.mjs` (a deliberately dependency-free line scan,
  so a tombstoned workshop's dead homepage is not reported broken every month).
  Two of those filters (`deadline_crosscheck.mjs`, `stale_check.mjs`) are
  load-bearing rather than tidiness, since without them marking an entry would
  move it off the board and into a daily issue forever.

**"Could not be read" is a failure of the check, never a verdict on the corpus.**
Both announcement blogs sit on one shared host, and it has twice answered a
GitHub runner with a short 200 carrying no list while serving the real page to
everyone else — once recovering on its own two and a half minutes later, with
nothing changed at either end. The check filed "the URL is probably wrong"
against two URLs that were correct, and because the job is weekly it stood for
days. Zero items has two causes needing opposite fixes, so the report now says
which one it is: `describeResponse` classifies what actually arrived as a
`refusal` (a wall — wait and re-run), a `stub` (too little text to be the page),
or a `page` (real, so the bug is the extractor), and quotes its title and first
words. A configured list is re-read across `EMPTY_RETRY_BACKOFF_MS` — minutes,
not the five seconds that could not outlast the refusal actually observed —
while a candidate probe gets one attempt, since a missed proposal files nothing.
Every page a run fetches is cached, because walking each conference's feed once
per unconfigured edition-year spent 22 requests on that one host in nine
seconds, nine of them exact repeats; it is 14 now, and the burst was itself a
reason to be rationed.

**Adopting from one source declines the other.** Taking the official list's title
or URL implicitly rejects OpenReview's, and the daily cross-check cannot know
that — it would open a fresh "renamed on OpenReview" row the next morning for a
decision just made deliberately, in a *different* issue. `--adopt` therefore also
records the displaced upstream value as `review_ack[field]`, which is exactly that
field's job. The decision is `declinedUpstreamValue()` in
`deadline_crosscheck.mjs`, expressed in terms of the very `titleDrift` /
`websiteDrift` rules that would fire, because a second implementation of "does
this count as drift" would eventually disagree with the report it exists to quiet.
`--adopt` is idempotent for the same reason: re-running it on an entry already
adopted reconciles the OpenReview side rather than exiting as a no-op.

**Some lists link an OpenReview group rather than a homepage.** Four of ICLR
2024's twenty do. That is not a website — `websiteKey()` drops the query string,
so every such link normalises to the single key `openreview.net/group`: they
matched each other, the header's count disagreed with the list it printed, and
each produced a row advising that our website should be `openreview.net`. The id
is now parsed out and used as a **match tier ahead of the URL tier** (a venue id
is the corpus's own primary key), matched listings are tracked by index rather
than by a normalised key so two can never collide, and such a link can never be
evidence that a stored `website` is wrong.

**Finding the list is automatic; adopting it is not.** `conferences.yml` carries
an optional `announcement_feed` (NeurIPS and ICLR publish one), and the weekly job
walks it — following `?paged=N`, since a ten-item window is too tight for a weekly
cadence — for a post whose title names workshops and the year, excluding
competitions, tutorials, newsletters and calls for proposals. Each candidate is
parsed and checked against the corpus, and proposed only if it clears both guards:
at least `MIN_LISTED` items **and** at least half of them matching workshops we
already track. Adopting it is still one human dispatch, because a page that reads
as empty or wrong would report the entire corpus as rejected — by far the worst
thing this check could produce. A list is proposed only for an edition that has
not ended (`proposesCandidate()`, by the site's own rule: over the day after
`end`). What a list protects is a reader from an open call that will never be
judged, and a finished conference has none. ICLR 2024 and 2025 sat in the issue
as candidates for weeks, and adopting them would have added five rows that can
never close (listed workshops that never used OpenReview, which no crawl finds
and nothing can acknowledge) to reach one real fix. A list already configured
is still read whatever the date. That is also why no `{year}` URL template is used
as a fallback: the templated schedule pages are JS-rendered and yield zero
anchors, which is indistinguishable from "everything was rejected".

## Proposal calls come from the same prefix

`data/proposal_calls.yml` — when organizers can apply to host a workshop — was
hand-typed, and the homepage showed three closed calls and no open one while
`ICLR.cc/2027/Workshop_Proposals` already existed on OpenReview. The conferences
that run proposals through OpenReview register that venue under the same prefix
discovery already knows (`CONF_TEMPLATE`), with the trailing `Workshop` swapped
for `Workshop_Proposals` (ICRA: `WT-Pre-Proposals`), and its deadline is
published exactly where a workshop's is: the group's `date` line first, the
`/-/Submission` invitation's `duedate` as the fallback. So the daily
`sync-proposal-calls.yml` reuses the readers and the gates and adds only what is
specific to a cycle:

- **Probe this year and next** for every conference, by suffix vocabulary
  (`PROPOSAL_SUFFIXES`), until a row exists; a row with `openreview_venue_id` is
  looked up directly. A conference without a proposal venue on OpenReview simply
  gets two 404s a day and keeps its hand-written row.
- **No row until a deadline parses.** The group precedes the public call — ICLR
  2027's existed with an empty date line and no invitation while iclr.cc's page
  was still a 404 — so an empty group is `no-deadline-yet`, not a cycle.
- **Hand-typed rows are adopted, never overwritten.** A row with no
  `deadline_notes` is compared by instant: a later value on OpenReview is
  applied and stamped (ICRA 2027's row said 07:59 UTC; the invitation says
  11:59), an equal one is re-expressed in UTC and stamped, an earlier one only
  gains the venue id. A row whose call closed more than `DEADLINE_LOOKBACK_MS`
  ago is not looked up at all. A human `deadline_notes`, or a stamp that no
  longer matches the value, freezes the row.
- Failures are recorded and retried once, then named (`writeUnverified`); a
  failed lookup never blanks or removes a row, and the job exits 0.

Rules are pinned by `scripts/proposal_calls_test.mjs`; the file is checked by
`validate.mjs` like `editions.yml`, which also warns when a conference's newest
cycle closed over a year ago with no successor.

## Main-conference facts come from the community trackers

`data/editions.yml` began as hand-typed conference dates and grew the main
conference's deadlines, notification date, place and website, plus
`data/acceptance_rates.yml`, because the conference hub and year pages answer
"neurips 2026 deadline" and "iclr acceptance rate" (ARCHITECTURE.md,
"Main-conference deadlines, dates and acceptance rates"). Nobody types those
dates here: three MIT-licensed community projects already maintain them, and the
daily `sync-editions.yml` reads their raw files from GitHub —
`ccfddl/ccf-deadlines` (`conference/AI/<id>.yml` and `accept_rates/AI/<id>.yml`),
`huggingface/ai-deadlines` (`src/data/conferences/<id>.yml`) and the README
table of `lixin4ever/Conference-Acceptance-Rate` — and applies the same
discipline as the OpenReview syncs (`scripts/sync_editions.mjs`):

- **Two trackers, one record.** Per field the first tracker with a value wins:
  deadlines from ccfddl, dates and place from ai-deadlines, the edition's site
  from ccfddl; start and end travel as a pair. The two agreed on every deadline
  they both held when this was built; a disagreement over an hour is printed
  and the precedence still decides.
- **Zones.** AoE and UTC are kept as the call states them; a fixed offset
  ("UTC-8", "PST") becomes the UTC instant. Both deadlines of a row share its
  zone. An abbreviation that names two zones (CST, IST) is refused and the
  deadline named, rather than guessed fourteen hours wrong.
- **Hand-typed values are adopted, never overwritten.** The bot stamps what it
  wrote per field in the row's `synced` mapping; a field that still matches its
  stamp is the bot's to update, one that differs was edited by a person and is
  frozen, one with no stamp is a person's and is only filled when blank.
  Deadlines move later only (an earlier upstream value is printed, not
  applied); dates, place, site and notification follow an upstream correction
  either way. A changed `timezone` freezes both deadlines.
- **New rows only for this year and next**, and only once a tracker knows the
  edition's `end` (validate.mjs requires one, and it is what "Past" derives
  from). Older years fill existing rows but never gain one.
- **Acceptance rates: two tables, one record.** Per conference-year the first
  table with a row supplies all of it — rate and counts together, because the
  tables count by different conventions (valid vs. all submissions) and a mix
  would match neither — and its `source` names that table. ccfddl's
  `accept_rates/` comes first. Each row there names where it was read, mostly
  the conference's own fact sheet or blog. Checked on 2026-10-06 against those
  primary sources, the ten conference-years where the two tables disagreed went
  seven to ccfddl and none to lixin, with two defensible either way and one
  unsettled. Until 2026-10-06 the lixin table was the only source; it stopped
  at NeurIPS 2025 (its last commit, 2025-09-23), so no 2026 edition had a rate
  and ICRA, IROS, CoRL and COLM had none at all, while the job stayed green — a
  dormant source looks exactly like a quiet one. ccfddl lags as well (its
  NeurIPS 2025 row landed 2026-09-27), so neither is assumed current: a year
  either table has is shown, and an ended edition neither has goes to the
  review issue. lixin still fills the years ccfddl does not reach back to
  (NeurIPS 2014–2020, ICML 2015–2022, …), and its oral / spotlight / poster
  breakdown is carried onto a ccfddl row when the accepted counts are the
  same. Rows the bot wrote are replaced by the fresh read; a row anyone else
  wrote is kept and wins. A row whose rate contradicts its counts by over a
  point is skipped and named — the lixin table has one such typo (ECCV 2014).
  A table, or one conference's ccfddl file, that cannot be fetched or yields no
  rows is a failed fetch and stands in with what it contributed last time —
  including a lixin breakdown or year stored on the ccfddl row above it — so
  an outage changes nothing. A row validate.mjs would refuse (a year outside
  its window, no usable rate) is skipped and named rather than written, since
  one refused row would hold back the whole day's commit.
- A tracker that cannot be fetched is named and the others still apply; nothing
  is ever blanked or removed; the job exits 0. Each file is written only when a
  row changed, through the one serializer that owns its header comment.

A tracker files a conference under our id unless `SOURCE_IDS` says otherwise
(NeurIPS is `nips` on ccfddl), so a conference added per `skills/add-conference/`
is picked up with no change when the file names match. Rules are pinned by
`scripts/editions_sync_test.mjs`; both files are checked by `validate.mjs`.

**What needs a person goes to an issue.** The script's `--report` writes the
body of one self-maintaining issue, *Data health: conference editions to
review* (label `data-health`), which the workflow updates in place, comments on
when an item is new (editing a body notifies nobody; the comment is hidden once
its items are gone, see *A ping is hidden once it has done its job*), and closes
when nothing is left. It lists only what the sync will not settle on its own, and only while it
still matters (the edition not over, the deadline in question still ahead):

- a tracker gives an **earlier** deadline than the stored bot value (later-only
  declined it; if the correction is real, set the value by hand);
- the two trackers **disagree** on a deadline by more than an hour (the
  precedence chose one; check the official call);
- a value **you typed differs** from what the trackers now say (yours stands;
  edit the row if the tracker is right);
- a tracker value was skipped as **implausible**;
- a tracker knows a **deadline but no dates**, so no row could be created (add
  a row with `end` by hand and the deadline flows in);
- the **next cycle should have appeared**: the previous call's anniversary, at
  the conference's own cadence (a biennial one is not asked for yearly), is
  within 90 days and no later edition has a deadline — dropped again 180 days
  past it, so a conference that stopped does not sit there for ever;
- **acceptance rates neither table has** for editions that ended over 120 days
  ago, or a recent table row that contradicts itself with no other row to stand
  in (add a hand row with your own `source`; it wins).

A run that **fails** — a crash, or validation refusing what a tracker sent, so
nothing was committed — opens *Data health: the conference-edition sync failed*
with the log, comments on it while it keeps failing, and the next green run
closes it, so an open one means "failing right now". Run the script by hand
with `--dry-run` to see what a run would do, or `--report review.md` to read
the review body locally.

## The alerts job is outside the data-write group

`alerts.yml` commits exactly one file — `data/changes.json`, when the week's edition changes —
and still deliberately does **not** join the `data-write` concurrency group
described below: queueing it behind a slow discovery run would only delay mail,
and the shared publish action's rebase-retry absorbs a collision with a data job.
It has its own `alerts` group so two runs can't overlap.

What it *does* need is ordering against `deploy.yml`: the diff must read the
`workshops.json` that today's rebuild produced, or it compares yesterday's feed
against yesterday's snapshot and reports nothing. `deploy.yml`'s daily cron is
05:17 UTC and the alerts cron is 06:30 UTC — 73 minutes later. **Moving either
cron means moving both.** The offset only orders the schedules, not the runs —
GitHub's cron drifts by hours on a busy day — so the job also compares the
feed's build stamp with the snapshot's and waits up to thirty minutes for a
rebuild before it decides the day was quiet (ALERTS.md, "Daily operation").
Everything else about the job is stateless: it holds no credentials beyond a
bearer token, and all state lives in the Worker's database. See
[ALERTS.md](ALERTS.md).

## Every deadline write is logged

All nine places that write a `submission_deadline` — the three in the weekly
importer, the daily re-check, the daily blank-fill, the daily multi-track sync, the
manual re-sync, and both issue forms (add and edit) — record to that entry's
`deadline_history`. Seven of them call `recordDeadlineObservation()`; the two that
*create* an entry (the importer's new-venue path and the add form) set the first
log entry directly, because the helper seeds from the value being replaced and so
correctly reports "no change" when nothing is being replaced. The log is what powers the "Extended by N days"
note on the board and the history on each workshop page. Two consequences worth
knowing:

- **`recorded` is when *we* observed a value**, never when the organizers changed
  it — we cannot know the latter, and the UI says so explicitly.
- **The hook goes immediately before the write**, so the outgoing value is still
  readable and can be seeded with the date from its own `(as of …)` stamp.

A job that only writes on change (the re-check) therefore logs only real moves; a
no-op re-observation is discarded, so the log doesn't grow on unchanged entries.


## A partial crawl fails loudly

The discovery crawl runs each conference-year separately so one bad cycle — a
throttled conference, a renamed venue — doesn't cost the other seventeen. It used
to do that with `|| true`, which also swallowed real crashes: a missing import
introduced on 2026-08-04 went unnoticed until 08-11, when the run finished **15 of
18** cycles and still reported success. Failures are now collected, warned about
per cycle, retried once, and the job fails at the end only if a cycle failed
*twice* — and always *after* validating and publishing whatever the crawl did
find, so a partial result still ships rather than being thrown away.

The retry is cycle-level, and complements the venue-level one next to it rather
than duplicating it. The unverified list a venue lands on is written at the END of
a cycle, so a cycle that *throws* — usually OpenReview answering 429 to the venue
listing — never appears in it and was never retried. That is what turned
2026-08-23 red for `icra-2026`, which then succeeded immediately on a manual
re-run. The cycle retry runs after the whole crawl and the venue re-check, by
which point the rate budget has recovered.

The class of bug that hid there is also checked directly now:
`scripts/imports_test.mjs` (run in `validate.yml`) fails if a module calls one of
our own exported helpers without importing it. That mistake only throws when the
calling branch runs, which for discovery meant "the first time a workshop's
deadline appears on OpenReview" — rare enough to stay green for a week.


## The data jobs are serialised

Every data workflow that commits to `main` (all but `alerts.yml`, see "The alerts
job is outside the data-write group") shares
`concurrency: { group: data-write, cancel-in-progress: false, queue: max }`, so
they queue rather than overlap. They each check out `main`, compute, commit and
push; if a sibling pushes in between, the push is rejected as a non-fast-forward
and the job fails with its work computed but unpublished — which is exactly what
happened when the re-check and the blank-fill were dispatched together. Queuing
rather than cancelling matters: a cancelled run would silently skip a data write.

A run that waited must also start from what the run ahead of it pushed, so each
job checks out `ref: ${{ github.ref }}`, the branch tip when the job starts.
Without a `ref`, checkout fetches the commit the run was *queued* on. On
2026-08-14 the track sync, queued behind discovery, fetched `11ca701` fourteen
seconds after discovery's `3b4e8b3` had landed on top of it. It computed and
validated the tree from before discovery's push, and only the push-time rebase
put its commit on top. `scripts/docs_sync_test.mjs` requires the `ref` on every
checkout in the group.

`cancel-in-progress: false` alone does not guarantee that. It only protects the
run that is already going. By default GitHub keeps **one** pending run per group,
and when another queues, the pending one is cancelled and replaced. In most groups
that is harmless because the replacement does the same work, but in this one every
run is a different job. On 2026-08-14 a manual discovery run held the group from
06:33 to 07:00 UTC. The daily blank-deadline backfill queued behind it at 06:40,
and when the track sync queued at 06:52 the backfill was cancelled before any job
started. It lost a day and nothing reported it. Three official-list decisions
dispatched at once would have kept only the first and the last, or only the last
if another data job already held the group.

`queue: max` (generally available since May 2026) keeps up to 100 pending runs, in
the order they started waiting. It was confirmed on GitHub's runners before it was
relied on: three back-to-back runs in a probe group all succeeded, one after
another, and none was cancelled. `scripts/docs_sync_test.mjs` fails if any
workflow in the group lacks it, or if any workflow that pushes to `main` has no
concurrency group at all.

The other groups keep the default on purpose. `pages` (deploy.yml) and
`pr-build-<ref>` cancel in progress, so a newer run supersedes the running one
and the waiting one alike. GitHub rejects `queue: max` with that anyway.
`alerts`, `smoke` and `alerts-worker-deploy` don't cancel, and each of their runs
acts on whatever is current, so the run that replaces a waiting one nearly always
covers its work, and no backlog of identical runs builds up. There are two
exceptions, and a later run covers both:

- A manual alerts dispatch is a dry run by default. If it replaces a waiting
  scheduled run, that day's mail goes out with the next scheduled run: a dry run
  advances no snapshot or send-log, and each real run re-diffs from the last
  snapshot.
- A smoke run triggered by a deploy that didn't succeed skips its job. If it
  replaces a waiting check of a good deploy, that deploy goes unchecked until the
  next deploy or the daily run.

Every push is also wrapped in a bounded rebase-retry (3 attempts, fetch and rebase
between, backing off 5s then 10s), because the group can't prevent a move from
outside it — a merge, an admin push, or a re-run. The crons are staggered, but
GitHub starts scheduled runs late (by hours on a busy day), discovery can take ~35
minutes on a slow OpenReview day, and a manual dispatch ignores the schedule
entirely, so the data jobs routinely wait for one another.

The commit-push-dispatch sequence itself is one composite action,
`.github/actions/publish-data`, that every committing workflow calls with its
paths, subject and change log — eight copies of the same shell block used to sit
in eight files. It also carries the `gh workflow run deploy.yml` that follows a
successful push: a push made with `GITHUB_TOKEN` does not trigger `on: push`, so
without it new data would sit on `main` unbuilt until the next daily deploy.

Every job carries a `timeout-minutes` well under GitHub's six-hour default —
150 for discovery, 45 for the other network jobs — so a hung OpenReview socket
cannot hold the `data-write` lock for the rest of the day. The bounds are
generous on purpose: a killed run loses its computed work, which is worse than a
slow one.


## OpenReview's rate limit

Every OpenReview response carries its own limit, and the crawler is expected to
respect it rather than discover it by being refused:

```
ratelimit-policy: 20;w=60        20 requests per 60 seconds
x-ratelimit-remaining: 19
ratelimit-reset: 60
```

`lib/openreview.mjs` is the single gate every OpenReview request passes through.
It reads those headers, spends the advertised budget, and pauses only at the
window boundary — so a healthy crawl runs at full permitted speed and is never
slowed for the sake of caution. `scripts/openreview_rate_test.mjs` pins both
halves: it waits when the budget is gone, and it does **not** wait when there is
room, because a limiter that throttles a healthy connection is its own bug.

**This was learned the hard way, twice.** The first symptom was ECCV's WICV and
around twenty siblings importing as "Deadline unknown" despite having a visible
duedate; the fix then was retries with backoff, which treated the symptom. The
second was 15 throttled venues in one run on 2026-08-18. The cause both times
was the same: one path paced at 350ms and the other not at all, roughly 340
requests a minute against a ceiling of 20. The retries then spent themselves
inside a window that was already exhausted.

It matters beyond discovery. `deadlineFromInvitation` is also called by
`backfill_deadlines.mjs`, `deadline_crosscheck.mjs`, `recheck_imminent.mjs` and
`resync_deadline.mjs`, three of them on daily crons and all sharing one per-IP
budget.

### When a venue still cannot be checked

A failed lookup is **recorded, never treated as absent** — `null` for a deadline
and `[]` for sub-tracks are otherwise indistinguishable from "there is nothing
here", which is precisely how a throttled venue used to be filed as fully
checked. Instead:

1. The venue is appended to `$OPENREVIEW_UNVERIFIED` (a file, because the
   workflow runs each conference-year as its own `node` process — the same
   idiom as `$DEADLINE_CHANGELOG`).
2. The cycle summary says so: `116 venues — … , 2 UNVERIFIED`.
3. After all 18 cycles, discovery re-runs for just the affected
   conference-years, by which point the budget has recovered. Re-running
   discovery *is* the retry because it is idempotent and honours the later-only
   rule and the human-edit freeze — `resync_deadline.mjs` must not be used here,
   as it deliberately bypasses both.
4. Whatever fails twice opens **"Data health: venues not verified"**
   (label `data-health`), edited in place and **closed automatically** once a
   later run verifies everything. It needs no action unless it persists for
   several weeks, which would point at something other than rate limiting.

### An empty answer is not an answer

A failure that raises nothing cannot be recorded, and OpenReview has one:
it answers a group that does not exist with HTTP 200 and an empty list, and on
2026-10-17 it answered *every* request of one deadline-review run that way.
All 24 conference-year listings came back empty, and the job reported all 949
tracked venues as "no longer exists" — a 946-entry "new since the last run"
comment on the review issue, for venues that were all there the next morning.
Nothing was written (the job is read-only), and the body edit itself never
landed: 270K characters is four times what GitHub accepts for an issue body.

So the review now concludes absence only where OpenReview demonstrably
answered (`silentListings()` in `scripts/deadline_crosscheck.mjs`). Every
listing prefix is derived from venues imported *from* that listing, so one
that comes back empty while we track venues under it has not answered — no
organiser deletes a conference-year's workshops at once. Its venues are
"could not be checked", never "gone" and never "publishes no deadline". A
listing that answered but lacks one of our venues still sends that venue to
the single lookup that tells a move from a failure, which is how ML4PS was
caught. When **no** listing answered, the run is blind: it stops after the
listings (24 requests, where the 2026-10-17 run made about 2,500), writes no
report file, and the workflow leaves the issue as it was rather than
rewriting it, or — from an empty body — closing it. The workflow's "new since
the last run" comment, meanwhile, counts only review rows, which are the
checkboxes: a "could not be checked" row describes the run rather than the
data, so a throttled day never pings anyone about entries nothing is wrong
with. `scripts/deadline_crosscheck_test.mjs` runs the whole job against a
stubbed OpenReview for both shapes, and the issue step itself against a mock
client.

## What a new entry inherits automatically

Nothing in this cycle's work needs hand-maintaining per workshop or per
conference:

- **A new conference** in `data/conferences.yml` immediately gets its own
  `/conference/<id>/` page, a link in the homepage hero strip, and a link in the
  footer — all three iterate the conference list, so there is no second place to
  update.
- **A new workshop** gets `deadline_history` from the moment it is created,
  whichever route it arrives by: the importer seeds it for a discovered venue, and
  the add form seeds it for a contributed one (so the board's "Deadline just
  announced" note appears either way). Editing a deadline through the edit form
  logs the move too, so a human change is as traceable as a bot one.
- **A venue its organizers deleted is never imported.** OpenReview has no
  delete for a venue group, so an abandoned one is renamed — "Deleted", in the
  case that taught this — and stays listed under the conference's prefix with a
  date and a location like any other. Discovery skips a group whose whole title
  is such a tombstone (`isTombstonedVenue`). A venue tombstoned *after* it was
  imported keeps its entry and its real name: the title change reaches a person
  through the weekly review report, because a rename alone is not proof enough
  to unpublish a page.
- **A new workshop's topics are judged, not keyword-matched.** Discovery asks
  Jev one yes/no question per topic over the title, acronym and host conference
  (`lib/jev_topics.mjs`) and writes the ones that clear the bar under the same
  auto-suggested note the keyword table left; without a `TYPESAFE_API_KEY` —
  every fork — the keyword table answers instead, exactly as before. Either way
  the note is what freeze-on-touch keys on, so a person's topics are never
  revisited (ARCHITECTURE.md, "Typed judgments from Jev"). When Jev could not
  be asked at all the note says so in a second sentence, and the next weekly
  run that can ask re-judges those entries and takes the sentence off — the
  job heals its own bad Sundays.
- **A two-stage venue** gets `abstract_deadline` filled at import and kept current
  by the daily re-check; the countdown labelling and ordering follow from the field
  with no per-entry configuration.
- **A new edition or a new track** joins its series with nothing to wire up. The
  links between a workshop's tracks and its other years are recomputed from the
  whole corpus on every build (ARCHITECTURE.md, "Related entries"), so next year's
  entry links itself to the previous ones *and* they link back to it — no stored
  relation to go stale, and no hand-editing on either side. Three things can do
  the linking, all derived from what the importer already stores: the same
  website, the same site with names that agree, or the same short name
  registered on OpenReview. A series that moves to a new year-named site, or
  renames itself past recognition while keeping its venue id, still links. A
  series that moves conference and domain at once, or renames its registered
  stem, is what none of those see; the Sunday audit asks Jev about exactly
  those pairs (`series-audit.yml`), and a link it records follows on the next
  build.

- **A venue-prefixed name or acronym is normalised on arrival**, by every route.
  OpenReview venue titles routinely lead with the conference and year ("COLM 2026
  Workshop on Efficient Reasoning"), its `subtitle` field is frequently just the
  venue ("NeurIPS 2025"), and contributors paste the workshop's own CFP heading,
  which has the same shapes. `stripVenueFromName()` and `cleanAcronym()` in
  `lib/workshops.mjs` are applied by `discover_openreview.mjs` *and* by
  `issue_to_yaml.mjs`, so neither the entry nor the slug derived from it carries
  the venue twice. Doing this at entry rather than in CI is deliberate: the slug
  becomes a filename and a public URL, and unlike a name it cannot be corrected
  later without breaking links.
- **Sibling tracks name themselves apart.** Two tracks of one workshop share an
  acronym upstream, which would give them the same page title and merge them into
  one group on `/saved/`. The distinguishing label is derived from the venue id
  (`venueFamily().suffixLabel`), never typed into YAML — see ARCHITECTURE.md,
  "A workshop's one-line identity".
- **A merged-away duplicate stays merged.** When one workshop arrives under two
  OpenReview groups, the surviving entry lists the abandoned id in
  `merged_venue_ids` and discovery skips it. Without that, deleting the duplicate
  file would simply let the next weekly crawl re-create it.

Contributors adding a workshop by hand should leave `deadline_history` out
entirely — `_template.yml` says so, and the automation fills it in.

### Maintainer sweeps (idempotent, run by hand)

Each of these re-applies a rule the importer already enforces on arrival to the
entries that predate it. All are no-ops on a clean tree and safe to re-run; each
takes `--dry-run` (or prints a preview by default) and writes only what changed.

| Script | Re-applies | When to run |
|---|---|---|
| `scripts/strip_venue_names.mjs` (`--write` to apply) | the venue-stripping of `name` | if `acronym_identity_test.mjs` reports a name repeating its own conference-year — and ask first how the entry got past the importer, because that is the actual defect |
| `scripts/normalize_stored_identity.mjs` | the full identity normalisation (`name` + `acronym`) | when `identity_fixed_point_test.mjs` fails; its message names this script |
| `scripts/backfill_websites.mjs` | filling a **blank** `website` from the venue's OpenReview field, through the same reader and `review_ack` guard as import | after the website reader's rules widen (e.g. accepting a scheme-less host), so entries skipped under the old rules are filled |
| `scripts/remove_tombstoned.mjs` (`--write` to apply) | the importer's refusal of a venue its organizers deleted — OpenReview cannot delete a group, so they rename it "Deleted" — by removing an entry stored under such a name, with its paper cache, and only when that cache is empty | if `tombstone_test.mjs` reports one — and ask first how it got past the importer |
| `scripts/retag_topics.mjs` (`--all` for every auto-suggested entry, `--slug <slug>` to name some; `--pending` is the mode `discover.yml` runs itself) | the topic judgment — Jev first, the keyword table when it has no answer — on entries still tagged `other` with the auto-suggested note; with `--all`, on every entry carrying that note, leaving untouched any entry Jev could not be asked about | after broadening the keyword table, or with a `TYPESAFE_API_KEY` set, to give the back catalogue the table could not classify real topics |
| `scripts/digest_fixture.mjs [render.mjs] [name]` | renders one fixed digest through a given `alerts/render.mjs` | to diff an email template change against `main` with the code as the only variable (its header shows the worktree recipe) |

### Flags the workflows do not use

- `scripts/resync_deadline.mjs --slug <slug> [--dry-run] [--force] [--unmark]` — `--force` is required to touch an entry marked `not_running`; `--unmark` clears that marking as part of the re-sync.
- `scripts/discover_openreview.mjs --conf <id> --year <y> [--dry-run]`.
- `scripts/sync_tracks.mjs [--slug <slug>] [--dry-run]` and `scripts/backfill_deadlines.mjs [--dry-run]`, `scripts/recheck_imminent.mjs [--dry-run]`, `scripts/sync_proposal_calls.mjs [--dry-run]`.
- `scripts/fetch_openreview.mjs [--slug <slug> | --recent | --all] [--abstracts]` — the workflow passes `--recent`.
- `scripts/official_list_check.mjs [--conf <id>] [--year <y>] [--slug <slug>] [--report <path>|-]`, plus `--field name|website --adopt|--decline` on one slug, which `official-list-decision.yml` wraps.
- `scripts/alerts_stats.mjs [--days N] [--json]`.
- `scripts/series_audit.mjs --dry-run` — asks and prints what would be recorded and linked, writes nothing (it still spends Jev requests). `--report <path>` and `--decide <slug-a> <slug-b> same|different` are the two the workflow does use.

### The one remaining manual step

Dependabot's monthly PRs (root, `site/`, and the actions) are merged by hand
after CI passes — every one so far has been. Repo Settings → General → *Allow
auto-merge* plus a branch rule requiring `Validate data` and `Build check` would
let a small workflow enable auto-merge on them; until that setting is flipped,
this is the only routine job that waits for a person.

Each group takes **minor and patch** updates only; a major version arrives as
its own PR. A major is the one kind of bump that can need code changes, and in a
catch-all group it fails the build for every bump beside it — MathJax 3 → 4
(which moved the files `site/vendor.mjs` copies) sank the October 2026 site group
that way. MathJax majors are ignored outright until the v4 migration is done as
its own change; the entry in `.github/dependabot.yml` says what that involves.


## Adding a conference

Adding a conference takes ~10 minutes end to end: `skills/add-conference/`
documents the full procedure (feasibility probe → `node scripts/add_conference.mjs`
to wire all touchpoints → import → verify → ship), with a bundled OpenReview
probe script. The same folder zips into a Claude skill for use in fresh sessions.

## Bulk-importing real workshop lists

`scripts/discover_openreview.mjs` enumerates every workshop venue for a conference-year straight from OpenReview and creates an entry per venue — official title, acronym, website, and the **real submission deadline**, taken from the venue's date line or, when that is blank, from the submission invitation's machine-readable `duedate` (expired invitations included; nothing is estimated). Venues with no published deadline anywhere get an in-file comment template, and their pages show a "know the deadline? Help add it" link to the timezone-safe edit form (that in-file template remains as a raw-YAML fallback):

```bash
node scripts/discover_openreview.mjs --conf neurips --year 2026
```

Run it when a conference announces its accepted workshop list (NeurIPS announces ~July, ICLR ~January, ICML ~March). The repo ships with all of 2024-2026 imported (nearly 900 workshop editions across nine conferences in December 2026). To populate accepted-paper caches for them, run `node scripts/fetch_openreview.mjs` (fetches everything missing; the monthly workflow keeps recent years fresh).
