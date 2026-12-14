# Architecture & design notes

Why the site is built the way it is, and the behavior details that matter when
modifying it. For setup, deployment, and contribution, see the
[README](../README.md) and [CONTRIBUTING](../CONTRIBUTING.md); this document is
for people changing how the thing works.

Everything here serves one overriding goal: **keep the moving parts few.** The
hosting is free and the routine data work is unattended because of it; the domain
and the judgement calls are not. Most decisions are downstream of that.

## No backend, no database

The Git repo *is* the database. The site is fully static (Astro), so it hosts
free on GitHub Pages or Cloudflare Pages with nothing to run, patch, or pay for.
Workshop data lives in per-edition YAML files under `data/`; accepted-paper
lists are committed JSON caches under `cache/openreview/`. Builds read these at
build time and never touch a live API or a database.

The core UI is a small, fixed set of pages: a search-first homepage (a large
search box, the counts with a one-line list of the conferences that have open
calls under them, then the deadline board and the
workshop-proposal deadlines; searching swaps the board for faceted results
while the hero stays put), a device-local
**Saved** list, and **About**, plus a static per-conference hub at
`/conference/<id>/` (see *Discoverability* below). Legacy `/archive`,
`/search`, `/contribute`, and `/calendar` URLs redirect into these.

**The open-calls line.** The last line of the hero — after the counts, before
the alerts line — names each conference that has an open
call, as a colour dot, the name and the count, linking to its hub. It uses the
statline's own definition of "open" (`upcomingWithDeadline`), so the two never
disagree; conferences with nothing open are omitted, since the eyebrow above
already names every conference, and that is what keeps it one line (it wraps
only if a season opens more calls than fit). Order is the eyebrow's and the
facet's, pinned by `ui_test.mjs`. Static by design: a scrolling ticker here was
distracting, and before it a grid of cards stood 395px tall and pushed the first
deadline row below the fold on both desktop and phone — on a site whose point is
countdowns.

**Workshop-proposal deadlines** are their own section below the board: one row
per call with the wall-clock date, a countdown while open or a "Closed" pill
after, and a link to the call, newest cycle first; the conference hub links
the same call. Kept current by the daily OpenReview proposal sync.

## Search (Pagefind, static, dual-index)

Search is [Pagefind](https://pagefind.app/): a fully static index built at
deploy time, queried entirely in the browser — no search server. Two indexes
are maintained, one for workshop editions and one for the ~20k accepted-paper
titles, so results can be grouped per workshop with matching papers nested
beneath.

Both indexes are loaded into one Pagefind engine: `pf.init()` for the primary
(workshops) index, then `await pf.mergeIndex(papers)` for the papers index, all
awaited inside a single-flight init promise so no search runs until the dual
index is ready (`ensurePagefind` in index.astro).

The subtle hazard is that Pagefind's `init()` / `mergeIndex()` are **not
idempotent — they append.** A dynamic `import()` of the same engine URL returns
the *same cached module*, backed by the *same Web Worker*, so re-running
init+merge on it loads the papers index a **second** time as duplicate
documents. Locally the duplicates share identical URLs and the per-result URL
de-duplication collapses them, so the counts still look right; on the live CDN
the two loads can resolve paper URLs under slightly different bases, de-dup
fails, and the **same query inflates** — e.g. `llm` climbing from 260 workshops
/ 2325 papers to 513 / 7894, and in the worst case *every* one of the 757
workshops appearing to match (with highlights on unrelated words). It is
intermittent and browser-/edge-dependent, shows up on warm or back/forward-
restored sessions, and the cold first load usually stays correct.

Because the precise live trigger was never reproducible (see the caveat at the
end of this section), this is defended in **layers** rather than trusting any
single guard:

1. **Merge once per worker.** `init()`+`mergeIndex()` run at most once per module
   instance (`pfInited` in `ensurePagefind`); a reused cached module is a no-op,
   so no path stacks a second papers index onto a live worker.
2. **Re-import a merge that looks wrong.** Immediately after merging,
   `mergeLooksClean()` reads `pf.filters().type` — query-independent, exact
   build-time counts — and if the Workshops/Papers totals are grossly off
   (a stacked double reports ~2×; a wipeout reports far too few) it re-imports
   the engine under a cache-busted URL, up to `PF_MERGE_TRIES` times, before any
   query runs.
3. **Every load failure cache-busts.** The failure/heal path always bumps the
   cache-bust so a retry imports a *fresh* URL instead of re-merging onto the
   same half-loaded worker.
4. **The count is immune to duplication regardless.** This is the load-bearing
   layer. `buildState` derives the headline only from distinct
   `/workshop/<slug>/` results: the slug is identical across any duplicate copy
   so duplicates collapse, any merged result whose URL *isn't* a workshop page
   (the artifact form that wouldn't collapse) is dropped from the count, and
   matched papers are de-duped by paper id **and** title. So however the merge
   misbehaves, "N workshops" equals the real distinct workshops and the paper
   count can't be inflated by copies.
5. **Latest-search-wins.** Each search bumps a generation counter (`searchGen`)
   and every `await` re-checks it, so the instant a newer search starts, older
   in-flight searches and their background count-refinements abandon themselves
   and only the most recent one paints. This fixed a bug where typing a keyword
   *without* pressing Enter could show different results than pressing it: each
   keystroke had been starting its own settling loop and they raced.

6. **Big result sets render the first page fast, and a stalled fetch can't hang
   the search.** `buildState` pulls every matched result's data fragment to group
   them by workshop and compute the exact "N workshops · M papers" headline.
   For a large result set that whole fetch+group pass is what the user waits on
   (it can be 5-18s of "Loading N…" over a slow CDN). So when a result set is big
   (more than `PAGE_SIZE * 2`), `runSearch` runs `buildState` **twice**: first
   over a capped slice — enough to fill page one, which is the same top workshops
   either way since results are score-sorted and each workshop's papers ride in
   its own result — and renders immediately (the count line reads "Counting…" and
   the pager is held back); then again over the whole set to finalize the exact
   count and pager. The second pass is resilient: if it stalls or fails, the
   already-shown first page stays. Restoring a deep-linked page (`pendingPage`)
   skips the two-phase split so it lands on the exact page at once. Separately,
   `fetchAllData` wraps the fetch in a 45s timeout — pure insurance against a
   request that truly never returns (a real search can legitimately take well
   over ten seconds, so the bar is high), throwing into the existing failure path
   (fresh engine import + one retry, then reload-the-page) only for the
   first-paint pass. Typing is also debounced — the `input` listener calls
   `runSearch()` (the 220ms `debouncedSearch`) rather than firing an immediate,
   uncoalesced `pf.search` per keystroke — so a multi-letter keyword no longer
   launches several heavy searches at once.
7. **One refused fragment does not empty a search.** `fetchAllData` settles
   every fragment fetch on its own (`Promise.allSettled`), keeps the ones that
   loaded, drops the rest, and throws into the failure path only when nothing
   loaded at all, which is the shape of a deploy having replaced every file.
   It was `Promise.all`: a keyword search pulls one fragment per matched
   result, five hundred at once for a common word, and the live smoke test
   caught the host answering exactly one of 527 with a 503, a different
   fragment on each attempt (issue #67). That one refusal rejected the whole
   search, sent it through the heal (a fresh engine and every fragment again)
   and, when a second refusal landed anywhere in that burst, left the reader
   with "Reload the page" for a search that was 99.8% loaded. Pagefind caches
   the rejected promise per fragment, so a retry of `data()` rethrows;
   dropping is the only recovery short of a fresh engine. The count is short
   by the dropped results and `fragmentsFailed` in the diagnostic below says
   by how many. `ui_test.mjs` refuses one fragment and expects the rest to
   render without a re-import.

For field diagnosis, `buildState` writes `window.__aiwtSearchDiag`
(`{query, rawResults, fragmentsFailed, droppedNonWorkshop, distinctWorkshops, ts}`) on every
search and logs a `[aiwt-search] merge anomaly` console warning whenever it has
to drop artifacts or the workshop count looks impossibly high. A ui_test also
probes the worker directly (total paper documents vs distinct paper pages, plus
an engine-level check that a second merge stacks while the guard keeps it
single), so a regression is caught even though the slug/URL de-dup would
otherwise mask it.

> **Caveat — not provably fixed at the root.** The underlying behavior — *why*
> the live CDN sometimes resolves the two indexes so a query over-matches — was
> never reproduced in testing (local or live, cold/warm/back-forward all
> returned correct counts; only real users on certain edges hit it). The layers
> above make the **displayed** counts immune to it and make every search path
> agree, and as of this writing the inflation no longer reproduces in the field.
> But that is a defense against the *symptom*, not proof the merge itself is
> clean. **If inflated counts or an Enter-vs-no-Enter discrepancy reappear, this
> is the place to revisit.** The missing diagnostic is the engine state at the
> moment it happens: capture `window.__aiwtSearchDiag` and the `[aiwt-search]`
> console warning from the affected browser — they show whether the raw merge
> over-matched (and by how much) beneath the now-corrected count.

Behavior worth knowing before you touch the search code:

- **Faceting is exact and mutually consistent.** Conference / status / year /
  topic counts are computed client-side from build-time data, so selecting a
  value in one facet instantly re-counts the others. The filter bar works with
  no keyword typed at all (pure browse mode).
- **Multiple keywords are AND at both levels.** A workshop must contain all
  keywords, and a *listed* paper must individually match all of them. Workshops
  where the keywords only co-occur across different papers get a quiet link
  rather than a nested list.
- **Two default orders, and a sort picker.** Filter-only browsing lists open
  calls first (soonest deadline on top, then upcoming-TBA, then everything
  else most recently closed first; an edition that never published a deadline
  takes its place by the date it was held). That is the build-time `order`
  key in `workshop/[slug].astro`, which the engine sorts on. Typing keywords
  switches to relevance ranking. A "Sort" picker in the filter bar, shown only
  while a search or filter is active, offers Best match, Newest first,
  Paper first (most matching papers) and Name A–Z; the rules live in
  `site/src/scripts/result-sort.js`, pinned by `scripts/result_sort_test.mjs`.
  Sorting is a re-order of the grouped results in the browser, never a new
  search: everything the comparators need travels in each result's metadata
  (the `order` key is published there for exactly this). The engine's own
  `sort` option was not used because it replaces relevance outright and the
  papers index carries no sort key, so a workshop matched only through its
  papers could not be placed. The choice travels as `?sort=` and persists
  until another order is picked or "Clear all"; the two keyword-only orders
  (Best match, Paper first) are greyed in a filter-only browse and
  the browse order applies instead, while a mode-independent choice such as
  Name A–Z carries across. The two-phase fast first page (item 6 above)
  is taken only under the engine's own order; any other sort groups the whole
  set first, since a slice's first page could come from anywhere in it. The
  result-count line always states which ordering is active.
- **A result row is the board's row.** Badge, name, star, topic chips,
  location, the deadline with local time and a live countdown, rendered from
  the document's metadata by the same client renderer the saved list uses (see
  *One client renderer for three surfaces* below). Browsing by facet is
  therefore the board, filtered; with keywords, the excerpt and the matching
  papers follow beneath the row. Each matching paper is a title line and an
  authors line, both cut from Pagefind's excerpt for that paper: the excerpt
  is the only copy of the title that carries the engine's `<mark>` highlights
  (the sub-result's `title` field is plain text), so the title line is its
  leading portion with the marks kept, and the authors line is what follows
  (`splitLeadingTitle` in index.astro). Concluded rows are not dimmed here as
  they are on the saved list: past editions are most of what a search returns,
  and greying them made the content people searched for harder to read.
- **The headline counts what is actually listed.** With keywords: "N workshops ·
  M matching papers · by relevance · page x/y", where N is distinct workshops
  shown and M is individual matching papers inside them. Browsing: "N workshops ·
  newest first". The phrase after the counts names the active sort (`says`
  in `result-sort.js`: by relevance, newest first, most paper
  matches first, by name). Results paginate 50 per page; the board
  paginates 25, both with the same numbered pager.
- **Statuses are inferred, not just from dates.** Accepted papers in the cache
  prove a call closed, so status resolves to "Open call", "Deadline unknown"
  (venue never published one), or "Past" from dates *and* paper caches together.

### What is indexed

Everything inside `[data-pf-ws]` on a workshop page is the workshop document;
everything inside `[data-pf-papers]` is its papers document. Three things about
that markup are easy to break without noticing, so the built fragments are
checked corpus-wide by `scripts/pagefind_index_test.mjs` (in
`pr-build-check.yml`, right after the build, since it needs `site/dist`):

- **Inline siblings are separated by an explicit `{' '}`.** Astro drops
  whitespace-only text between elements and Pagefind adds a word boundary only
  at block elements, so the badge, status pill and topic chips ran together in
  the indexed text (`CVPR 2025PastAI for scienceMultimodal`) and every `<dt>`
  onto its `<dd>` (`LocationVienna, AustriaSubmission portalOpenReviewNotes`) —
  on all 938 pages. Pagefind's segmenter still split those runs at case and
  digit boundaries, so whole-word searches mostly worked; what readers saw was
  the **excerpt** under every result, which is cut from that text, and nonsense
  prefixes such as `2026past` matched hundreds of pages.
  `compressHTML: false` was rejected: it does nothing for `.map()`-generated
  siblings, inflates every page, and turns inter-element whitespace into visible
  gaps outside flex/grid containers.
- **Chrome and machine-written text are `data-pagefind-ignore`d.** The link row
  ("Official website ↗ … ✎ Edit this entry 📋 Copy as Markdown") sat in every
  ~60-word document, so `markdown` matched all 938 workshops and most excerpts
  were chrome; the importer's "topics were auto-suggested … imprecise" note
  matched 927 and its `OpenReview-synced …` deadline stamp about 500 (as did
  "verify", "extensions" and "automatically" through it). A note a person wrote stays
  indexed — `isAutoTopicsNote` / `isBotDeadlineNote` in `site/src/lib/markdown.ts`
  decide which is which, and the test checks both directions. On the papers
  document the heading, the provenance line and the per-paper "· PDF" are
  ignored for the same reason.
- **The papers document carries the workshop's topic filter values**, as
  attribute-sourced filters on empty elements. Without them the Topic facet
  matched only workshop documents, so a topic plus a keyword returned zero
  papers with no indication (`llm`: 254 papers documents; with the
  "Large language models" topic: 0). Attribute-sourced rather than chip text
  because indexed labels would make the keyword "robotics" match every papers
  document of a Robotics-tagged workshop, each rendering a spurious "Matching
  papers →" link with no matching paper behind it.

### Surviving deploys

Pagefind loads its hashed index/filter data files lazily on first search, and
every deploy replaces them (and the site redeploys often: daily rebuild plus
content pushes). A tab opened before a deploy would otherwise get zero results
for every filter. The client guards against this: in browse mode it knows the
exact expected count from build-time data, so zero results where >0 are expected
(or any thrown engine error) is treated as a stale index. It then re-imports the
engine in place (cache-busted) and reruns the search — no page reload — and only
if that also fails does it show an honest message with a reload button.

## Statuses are derived, never stored

`upcoming` / `deadline_passed` / `past` are computed from dates at build time. A
daily scheduled rebuild keeps them current with zero commits, so an "Open call"
becomes "Past" on its own (within a day) without anyone editing data.

There is a fourth value, `not_running`, and it is the one exception worth
understanding. It is still *derived* — `computeStatus` returns it — but from a
stored **observation** (`not_running` in the YAML) rather than from a date,
because no date implies it: a rejected workshop proposal keeps a live OpenReview
group whose deadline ticks down exactly like an accepted one's. It is checked
**first**, before the open-deadline rule below, precisely because that rule is
what it has to beat. Making it a status rather than a parallel flag is what keeps
every surface honest: `site/src/lib/data.ts` partitions on the three date-derived
values, so a marked entry drops out of the board, the TBA list and the archive at
once, while `[slug].astro` still builds its page — it iterates `workshops`, not a
bucket — so anyone who starred it lands on a page with a notice instead of a 404.
See *An OpenReview venue is not proof a workshop was accepted* in
[AUTOMATION.md](AUTOMATION.md) for why the field exists and who sets it.

**Where to submit.** `openreview_venue_id` produces its own submission link, and
until three NeurIPS 2026 workshops were added by hand every single entry in the
corpus submitted through OpenReview, so that was the only case there was. A
workshop that submits through CMT, a Google Form or EasyChair needs
`submission_url`, without
which `submission_portal: cmt` renders as the bare word "CMT" with nothing to
click. It is shown as a linked portal row plus a "Submit ↗" action, and that
action is suppressed in two situations that both matter: once the call has closed
(a live Submit link on a passed deadline is worse than none), and whenever an
OpenReview venue is present (which already carries the link, so showing both would
offer two answers to one question).

When a workshop has no explicit `workshop_date`, its event date is **inferred** —
from its conference edition's end date (`data/editions.yml`), or, failing that,
the conference's typical month. That inference must never override a real
deadline: an **open (future) submission deadline always means "Open call", even
past the inferred event date** (`computeStatus` checks the deadline first). Without
this, a challenge/competition whose deadline runs past the main conference — e.g.
a CVPR Codabench competition due after the conference ends — would flip to "Past"
the moment the conference ended, despite still accepting submissions. Once the
deadline itself passes, the inferred date takes over and it becomes "Past" as
expected. Covered by `scripts/status_test.mjs`.

Deadlines are stored in **UTC**. The importer converts any timezone OpenReview
reports — including AoE (UTC−12) — to the equivalent UTC instant before writing
(`parseGroupDeadline`/`msToDeadline` in `scripts/discover_openreview.mjs`), and
the issue-to-PR and edit-to-PR bots do the same for contributor submissions
(AoE or any civil timezone → UTC, DST-aware, original kept in `deadline_notes`), so every deadline
that reaches the dataset through either automated path is UTC; the data was also
migrated off a former UTC/AoE mix in one pass. AoE is still an *accepted* value
in the schema, so a hand-written YAML edit may use it (it's the ML convention for
date-only CFPs), and `validate.mjs` requires every deadline — top-level or
per-track — to carry an explicit `timezone`. Whatever the stored zone, the board
and workshop pages convert to the **viewer's local time** at display, so the
label is only reference.

**Deadline sync (extensions).** A deadline the discovery bot imported is kept in
step with OpenReview on later weekly runs, so an organizer's extension flows in
without a hand edit. The mechanism is provenance-by-stamp: when the bot writes a
deadline it records the exact value in `deadline_notes` (`OpenReview-synced
<value> UTC …`), and a later run re-syncs **only** when the stored value still
equals that stamp. The moment a human edits the deadline — or the note — the
stamp no longer matches and the entry is **frozen**: the bot never touches it
again (this is how human curation always wins over the bot, by design). Re-syncs
are **later-only** by default (extensions; never earlier or to null — a
transient/garbled OpenReview read is the dangerous failure mode), require a
plausible parse (within ±2 years, year within 1 of the edition), and compare UTC
instants rather than raw strings. Pre-sync entries (the legacy `imported from
OpenReview …` marker, ≈700 of them, mostly past years that are never re-scanned)
are **adopted** non-destructively on first encounter — stamped once with their
current value, deadline untouched — and become eligible the next run. The toggle
`ALLOW_EARLIER` in `discover_openreview.mjs` opts into following earlier
corrections too. Every value change is appended to `$DEADLINE_CHANGELOG` and the
weekly workflow folds it into the commit message, so each automated edit is
recorded in history (`git log`) rather than applied silently. Two jobs sync
deadlines — the weekly discovery and the daily imminent re-check (next
paragraph); the monthly `openreview-refresh` still touches only the paper cache.

**Daily imminent re-check (fast extensions).** Extensions are time-sensitive —
they're announced right around the original date — so a separate daily job
(`scripts/recheck_imminent.mjs`, the `recheck-imminent` workflow) catches them
within ~24h instead of up to a week. It re-checks only the bot-managed deadlines
sitting in a band *around* today — `[now − 7 days, now + 14 days]` — computed
fresh each run from the data (there is no list to maintain; entries enter and
leave the window on their own). The forward half catches imminent deadlines; the
look-back half is the point — a workshop whose deadline passed a day or two ago
is still in the band, so a *post-deadline* extension (common) is picked up rather
than missed until the next weekly run. Each in-band entry is re-checked with one
direct OpenReview lookup by its stored `openreview_venue_id` — no enumeration —
and the **same gates apply**: later-only, plausibility, and freeze-on-touch via
the value stamp, so a hand-edited deadline is skipped (left for the cross-check)
and never overwritten. It only re-syncs entries that already carry a stamp;
**legacy adoption, multi-track descent, and discovery of new venues stay weekly**
(`discover_openreview.mjs`), which remains the backstop for anything outside the
band (e.g. an extension announced more than a week late). Cost is a handful of
lookups on a busy day, often zero off-season; changes are appended to
`$DEADLINE_CHANGELOG` and committed exactly like the weekly run. The band +
freeze selection is covered by `scripts/recheck_imminent_test.mjs`.

The `OpenReview-synced …` stamp lives in `deadline_notes` and is shown on a
workshop's **detail page** (with a "verify on the website" caveat), but **not on
the deadline board**: once the backlog was adopted nearly every entry carried
one, which crowded the list, so the board shows only the deadline and countdown
and the full note stays one click away.

Because a human edit freezes auto-sync, two tools cover the manual case. A
daily **cross-check** (`scripts/deadline_crosscheck.mjs`, the `deadline-review`
workflow) compares upcoming and recently-passed deadlines against OpenReview using
the *same value precedence as every write path* — the venue group's free `date`
line first, the submission invitation's `duedate` only as a fallback — and keeps
ONE self-maintaining issue ("Data health:
deadlines to review", `data-health` label) listing only the cases the auto-sync
will *not* fix on its own: (1) **human-edited** deadlines that now disagree with
OpenReview (frozen, so the maintainer decides which to trust), and (2)
**bot-managed deadlines OpenReview moved earlier** (declined by the later-only
rule, so the maintainer confirms whether it's a real correction), and (3)
**bot-managed deadlines OpenReview moved later onto a deadline that had already
closed** for more than `DEADLINE_LOOKBACK_MS` — declined by both syncs, because
that is usually a reused `Submission` invitation rather than an extension, but
listed while OpenReview's date is still in the future, since if it *is* real the
site is showing a workshop as shut when people could still submit. Bot-managed
later moves onto a live deadline aren't listed — they auto-sync — and legacy
entries are skipped (they adopt then sync), which also keeps the check from
fetching their duedates. Case (3) reaches further back than the others: the
review window is 14 days past, but the fetch window is 90, because a reused
invitation surfaces long after an entry stops being an ordinary review item.
Widening the shared window instead would refill the issue with the months-old
conflicts it was narrowed to exclude.
The issue updates in place and closes itself when nothing's outstanding; each
item links the re-sync command to accept OpenReview's value. The classifier also
labels a divergence as a likely *timezone slip* (a near whole/half/quarter-hour
offset, ≤14h, not ~a day) vs. a real change, as a hint. The same pass also reports **website drift**: the importer only ever fills a
*blank* `website` and never revisits it, which protects a hand-picked URL but
means one that goes stale stays stale — IROS BEMHAT's stored site had been
unpublished and redirected to a Google sign-in page while OpenReview listed a
working one. Differences in scheme, a leading `www.`, a trailing slash or case are
ignored so the report stays quiet, and so are Google Sites' several spellings of
one page (`/corp/view/…`, `/a/<domain>/…`, a trailing `/home`) — through the same
`foldGoogleSites()` that `websiteKey()` applies for related entries and the
official-list check. The review once had a narrower rule of its own and reported
two workshops' sites as moved when OpenReview merely spelled them with `/home`
(a spelling that, for both, no longer resolved). Like an earlier deadline move, it is reported
and never applied: ours is sometimes the better link. It costs no extra requests,
since the venue group is already in hand from the batched listing.

It also reports a **rename**: the importer records `name` and `acronym` once and
never revisits them, so a workshop that renames itself keeps the old label
indefinitely — MPLR-FM became "Privacy in the Era of Large Opaque Models"
(PriLOM) and only came to light because its website moved at the same time.
Comparison strips what differs by convention (case, punctuation, the conference
token, year fragments and connectives), which across the whole dataset leaves
0.3% of titles flagged. Acronyms are only compared when OpenReview's `subtitle` is
acronym-shaped, because it is often a descriptive phrase and comparing against
those produced a 4.9% false-positive rate. Identity checks run over EVERY
OpenReview-linked entry, not just the deadline-review window, since a rename
matters whenever it happens; the listings are per conference-year, so that costs
~24 requests rather than one per entry.

Deciding **against** OpenReview needs somewhere to live, or the same difference is
reported every week forever. `review_ack` records the OpenReview *value* that was
reviewed and declined — for a `name`, `acronym`, `website` or `submission_deadline`
— and the check stays quiet only while OpenReview still says that. A later,
different change is reported again, so this is an acknowledgement of one decision
rather than a mute on the entry. Cosmetic churn in the declined value doesn't
un-suppress it, since each check reuses its own normaliser (deadlines compare as
instants). `notes` is free text nothing reads, so a decision written only there
changes nothing — the pairing is deliberate: `notes` explains the call to a human,
`review_ack` silences the report.

Matching that precedence matters: on a two-stage venue the
invitation's `duedate` is the *abstract* date while the stored headline is the
paper deadline, so reading the invitation alone reported a phantom "moved earlier"
for every such workshop — noise that was also dangerous, since accepting it would
have replaced a paper deadline with an abstract-registration date. Lookups are
**batched**: one `/groups?prefix=<conf>/<year>/Workshop/` listing per
conference-year (each venue comes back with its content), then the venues whose
date line carries no deadline are fetched 40 invitation ids at a time. That took a
~190-request run down to ~9 and ended the rate-limit skips that were silently
dropping ~5% of entries per run — a skipped entry is simply not reviewed that
week, which is how a real change once went unreported. Batching also means
an empty listing would speak for a whole conference-year, and OpenReview
answers a group that does not exist with HTTP 200 and an empty list — the same
answer it gave every request of the 2026-10-17 run, which then reported all 949
venues deleted. So absence is concluded only where OpenReview demonstrably
answered: a listing that comes back empty while we track venues under it has
not answered, its venues are "could not be checked", and a run in which no
listing answered writes no report and leaves the issue as it was
(`silentListings()`; AUTOMATION.md, *An empty answer is not an answer*). And an **on-demand
re-sync** (`scripts/resync_deadline.mjs --slug <slug>`, also a
`workflow_dispatch`) lets a maintainer re-pull one workshop's deadline from
OpenReview in either direction, re-stamping it for future auto-sync — so fixing a
stale or mistyped deadline never requires hand-typing a UTC time. It uses the same
value precedence as everything else (group `date` line first, invitation as
fallback) and syncs `abstract_deadline` alongside. Reading the invitation alone
used to make it *fail* on venues that publish only on the date line — the very
command the review issue prints — and to leave a two-stage venue advertising an
abstract gate dated after its own paper deadline.

OpenReview rate-limits bulk callers (HTTP 429), so the weekly run is tuned to
stay under the limit: the submission-invitation duedate (a network call) is
fetched only when a venue actually needs it — never for the common adopt/frozen
paths — both the group and invitation lookups retry 429/5xx with escalating
backoff, and the workflow spaces conferences apart so each starts with a
recovered budget. Without this the burst from the first conference throttles the
rest, and only it gets processed.

## Multi-track workshops (per-track deadlines)

Some workshops split submissions into tracks with different deadlines (e.g. ECCV
MARINE: Full + Short). The importer detects this via `subTrackInfo()` (sub-track
child groups on OpenReview) and stores a `tracks: [{name, submission_deadline?,
timezone?}]` field; identical-deadline or single tracks collapse to a plain
`submission_deadline` instead. `resolveWorkshop` (lib/workshops.mjs) then derives,
at build time:

- **a rolling headline deadline** — the soonest track still in the future, so when
  an earlier track closes the next one becomes the headline on the next build;
- **status by actionability** — any future track → Open call; else any still-
  unannounced (TBA) track → Deadline unknown (deliberately *not* Past, since a
  track may still open, and the paper-count "call closed" heuristic is suppressed
  while a track is pending); else all announced-and-passed → Past.

The board, search, countdowns, and JSON API consume only the single derived
deadline/status, so they're unchanged; the workshop page additionally renders the
per-track breakdown. The rules are pinned by `scripts/tracks_test.mjs` (run in the
validate CI workflow).

## Related entries (sibling tracks and other editions)

The in-entry `tracks` field above covers tracks that live as child groups under
one OpenReview venue. Some workshops instead publish each track as its own
*top-level* venue (NeurIPS 2026 NeurReps is three: `NeurReps_Extended_Abstracts`
/ `_Findings` / `_Proceedings`), and every workshop series returns each year as
a fresh venue — so related entries end up as independent YAML files with nothing
linking them. `computeRelations()` (lib/workshops.mjs) derives the links at
build time from the whole corpus — nothing is hand-maintained, so a new crawl
needs no human to wire anything up (signal 5 reads a file, but one the weekly
audit writes). Five signals, in decreasing strength:

1. **Same website** (after folding scheme/`www.`/fragment/query/trailing-slash
   variants, plus Google Sites' `/corp/` and `/home` spellings) — the same site
   is the same workshop.
2. **Same venue-id stem within one conference-year** — a corpus-validated
   suffix vocabulary (`_Findings`, `_Track_1`, `_Non-Proceedings_Track`, …) is
   stripped from the venue id's last segment. Needed because siblings don't
   always share a website (ATTRIB_Late has none; IAB's competition track has
   its own).
3. **Same site, different paths** (series with per-edition URLs, e.g.
   `latinxinai.org/icml-2024`) — but never on the address alone, because real
   labs host *unrelated* workshops on one domain (dynsyslab.org, vap.aau.dk).
   A shared site is the *gate*; identity still has to be confirmed, by either of
   two things.

   **Confirmed by names.** The names must share identifying words — two shared
   tokens, or Jaccard ≥ 0.5 over `nameTokens()`. Two details earn their keep:

   - Names compare **pairwise**, entry against entry, never group-union against
     group-union. A same-website group holds a workshop *and its tracks*, and a
     track is often named for itself: unioning let "MetaFood Non-Proceedings
     Track" drag its group to `{metafood, non, proceedings}`, which against
     `{metafood}` shares one token and scores 0.33 — a sibling that identifies
     nothing vetoing a correct match. Pairwise is also the honest reading of the
     guard, which asks whether two *names* agree, and a name is what one entry
     is called.
   - Track vocabulary is in `NAME_STOPWORDS` (`proceedings`, `archival`,
     `findings`, `shared`, `task`, …) beside the `track`/`tracks` already there.
     It names a track, never which workshop the track belongs to, so without it
     two unrelated workshops each publishing a "Non-Proceedings Track" agree on
     `{non, proceedings}` alone and merge. Same vocabulary `TRACK_SUFFIX` reads
     out of venue ids, for the same reason.

   **Confirmed by the registered short name.** Some series no amount of token
   matching can see: "Representational Alignment" and "Re-Align" share *zero*
   tokens; "NewInML" against "New In Machine Learning (NewInML) Workshop"
   scores 0.25. Both register the same short name on OpenReview every year, so
   a shared `venueStem()` confirms identity too.

   Note how this differs from signal 2, because the difference is the whole
   point. Signal 2 compares `venueFamily()`'s **full key**, which embeds the
   conference and the year — that is what scopes it to a single conference-year.
   This compares only the key's **trailing segment**, the short name itself, so
   it crosses editions. Written as key equality it would compile, review fine,
   and link nothing; `venueStem()` exists so that is hard to get wrong.

   Neither confirmation is safe alone: a short name is short and recurs across
   unrelated venues (`opt`, `gram`), and a site root alone links nothing. The
   pair means the same organisers registered the same short name — identity, not
   coincidence. That is why this lives inside the site bucket rather than being
   a tier of its own — and why signal 4, which *does* key on the short name
   alone, has to put something else in the site root's place.

   The unit is `siteRoot()`, not the bare hostname. A generic host
   (github.com, codabench.org, …) belongs to nobody and has no site root, so it
   is skipped — *unless* the host hands each publisher a path namespace, which
   then plays the part the hostname plays elsewhere:
   `sites.google.com/view/social-sims-with-llms` is one organiser's site as
   surely as `latinxinai.org` is. Skipping the whole host was costing real
   links: 175 entries live on Google Sites, and eleven genuine series sat
   unlinked because of it.

   Depth two, and the number is measured rather than assumed. Depth one makes
   `sites.google.com/berkeley.edu` a publisher, and two unrelated Berkeley
   workshops share the words "foundation" and "models" readily enough to satisfy
   the name guard — a university is not a publisher. Dropping the host from
   `GENERIC_HOSTS` outright adds **3821** links as the union cascades across the
   host, which is the quantitative case for narrowing the *unit* rather than
   loosening the *guard*.

   `siteRoot()` also folds the year and conference out of the site name, because
   editions usually get one site each and name it for the edition:
   `hcvworkshop2024` and `hcvworkshop2026` are one series, as are `mhf-icml2024`
   and `mhf-icml2025`. Same reasoning as `stripVenueFromName()`, applied to a URL
   segment instead of a title — and the same reason it is derived rather than
   configured: next year's site links itself with nothing to update.

   `websiteKey()` is deliberately left exact, so Tier 1 keeps meaning "the same
   page". Collapsing sub-pages there would union two workshops sharing one
   Google Site with no name guard at all, since Tier 1 is the one tier without
   one.

4. **Same registered short name within one conference, across years** — the
   `(conference, venueStem())` pair, unguarded.

   Signals 1-3 all identify a series by its *address*, which is the one thing a
   series does not keep. Organisers register a fresh site per edition, and the
   edition marker frequently lives in the **hostname** rather than in a path:
   `mathai2024.github.io`, `mathai2025.github.io`, `mathai-2026.github.io`.
   `siteRoot()` returns a non-generic hostname verbatim, and the year-folding in
   `seriesSegment()` is reachable only for a tenant *path* segment — so those
   three landed in three buckets of one and signal 3 short-circuited before
   comparing anything. Measured before the fix: **74 entries carried a year in
   the hostname, and all 74 had no edition link at all**. The shared acronym did
   not help, because no signal has ever read `acronym`.

   Folding the year out of the hostname instead is the obvious repair and is the
   worse one. It manufactures generic bucket names — `neurips-workshop2026`
   becomes `workshop`, `neurips2024edu` becomes `edu` — turning 110 addresses
   into shared vocabulary policed only by the name guard, which passes on ~3.5%
   of unrelated pairs. It also has a trap: `seriesSegment()`'s trim is anchored
   to the ends of the string, so folding the *whole host* yields `mathai-` for
   the hyphenated 2026 edition and silently leaves out the very entry that
   motivated the change. Only the first-*label* form works, and it still misses
   two-digit years (`cvpr25-edge` / `cvpr26-edge`).

   The stem is the better key because it is the most **stable** field in the
   repo: across the history of `data/workshops`, `openreview_venue_id` has been
   deleted 7 times against `acronym`'s 377 and `name`'s 611. A key that churns
   silently rewrites group membership on every ingest.

   Scoped to one conference, because globally a bare stem is not identity —
   `aiw`, `h2r`, `lit` and `fast` each name genuinely different workshops at
   different venues. One conference is what stands in for signal 3's shared site
   root. Unguarded by names, because here the name is the *weaker* signal: every
   conference-scoped name disagreement is a correct link, the clearest being
   "1st Workshop on VLM4RWD" against its spelled-out 2026 title, which shares no
   token and is plainly the same series.

   **The cost, which is a real regression in one direction.** Conference scoping
   cuts a series that moved conference onto a new domain, so FM4LS links its
   ICML 1st and 3rd while the
   NeurIPS 2nd sits alone; SPIGM and AI4VA do the same. Those pages now show a
   real but *incomplete* edition list where they previously showed none. Judged
   the better failure — "Other editions" claims relevance, not completeness — but
   it is the one place the precision-over-recall rule below does not simply hold,
   and it is why widening the key across conferences needs its own design rather
   than a one-line change. Counting buckets that hold a name-disagreeing pair,
   widening it naively goes from 5 of 95 conference-scoped to 10 of 124 global.

5. **A pair the weekly audit judged the same series, or a person recorded as
   such** — `data/series_links.yml`, applied through `linkedPairs()`.

   Signals 1–4 all key on an address a series keeps, and the two shapes they
   cannot reach are measured under "What the address signals do not link"
   below. Both are visible only to a reader of the names, so a reader is what
   this signal is: `scripts/series_audit.mjs` generates candidate pairs in
   code — a shared stem across conferences, or agreeing names across years
   within one conference, minus anything already linked — and asks Jev one
   Score question per pair, whose three levels are the three things one can do
   with a pair: different, unclear, same series (`lib/series_links.mjs`; "Typed
   judgments from Jev" has the rules the model runs under). Code applies the
   policy: at or above `LINK_MIN` (0.9) the pair links; from `REVIEW_MIN` (0.4)
   up to it, it is listed in the "workshop series to confirm" issue for a
   person; below, nothing. A record applies only while both entries still hash
   as they did when judged (name, acronym, website, stem, conference, year), so
   a renamed entry is re-asked rather than trusted, and a recorded decision
   outranks any probability in either direction. The build asks nothing — it
   reads the file — and with no file the signal is a no-op, which is what every
   fork gets.

   Measured on the backfill (2026-09-18, jev-1.13.0, 1,818 candidate pairs for
   $0.06): 1,755 pairs under 0.1; 12 at or above 0.9, every one a real series
   on reading (SoLaR, NFBCC, LoViF, R2-FM, TS4H, FM-Wild, SPIGM, FM4LS, and
   DPFM's three editions); 17 in the review band; and the two named collisions
   at 0.00 (AIMS) and 0.13 (H2R). The 0.8–0.9 band was all true series as well,
   so the bar could come down once a few weeks of decisions agree with the
   model; it starts at 0.9 because an unlinked series is the safe failure, as
   everywhere in this section. Fixtures: the Tier 5 block of
   `scripts/relations_test.mjs` (real records, checked to fail without the
   tier) and `scripts/series_audit_test.mjs` (the audit itself, replaying the
   model's recorded answers).

Each entry gets `relatedTracks` (same conference-year siblings, labeled by
their venue-id suffix, shown with their own deadlines) and `relatedEditions`
(the rest of the series, newest first). Only the workshop page renders them;
an automatic edition link supersedes a hand-written `previous_editions` row
for the same year, while untracked years keep their external links. Precision
is deliberately favored over recall — an unlinked sibling is the safe failure.
Pinned by `scripts/relations_test.mjs` (fixtures are real corpus records,
including the must-NOT-link domain collisions). Each fixture is checked to FAIL
without the rule it pins — one that passes either way pins nothing, and this
suite has caught exactly that three times. The third is worth naming, because
"the suite is green" was false comfort for months: every fixture put the year in
a *path*, so nothing exercised a year in a hostname, and the suite passed
identically for the broken code and for both candidate repairs. Signal 4's
fixtures were therefore checked by mutation — dropping the conference from the
key, adding a name guard, restricting to adjacent years, and keying on the raw
last path segment must each turn the suite red, and the last three did not until
the fixtures were rewritten.

### What the address signals do not link — and what signal 5 does about it

Both shapes below were measured and left unlinked for a long time, recorded
here so nobody rediscovers them as bugs. They are now the candidate set signal
5 judges; what signals 1–4 still cannot reach on their own:

- **A series that changes conference _and_ address.** Changing conference alone
  is fine — MusIML runs across ICML and NeurIPS and links, because every edition
  lives on `musiml.org` and signals 1 and 3 see it; 75 cross-conference pairs
  link that way. The gap is a series that moves conference *and* registers a
  new domain, so no address signal can see it and signal 4's conference scoping
  declines it. 21 stems / 49 entries shared a stem and some name tokens across
  venues and stayed unlinked — SPIGM, FM4LS, AI4VA and SoLaR are genuine series
  among them, and three of those were *worse* than unlinked, showing the partial
  list described under signal 4. The candidate set was never a work list:
  `aims` pairs COLM's "AI Measurement Science" with ICLR's "AI for Mechanism
  Design", and `h2r` is one of the four stems that name different workshops
  outright. That is the shared-stem rule of the audit, and it is exactly why
  the audit asks rather than links: SPIGM, FM4LS and SoLaR link at 0.96–0.99,
  AIMS came back 0.00 and H2R 0.13, and AI4VA sits in the review band at 0.86.
- **A series that renames its venue stem.** ICLR's `DPFM` / `Data_Problems` /
  `DATA-FM` are three character-identical names on three different websites, and
  ICML has `MI` / `Mech_Interp` and `TAIG` / `TAIGR`. No address- or stem-based
  rule reaches these; only the name does, and no signal compares names across
  years unless the site root already matches. That is the agreeing-names rule
  of the audit: DPFM's three editions link at 0.96–0.99; MI and TAIG wait in the
  review band at 0.83 and 0.75.

Of the 674 entries with no edition link before the audit, 629 were the sole
holder of their `(conference, stem)` — genuinely nothing to link to. What no
signal generates a candidate for, still: a series that moves conference,
renames its stem *and* rewrites its name past the name guard, all at once.
Nothing with that shape has been seen.

**Changing any of this is a guard-loosening change**, so it follows a fixed
procedure: enumerate the old rule against the new over the whole corpus, diff
the links, read every one that changes, and only then land it. Measure bundled
rules separately and say which did the work — when pairwise comparison and the
track stopwords shipped together, the stopwords accounted for every new link and
pairwise was a no-op on the corpus, which is worth knowing rather than letting a
diff imply both mattered.

## A workshop's one-line identity

Most surfaces need a workshop named in one line — the page `<title>`, the saved
list, conference hub rows, the board countdown. The stored `acronym` cannot be
used raw for that, for two independent reasons, and both come from upstream
rather than from us.

**It repeats the venue.** OpenReview's `subtitle` is frequently the conference
itself, so 11 entries arrived with an "acronym" of `NeurIPS 2025` or `COLM 2026`,
and 389 of 926 contained the conference name somewhere. Since every surface that
shows the name already says which conference-year it is, that read twice — and
where the acronym was *only* the venue, a workshop appeared on its own hub page
called "COLM 2026".

**Sibling tracks share it.** A workshop split across an archival and a
non-archival track is two entries with one acronym. That produced 13 pairs of
pages with identical `<title>`s (search engines pick one and drop the other) and
3 pairs with identical saved-list labels — so starring papers from both tracks of
a workshop merged them into one group with no way to tell them apart.

`workshopShortName()` in `lib/workshops.mjs` is the single definition. It strips
the venue noise, then appends the track label that `venueFamily()` already
derives from the venue id and that the Tracks section on each page has always
shown. Everything reads from it, so those surfaces cannot drift apart, and a
newly imported track is named correctly with no edit at all.

The label is said once even when upstream already put the track in the stem.
A trailing track ("GenAI4Health Demonstration Paper Track") always comes off.
A *leading* one ("fast track BabyVLM 2026", "Tutorials TCCML NeurIPS 2026") comes
off only when it is the label's whole core, set off by a space or punctuation,
and what is left is a single acronym-shaped token. The asymmetry is deliberate:
a workshop's own name can begin with a track word ("Position Bias in LLMs",
"Non-Euclidean Learning"), and a looser rule rewrote those, so a leading stutter
on a longer name is left in place and `scripts/slug_redirects_test.mjs` turns red
on it rather than discovery silently renaming a workshop.

The disambiguation is *derived, never stored*. Writing "(Extended Abstracts)"
into an acronym by hand fixes only the row someone remembers to edit, and it
double-prints the moment the label is derived too. When a new track suffix is not
recognised, the fix is to teach `TRACK_SUFFIX` the suffix — not to hand-edit the
entry. `scripts/acronym_identity_test.mjs` holds the invariant over the real
corpus (short names unique within a conference-year) and says so in its failure
message.

A handful of venue ids carry suffixes nothing can read — `AUTOPILOT-AT` vs
`AUTOPILOT-NA`, `MLMP-IRT` vs `MLMP`. Those siblings are told apart only by having
different names today. The test reports them as a warning rather than failing:
labelling them would mean inventing meanings for two-letter suffixes, and widening
`TRACK_SUFFIX` far enough to catch them would start eating real workshop names.

The same normalisation runs at the point of entry — `discover_openreview.mjs` and
`issue_to_yaml.mjs` both apply it — so the stored data matches what is rendered
and the slug never bakes in a venue.

**The page `<title>` is built from it**, as `<name> Workshop (<track>) @ <conf>
<year> — Papers & Deadline`. Detail pages are the one place that omits the
" · AI Workshop Tracker" suffix (`siteSuffix={false}` on `Base.astro`): a search
result shows roughly 60 characters, and 22 of them spent on the site name pushed
the words these pages should rank for — the workshop, its conference-year, and
"Deadline" — off the end. `og:site_name` carries the brand into social embeds
instead, where it renders as its own field rather than competing with the title.
Hubs and About keep the suffix, since there the site name is plausibly part of
what someone typed. See AUTOMATION.md, "What a new entry inherits
automatically".

## Two-stage venues (abstract registration, then paper)

About 3% of OpenReview venues (6 of 229 demo) gate paper submission behind an
earlier **mandatory abstract registration**. Their group `date` line carries both
components, e.g. `Abstract Registration: Aug 20 …, Submission Deadline: Aug 29 …`,
and `parseGroupDeadline()` deliberately anchors on *Submission Deadline* so the
stored headline is always the **paper** deadline — the last moment a submission can
land. The earlier date is stored separately in `abstract_deadline` (always UTC),
filled at import and kept current by the daily re-check.

An abstract date only counts as a stage when it is at least an hour before the
paper deadline. Organizers sometimes fill the field as a formality — NeurIPS
EconML ended up with abstract 11:59 and paper 12:00 on the same day — and
surfacing that would put an `ABSTRACT` countdown on the page that expires sixty
seconds before the real one. Below the threshold the field is removed rather than
stored, and the daily re-check applies the same rule, so a venue that collapses
its two stages stops advertising one instead of having it re-added the next
morning.

The display rule exists to avoid a specific misreading. If the headline followed
the abstract date, a workshop would show "closed" while papers were still being
accepted, and the later switch to the paper date would look like an *extension*.
So:

- **the shown date never moves** — it is always the paper deadline;
- **the countdown follows whichever stage is next**, labelled `ABSTRACT T−` while
  the abstract stage is open (a `::before` override, so the per-second text rewrite
  can't erase the label), then plain `T−` afterwards;
- **both dates stay visible** — "Abstract due …" while open, "Abstract closed …"
  once passed, never hidden, so nothing can be mistaken for a deadline moving;
- **ordering follows the countdown**, so a row counting down 2 days can't sit below
  one counting down 5.

Deliberately *not* modelled as a `track`: tracks are parallel and their headline is
"soonest open track", which would reintroduce exactly the roll-forward this avoids.
Pinned by `scripts/abstract_deadline_test.mjs`.

## Proposal calls (the call for workshops)

`data/proposal_calls.yml` records when organizers can apply to host a workshop at
each conference — a different deadline from any workshop's, one row per
conference-year. Every recorded cycle is listed in the homepage's
proposal-deadlines section, and each conference's newest one on its hub. The
file is written by the daily
`sync-proposal-calls` job for the conferences whose proposal venue is on
OpenReview and by hand for the rest, and the sync reuses the workshop-deadline
readers and gates (AUTOMATION.md, "Proposal calls come from the same prefix"),
so a hand edit freezes a row exactly as it freezes a workshop's deadline.
`validate.mjs` checks the file like `editions.yml`.

## Main-conference deadlines, dates and acceptance rates

The site tracks workshops, but the queries it is shown for most are about the
conference itself: "neurips 2026 deadline", "icml 2026 dates", "iclr
acceptance rate" — around 13,000 US searches a month across the nine
conferences in the September 2026 keyword research, four to six times the
"<conf> <year> workshops" family, and the official sites hold only the first
few results. The conference hub and conference-year pages now answer them,
from two files the daily `sync-editions` job keeps current (AUTOMATION.md,
"Main-conference facts come from the community trackers"):

- **`data/editions.yml`** grew from "the conference's dates" into one row of
  facts per edition: `start`/`end`, `place`, `url`, the main conference's
  `abstract_deadline` and `paper_deadline` with a `timezone`, `notification`,
  the hand-typed `source` and `workshop_list_url`, and a `synced` mapping
  recording what the bot wrote per field. `lib/editions.mjs` resolves a row
  once (`resolveEdition`: wall clocks, ISO instants, open/closed, over/ahead)
  and every page reads that, so the hub, the year page and the workshop page's
  `superEvent` cannot disagree about one edition.
- **`data/acceptance_rates.yml`** is the acceptance-rate history: one row per
  conference-year with the rate and, where the source has them, the accepted
  and submitted counts and the oral/spotlight/poster breakdown. Each year
  comes whole from one of two community tables — ccfddl's `accept_rates/`
  first (it matched the official figures where the two disagreed), then the
  older lixin table for the years ccfddl does not reach back to — and its
  `source` says which. One table was the only source until it went quiet after
  NeurIPS 2025 while the job kept passing. Two tables do not make either one
  current: a year appears when either has it, and an ended edition neither has
  goes to the review issue.

What the pages do with it:

- **The year page** (`/conference/<id>/<year>/`) opens with the deadline
  sentence, carries a key-dates table (abstract and paper deadlines with a
  live countdown while open and the reader's local time under each,
  notification, dates and place, that year's acceptance rate, the official
  site), a FAQ entry per fact, and a schema.org `Event` for the conference
  when start date and a single place are known. Its title becomes "<conf>
  <year> Deadline, Dates & Workshops" and its H1 the same, because the
  deadline query is the larger one; a year without main-conference facts keeps
  the older "<conf> <year> Workshops" title. The page exists for every edition
  the trackers know, workshops or not — ICLR 2027 has a page from September
  2026, when "iclr 2027 deadline" is searched, saying its workshops are not
  announced yet; discovery fills them in later with no further change.
- **The hub** (`/conference/<id>/`) headlines one edition — the one whose
  paper deadline is open, else the one still ahead or running, else the latest
  (`featuredEdition`) — in a paragraph with a countdown and a link to the year
  page, and tabulates the acceptance-rate history (twelve most recent years)
  under an anchor the head links to. Its title gains "Acceptance Rate" only
  when a table is actually there.
- **The cross-conference page** (`/conference/`, `conference/index.astro`)
  is one table of the editions the hubs headline — paper and abstract
  deadlines with countdown and local time, notification, dates and place, and
  the row's own edition's workshop count linking to its year page (the number
  that page states, or "not announced yet"), with the conference's total over
  its other years on a second line that names them ("219 across 2024–2026",
  linking to the hub) — ordered by `editionOrder` (open calls
  first, soonest first, then the unannounced, then closed calls for a
  conference still ahead, then conferences held), with a "when each call
  usually closes" list derived from past editions (`typicalTiming`) and a
  FAQ. It exists for "ai conference deadlines" (720 US searches a month,
  difficulty 19), a query the small tracker sites hold with no other
  content; the footer links it from every page and each hub from its
  main-conference block. A conference the trackers do not know is named in a
  footnote rather than shown with blanks.
- A conference the trackers do not know shows none of this and keeps its old
  titles; nothing is per-conference.

Two facts about the data. Deadlines keep the zone the call states when it is
AoE or UTC, which is what an author expects to read back, and a fixed-offset
zone ("UTC-8", "PST") is converted to the UTC instant; both deadlines of a row
share its zone. And the `end` date a bot-created row carries feeds the same
status ladder as a hand-typed one, so a 2027 workshop imported later flips to
"Past" the day its conference ends without anyone adding the row.

What the sync cannot settle on its own — an earlier upstream deadline,
trackers that disagree, a hand-typed value the trackers now contradict, a
next cycle that should have appeared, acceptance rates neither table has —
goes to one self-maintaining `data-health` issue, and a run that fails opens
another (AUTOMATION.md, "Main-conference facts come from the community
trackers"). The daily smoke test loads `/conference/`, resolves a DOI through
the live registries and renders an equation, so a broken page or a registry
that stopped answering opens the `smoke` issue like a broken search does.

Pinned by `scripts/editions_sync_test.mjs` (readers, precedence, decision,
serializers, the rates parser, `featuredEdition`, the review report) and the
conference-pages section of `scripts/ui_test.mjs`; the files are checked by
`validate.mjs`.

## Deadline provenance (append-only observation log)

Every entry whose deadline the automation touches accumulates a
`deadline_history` of `{ value, recorded, timezone }`, oldest first, appended by
all nine write sites (see AUTOMATION.md, "Every deadline write is logged"). It answers "did this move, and when did
we notice?" without a database.

Three deliberate constraints:

- **`recorded` is when *we* observed a value**, not when the organizers changed it.
  We can't know the latter, so the UI states this outright rather than implying a
  precision we don't have.
- **Each entry carries its own `timezone`.** A wall-clock string only fixes an
  instant together with its zone, so re-reading an old value under a zone the entry
  has since changed to shifts it by up to 12 hours (AoE is UTC−12) — enough to
  misreport a delta by a day. It also makes a zone-only move (same wall clock, AoE
  → UTC) a real change rather than a no-op.
- **Only the latest transition is described, and only if it's honest.**
  `deriveDeadlineChange()` reports within a 14-day window and suppresses sub-hour
  deltas, so a timezone re-read never renders as "extended by 0 days".

The board shows one line (`→ Extended N days` / `△ Moved N days earlier` /
`First deadline posted`); the workshop page adds a callout and a collapsed
history. Everything here is a read-only derivation — status, feeds and the JSON API
are untouched. Pinned by `scripts/deadline_history_test.mjs`.


## Back/forward navigation & the bfcache guard

Search state lives in the URL (`?q=…&conference=…&sort=…&page=…`), so results are
reconstructable on any load. `hydrateFromUrl()` (index.astro) rebuilds the
search from the URL on first paint and runs the search *immediately* (the
non-debounced `pf.search`, since a lone debounced call on restore can be
superseded and swallowed). On such a first paint the engine itself still has to
load (~1-2s on a cold visit, or a full-reload back-navigation where the bfcache
didn't engage), so until the search resolves `#results` shows a pulsing **loading
skeleton** rather than a blank panel — injected synchronously before the engine
import (the main script is inline, so it lands on screen at first paint) and
replaced by the real list the moment results arrive. Results are rendered in a
**deterministic order**:
Pagefind sorts by score, but ties (common) aren't ordered stably and its two
indexes load in parallel, so the same keyword could render differently each
run — the page re-sorts by score then by the result's fixed `id`, so identical
searches always produce identical order (guarded by a ui_test assertion).

Back/forward is handled on `pageshow`. A bfcache restore (`event.persisted`)
brings the page back fully intact — rendered results, JS state, listeners — so
re-running the search would be wasteful and can reorder Pagefind's merged
results; the handler therefore re-hydrates *only* when the restored view no
longer matches the URL (or results didn't survive). Separately, because
bfcache can serve a page from a build that predates a deploy (stale markup or
JS — e.g. an old header, or a pre-fix click handler), every page stamps a
`<meta name="build-id">` and, on a persisted restore, fetches the no-store
`/version.json`; if the live build id differs it reloads once. Same-build
restores stay fast and untouched. `BUILD_ID` is the commit SHA in CI.

## Favorites without accounts

Starring a workshop or paper (on the board, in search/filter results, or on a
workshop page) writes to the visitor's own `localStorage`
(`site/src/scripts/favorites.js`): no login, no server, no PII. The `/saved/`
page re-hydrates saved workshops from `/api/workshops.json` so their deadlines
stay live (open calls first), and clusters saved papers by conference
(alphabetical, latest year first within each). Every saved paper's title links
to its workshop page; an exact PDF link sits beside it, derived from the
OpenReview forum id and suppressed for the ~8% of papers with no PDF via
`/api/papers-without-pdf.json`. GoatCounter star events are the only signal
collected, to gauge whether the feature ever justifies real accounts.

### The saved list is cut in two

A saved list only ever grew, so a workshop starred in January was still sitting
there in December — greyed out, between the reader and the three open calls they
came for. The **Workshops** section now splits: what can still be acted on stays
a board row, and everything concluded moves to an **archive shelf** below it,
where each workshop is a book spine on a plank and hovering one opens it as a
flat cover. Same section, because it is all still the answer to "what have I
saved?" — only the half that no longer needs a countdown.

The cut line is `isArchived` in `site/src/scripts/archive-split.js`:
`past || deadline_passed`, which is exactly the branch `deriveStatusLabel`
(`lib/workshops.mjs`) takes to return **Past**. Stated once and asserted against
the whole corpus by `scripts/saved_archive_test.mjs`, because the failure worth
preventing is a workshop shelved while its row still reads *Open call*.
`deadline_passed` is included deliberately: a closed deadline is what produced
the pile-up, and the board already calls that edition Past everywhere else.

Book size is a slider in the archive's header, and unlike the Shelf/List choice
it is remembered (`awt-shelf-size`) — a legibility setting, not a mode. It writes
`--awt-scale` to `:root`, which is where `archive-shelf.css` computes its
geometry; set on the shelf element instead it would resolve to nothing there and
silently invalidate the declarations that read it. Book height, spine thickness,
the group gaps and `--awt-u` (the cover's typographic unit) all move with it, so
a cover holds the same text at every size. `--awt-cover-w` is the exception: the
renderer reads that one back with `parseFloat`, and an unregistered custom
property computes to a token stream rather than a length, so a `calc()` there
parses as `NaN`, falls through the `|| 0` behind it, and collapses every cover to
zero width. The page multiplies that one in JS and writes back real pixels. The
slider is desktop-only; the phone breakpoint has its own compact geometry that
`--awt-scale` deliberately leaves alone.

The shelf itself (`site/src/scripts/archive-shelf.js`, `site/src/styles/archive-shelf.css`)
is a self-contained component that renders into a mount element and exposes
`render/setView/filter/replace`. It does **not** filter by status — the page
hands it a list, which is why the cut line above is the page's to own. Its star
is `[data-unstar]` rather than `[data-star-ws]`, so the delegated listener in
`favorites.js` never sees it; it calls back instead, and the page routes that to
the exported `unstarWorkshop(slug)` so the nav badge, the alerts outbox and the
`awt:favs-changed` announcement all still happen. Two of its rules are load-bearing
and documented at the component: no `z-index` or `opacity` anywhere inside a
spine (either one makes iOS drop the spine label), and `clip-path` rather than
`overflow` on the rack.

A conference-year caption floats above the books, absolutely positioned, so it
reserves no width — the room it gets is only ever what its own group occupies.
One book is about 27px against a caption of 51-55px, so one-book groups (common
in a saved list) printed their captions over each other. `fitCaptions()` now
stacks the year under the name, but **only** on the captions that would not fit:
a group with room keeps one line. The year hangs into space that was already
empty above the books, so `--awt-tab`, `--awt-air` and the row pitch are
unchanged and the shelf gains no height. Two consequences worth knowing: books
in a stacked group are capped at `--hf` .97, because a full-height volume reaches
the top of its slot and would otherwise meet the hanging year (measured -0.9px at
the largest size); and opening a book steps its row aside by a whole cover width,
so that caption has room again and returns to one line until the book closes.

A known follow-up rather than a bug: `--awt-tab` and `--awt-air` do not scale
with `--awt-scale`, so the caption band stays 24px while the books and the
caption font grow. That is why the clearance is tightest at 130% and why the
phone block needed its own `--awt-tab` raise (18px to 24px — free, since the row
pitch derives from `--awt-air`, which had slack). Scaling the band with the books
would be the principled fix; it makes the shelf taller at large sizes.

Neither view shows a closing date. A deadline that has already gone is the one
fact about an archived workshop nobody can act on, and on a cover it cost two of
about six available lines — which is what forced the location line into the
squeeze that used to slice it. With the date gone the location line moves below
the rule, the title gets its fourth line back, and the phone breakpoint shows the
location line again instead of trading it away.

An empty shelf **opens a demo by itself** — an optional button is a thing almost
nobody presses, and a shelf nobody has seen working is a shelf nobody knows they
want. Dismissing it is remembered for good (`awt-shelf-demo`), so it is an offer
made once rather than on every visit, and the invitation stays for anyone who
wants it back. It can only ever appear over an empty archive: one real volume and
the reader's own shelf takes over permanently, whatever they chose before. The
price is that a reader who has saved nothing now fetches `/api/workshops.json`
(89 KB gzipped) on a page that used to fetch nothing; it loads after first paint,
and the demo takes over an empty shelf only if the shelf is still empty when the
request lands.

The demo is `demoShelf()`, a deterministic spread of
real archived workshops taken from `/api/workshops.json`, drawn from several
conference-years so the break captions still show and in deliberately uneven
shares, because equal-sized groups read as a generated grid rather than a shelf.
It is capped at 16 volumes: enough to fill about 60% of one desktop plank and
never wrap to a second row, so it reads as an invitation rather than a backlog.
A reader's own shelf is never capped. It exists so someone who has
starred nothing can see what the shelf is for before they have earned one; a
star pressed on it is inert and never reaches storage. The demo is computed
from the live API rather than written down, because a hand-authored demo list
would be a data artifact no pipeline maintains.

Stars appear on every workshop list — the board, search and filter results,
conference listings, and each workshop page. They are always rendered rather than
revealed on hover, because most of the traffic is phones and hover does not exist
there.

### A saved slug that leaves the dataset

Saving a slug instead of a snapshot is what keeps deadlines live, and the cost is
that the pointer can go stale: a workshop whose entry later leaves the corpus
stays in `awt-fav-workshops` as a slug nothing renders. It was counted by the
heading and the nav badge, no row existed to un-star it, and the account synced
the same ghost to every other device — so a list of 26 said 27 permanently, with
a footnote where a fix belonged.

`site/src/scripts/saved-repair.js` reconciles the list with the corpus, and
`/saved/` runs it before it counts anything, since that is the one page holding
the whole corpus in the browser. A slug leaves the dataset in two ways and they
get opposite answers: a workshop **merged** into another (two OpenReview groups,
one deleted file, its id recorded in the survivor's `merged_venue_ids`) has its
star **follow the merge**, exactly as its URL already does; a workshop genuinely
**removed** has its star **dropped**, so the count goes down instead of being
explained. A rename that lands on a slug the reader had already starred — both
halves of a merge, saved before it happened — collapses to one entry rather than
rendering the workshop twice.

Following a merge in the browser needs the map the redirects are built from, so
`/api/workshops.json` publishes it as `moved_slugs` (`movedSlugs` in
`site/src/lib/data.ts`, the same `mergedSlugRedirects()` that
`astro.config.mjs` turns into URL redirects — one derivation, two consumers).

The repair goes through `repairWorkshops()` in `favorites.js` rather than
touching storage directly, for the reason `unstarWorkshop()` does: the nav badge,
the alerts outbox and the `awt:favs-changed` announcement all have to happen.
Recording the removal in the outbox is load-bearing, not tidiness — the merge
rule is `local = (server ∪ pending.add) − pending.remove`, so a local delete that
was never recorded is simply re-adopted from the account on the next reconcile,
and the ghost would come back forever. A rename records both halves.

One refusal is deliberate: the corpus arrives over the network, so a truncated or
empty `/api/workshops.json` would read as *every workshop you saved is gone*. A
dump below `MIN_CORPUS` (100, against a corpus of ~940 that only grows) is
refused outright and nothing is written — a broken deploy costs a repaint, never
a saved list. `scripts/saved_repair_test.mjs` pins all of it, including that
every slug the site publishes a redirect for is repairable against the real data;
`pr-build-check.yml` re-runs it with `site/dist` present, where it also asserts
the built dump really carries `moved_slugs`.

### One client renderer for three surfaces

The board renders a row server-side from `WorkshopRow.astro`. Two surfaces
render the same row in the browser, because only the browser knows what they
show: `/saved/`, from `/api/workshops.json`, and the homepage's search results,
from each document's Pagefind metadata. They used to be three independent
implementations, and they drifted: the saved list quietly lacked the location,
the topic chips and the deadline-change note, and the results carried no
countdown or local time at all — so selecting a facet, which *is* the board
filtered, looked nothing like the board. `site/src/scripts/ws-row.js` is now
the one client renderer both use, taking an API-shaped object. The results map
their metadata onto the API's names first (`viewFromMeta` in `index.astro`),
and the workshop page publishes that metadata on both of its documents
(`pfFields` in `[slug].astro`) so a keyword that matches only a paper still
renders a full row. The homepage's search script is inline (`define:vars`) and
cannot import, so the renderer is bridged onto `window.awtWsRowHtml`, the
pattern `favorites.js` already uses for `awtFavsHydrate`.

Rows rendered after load need what the board got at load — local times,
countdowns, the clock — so `board.js` exposes `window.awtBoardHydrate(root)`:
it converts each `.js-local` once (marked, so re-rendering is a no-op), ticks,
and starts the clock if the page had nothing to count down before. The saved
page loads `board.js` for exactly this; its pager is a no-op there.

`scripts/row_parity_test.mjs` (in `validate.yml`) guards the three: every field
the board displays must be referenced by the shared renderer, published in the
metadata contract, and read by the results' mapping, with a short exempt list.
One exemption is deliberate rather than accidental: the saved list drops the
**status pill**, because the row already says it twice — the countdown column
reads `passed` or `TBA`, and a concluded row is greyed by `.row-passed`. The
board and the results keep the pill, where a row is scanned against hundreds of
others. It is a structural check, not a pixel one — it cannot prove the output
matches, but it catches the common case of a field added to one renderer and
forgotten in another.

Paper snapshots store a stable id (OpenReview forum id where available), the
title, the workshop slug, and the exact PDF url when known. A pre-2026 snapshot
shape (with a `url` field) still renders, so no migration is needed.

## Email alerts (optional satellite)

The one exception to "no backend" — and it is structured so that it stays an
exception. A single Cloudflare Worker plus one D1 database (`alerts/`) offers a
weekly digest, opt-in urgent deadline alerts, and cross-device syncing of the
saved list. **The site does not depend on any of it.** The Worker *reads* the
site's public `/api/workshops.json`; nothing flows the other way. Build with
`PUBLIC_ALERTS_API` empty — every fork and PR preview does — and the signup
component, the `<meta name="alerts-api">` tag, the sync code path and the
component's CSS are all absent from the output. Deleting `alerts/` entirely
leaves a site identical to the one before it existed.

The decisions worth knowing before changing anything here:

- **Actions, not Worker cron.** The daily diff and the Monday digest run in
  `alerts.yml` alongside the rest of the automation fleet, so rendering hundreds
  of emails never meets a Worker's CPU limit and a failure emails the maintainer
  like every other job. The Action is stateless: every read and write goes
  through the Worker's `/admin/*` endpoints, which means it never holds a
  database credential, never holds the mail provider's key, and never mints a
  subscriber token. It renders emails with `{{UNSUB_URL}}`/`{{MANAGE_URL}}`
  placeholders and the Worker substitutes real per-recipient links at send time
  — so a token cannot leak through a workflow log.
- **Filters, not resolved lists.** A subscription stores conference ids and
  topic ids, never a list of matching workshops, so a workshop announced next
  month matches an existing subscription with no migration. Starred slugs are
  stored separately and bypass the filter entirely.
- **Signed tokens, no passwords.** Identity is an email address plus an
  HMAC-signed token carrying a purpose and the subscriber's `nonce`. Purpose is
  signed in, so a leaked unsubscribe link can only unsubscribe — it cannot read
  or edit preferences. Rotating the nonce revokes every token ever issued for
  that address at once, which is the entire revocation mechanism (there is no
  session table). Manage tokens travel in the URL **fragment**, never the query
  string, so they stay out of server logs and referrers.
- **The shrink guard.** The daily diff aborts without writing if the live feed
  is under 70% of the stored snapshot. A truncated fetch would otherwise read as
  hundreds of workshops disappearing — and, on the next run, reappearing as
  "newly announced" in everyone's inbox. Same paranoia as the importer's
  later-only rule. A first run with no snapshot seeds silently for the same
  reason.
- **Change classification mirrors the site.** `alerts/diff.mjs` uses the same
  `MIN_CHANGE_MS` threshold and the same `max(1, round(days))` rounding as
  `deriveDeadlineChange`, and `alerts_diff_test.mjs` asserts the two agree on
  concrete cases. Otherwise an email could announce an extension the board
  suppresses.
- **Saved-list sync records intent; it does not infer it.** The account holds
  the truth and each device holds the truth *plus* an outbox of what it has done
  since it last reached the server: `local = (server ∪ pending.add) −
  pending.remove` (`site/src/scripts/star-merge.js`, unit-tested by
  `scripts/alerts_starmerge_test.mjs`). An earlier version merged by set
  difference instead — anything a device had that the server lacked was
  uploaded — which cannot tell "I starred this offline" from "another device
  deleted this". With two devices every removal was resurrected: the second
  device re-uploaded the item the first had just deleted. Intent is not
  recoverable from state; it has to be written down.
- **The outbox is retired by observation, not by a `200`.** An entry leaves only
  once the server is seen holding the intended state. `/sync` reads the
  subscriber row, edits it and writes it back as separate statements, so two
  concurrent calls can each return `200` while one silently overwrites the
  other — and a dropped response looks the same from the client. Retiring on
  observation makes both self-correcting: the next page load simply retries, and
  `/sync` is idempotent, so retrying is free. For the same reason every sync
  request is serialized rather than fired in parallel.
- **A device remembers which account it synced with** (`awt-fav-synced`), so
  linking a *different* account adopts that account's list instead of merging
  the previous one into it. A device that has never synced seeds its whole local
  list as pending adds, which is what makes "star things, then sign up" work.
- **What remains is ordinary last-write-wins.** Two devices editing the same
  item while one is offline resolve in whatever order reaches the server. No
  vector clocks, no tombstone GC — the failure it can produce is one item
  resolving the way you didn't expect, not a list emptying itself.
- **No PII in the repo, ever.** Addresses live only in D1. The `events` and
  `kv` tables hold workshop data only, which is why the Action can log slugs and
  counts freely — and why it logs nothing else. Unsubscribing is a `DELETE`, not
  a flag; there is no deactivated state to accumulate.
- **"How did you hear about AI Workshop Tracker?" is a tally, never a field.**
  The sign-up form asks it, optionally, from a fixed list with an "AI
  assistant" answer of its own — referrer logs cannot see a visit that an
  assistant's answer or a colleague prompted, and this is the one direct
  measure of whether being cited by AI assistants brings anyone. The answer is
  never written to the subscriber row: `/subscribe` puts it in the signed
  confirm token (`h`, confirm tokens only), and `/confirm`, on an address's
  first confirmation only, adds one to `kv` key `heard:<YYYY-MM>:<answer>`
  (`none` when unanswered) and keeps nothing else (`alerts/heard.mjs`). A
  month rather than a day, so a tally cannot be lined up with one confirmation
  time; at confirmation rather than sign-up, so a typo or a stranger's address
  never counts and each address counts once; in `kv` for the reason the
  matcher's tally is, so no migration stands between a deploy and the first
  count; and a failed count never fails the confirmation. The dashboard's "How
  they heard" card states the AI share outright. Pinned by
  `scripts/alerts_heard_test.mjs`, including that no statement on the
  subscribers table names the answer, and by `alerts_ui_test.mjs` for what the
  form sends (nothing when left blank).

The full operational picture — setup, secrets, dry runs, manual deletion,
provider cutover — is in [ALERTS.md](ALERTS.md).

## Find workshops for your paper (the matcher)

The question every visitor with a paper actually has, answered by the one
interactive use of Jev: paste a title and abstract, get the open calls it fits,
each with its deadline. It lives on the alerts satellite — a `/match` endpoint
on the Worker and a `/find/` page — and inherits the satellite's contract:
absent from every build without `PUBLIC_ALERTS_API`, no accounts, nothing
stored, and deleting the satellite leaves the tracker unchanged.

**Not a tool page, on purpose.** The `/tools/` rule is browser-only, no
server, no paid API, and the registry test stamps every tool with that promise
in its structured data. The matcher is the opposite on all three counts, and
its audience is not a search query but the people already on the board. So it
is a page of its own, linked from the header and the homepage's board, and
never a registry entry.

**Two judgments, both bounded by code** (`alerts/fit.mjs`, pure; pinned by
`scripts/alerts_fit_test.mjs`). First, which topics is the paper about — one
yes/no per topic over the title and abstract, the same vocabulary and
descriptions the workshops carry. Code then picks the candidates: open calls
sharing a topic the paper clears 0.5 on, strongest overlap then soonest
deadline, backfilled to eight from the nearest calls so an unusual paper still
gets an answer, capped at forty. Second, how well the paper fits each of them —
a Score over four named levels (poor / possible / good / strong), asked over
the paper plus ten candidates at a time, each candidate described by its name,
conference, topics and a sample of the titles its series accepted before. A
Score rather than a Choice because fit is absolute: several calls can all be
strong, and a paper that fits nothing must be able to say so. Code ranks by
the Score's expected value and shows ten.

**The evidence comes from the build, not the Worker.** `/api/match-candidates.json`
(`lib/match_candidates.mjs`) is generated on every deploy: every open call
with its identity, topics, deadline and up to twelve titles from the editions
`computeRelations()` links it to — which is why the series audit's links
matter here too. An open call has no papers of its own yet; its series does.
The twelve are the first twelve met walking the series newest edition first,
in the order the paper cache stores them, which is alphabetical by title
(`fetch_openreview.mjs`). So a series whose latest edition took twelve papers
or more is represented by that edition alone, from the head of its alphabet;
the sample is fixed at build time and the same for every visitor, never chosen
for the paper in hand. Twelve, not all of them, because Jev reads its state
literally and ten candidates share one request (`PAST_TITLES_MAX`).
`past_paper_count` is the series' whole count, not the sample's, and it is the
number the page quotes in "judged from 57 past papers". A
first edition has none, and the response says so (`basis: name_topics`, shown
on the page as "judged from the name and topics"), rather than implying
evidence it lacks; once its own papers arrive through the monthly refresh,
next year's call is matched on them with no change anywhere. The Worker reads
the feed and caches it for half an hour; it holds no copy of the corpus, in
the same direction as everything else on the satellite.

**Nothing generated, nothing kept.** Jev returns probabilities, and every
sentence on the page is a template over the fields the response carries, so
nothing can be invented about a workshop. The abstract is unpublished work: the
handler judges it and discards it, stores nothing, and logs nothing of the body
(the Worker's catch-all logs a stack, never a request); TypeSafe does not train
on requests. The page says all of this above the form.

**What is kept is a count.** The dashboard's "Paper matcher" card answers "is
anyone using this, and what does it cost", from a daily tally
(`alerts/usage.mjs`, pinned by `scripts/alerts_usage_test.mjs`): a day, a
counter name from a closed set of five — answered, failed, turned away, Jev
requests, input tokens billed — and an integer. No address or hash of one, no
title, no topic, no time finer than the day, and a caller cannot write a
counter outside the set, so the promise above holds by construction rather
than by care. The rows live in the existing `kv` table under
`matchuse:<day>:<counter>`, not in a table of their own, because the deploy
workflow deliberately applies no schema: a new table would be a manual
migration, and every search before someone ran it would go uncounted. The key
sorts by day, so the dashboard's read and the daily maintenance prune (400
days, past the dashboard's widest window) are both a range on the primary key.
Counting starts past Turnstile — an unsolved challenge writes nothing, so the
tally cannot be used to spend the free plan's D1 writes — and a tally that
cannot be written is a warning in `wrangler tail`, never a failed search. Jev's
spend is summed per request from the usage each answer reports, not read off
the client's running total, which belongs to the isolate and would let two
searches in flight claim each other's calls.

**Gated like the mail endpoints, because it spends money.** Turnstile,
fail-closed as everywhere; twenty requests an address an hour; and a global
brake of five hundred a day (`alerts/config.mjs`), which caps the worst day —
a crawler, a classroom, a bug in the page — at about thirty cents of input
tokens rather than the balance. Without a `TYPESAFE_API_KEY` Worker secret the
endpoint answers 503 and the page says the matcher is off, exactly as a Worker
without a Turnstile secret refuses to send. Forty candidates is four Jev calls,
so a request stays well inside the fifty outbound calls a free-plan Worker may
make. A typical query costs about $0.0006.

**The page** (`site/src/pages/find.astro`, `site/src/scripts/find.js`) is
reachable on every build and honest on a fork: with no `PUBLIC_ALERTS_API` it
says the matcher is off and renders no form, and neither the header nor the
homepage shows a way in. On a build that has one there are two. The header
carries **Match**, second after Home, on every page: a visitor who arrives on a
workshop or conference page may never see the homepage. One short word because
the phone header has room for that and not for a second row, and not "Find",
which beside a search box reads as the search; its `title` says the rest. And
the homepage board — headed "Upcoming workshops" — has "Have a paper? Get the
open calls ranked by fit →" on the heading's own row, because facing a list of
open calls is the moment the question comes up. It began as a muted line in the hero,
"Find the open calls it fits", the only link to `/find/` on the site: the
quietest text on the page, ahead of the search box every eye goes to, and worded
in the homepage's own name for the list underneath (the statline and the
conference line say "open calls" four times in one screenful), so it read as a
pointer to the board. The wording now offers what the board cannot — the same
calls in the one order it does not have, by fit rather than by deadline, with
"Have a paper?" to say whose fit — which names something done to the list where
the first wording named the list and a verb for looking at it. It sits beside the heading rather than
in the note under it, where it would be the second link in a grey disclaimer,
and on a phone it wraps beneath the heading on a single line (two at 320 px, the
width of phones from 2016, without scrolling sideways — accepted). With no open calls
it is not rendered — there would be nothing to rank — and the header entry
remains. `find_ui_test.mjs` pins both doors, the empty hero, and two rules about
the words. One is a budget: fifty characters, which is what stays on one line on
a phone. It is a count rather than a rendered check because the body font is
`system-ui` — the line is as wide as the font of the machine running the test,
and the 48 characters that are one line at 360 px on a Mac were two on the CI
runner, whose fallback font no phone has. Measured at the link's 13.76 px they
are 295 px in Roboto (every Android phone, 325 px row at 360 px) and 309 px in
San Francisco (every iPhone, 340 px row at 375 px). The other is a negative one: no sentence of the
link may be a verb for looking followed by "open calls", the shape that read as
the list. It requires no particular words — the line was reworded four times in
a week, and checks that named them failed on each rewording while protecting
nothing the shape rule does not; `ui_test.mjs` pins their absence on a
fork.
Results are built with `createElement` and text nodes, never markup, from the
response's fields alone: a fit label, the workshop's page, its deadline or
"not announced yet", its website when it has one, and the line that says what
the judgment stood on — "judged from 57 past papers" or "judged from the name
and topics". The Worker's error codes are a closed set, and each has its own
sentence on the page; a 503 also carries a `detail` naming its cause — no key
on the Worker, a feed that could not be read, or what the model answered
("HTTP 401 (…)") — which the page shows in parentheses, so the person who can
fix it reads the cause where the failure is. Turnstile decides per visitor whether to show a "Verify
you are human" box, and a rendered widget with no token is that box unticked:
the page says so and scrolls to it rather than sending a request the Worker
can only answer with a 403 (whose message cannot know why). The widget's
callbacks record its state on `window.__findTurnstile`, so a loading error
surfaces with its code instead of as a mystery; when the script never loaded
at all (an ad blocker), there is no field, the request is sent, and the Worker
fails closed. The Worker logs Turnstile's rejection codes — never a token or
an address — so `wrangler tail` can tell a page-side fault from a missing
secret. An arXiv id or link fills the two fields in: the page
fetches the paper's DataCite DOI (`10.48550/arXiv.<id>`) from doi.org as
CSL-JSON, which carries the abstract — the same content negotiation the
citation tools rely on, from a host whose CORS they have proven — rather than
arXiv's own API, which answered 429 to a single request from a shared address
while this was built (`lib/paper_meta.mjs`, pinned by
`scripts/paper_meta_test.mjs`). `scripts/find_ui_test.mjs` drives the
configured build against a stubbed Worker and a stubbed doi.org; `ui_test.mjs`
checks the fork build says off and links nothing.

## External links open a new tab; internal navigation stays in place

A single delegated, click-time handler in `site/src/components/Base.astro` decides link targets
by **host**. A link carrying a `download` attribute (or a `blob:` / `data:`
href, which has no host) is left to the browser: the tools' "Download SVG"
and "Download PNG" once fell through to the new-tab branch and showed the
equation as a page instead of saving it. A link to a different host (a workshop's own website, an arXiv or
OpenReview PDF) opens in a **new tab**, so the tracker stays available behind it;
a link within the site (a workshop page, a nested paper anchor, the saved list)
navigates in the **same tab** — the standard expectation, and forcing new tabs
for in-site links just clutters the tab bar. Because the decision is made at
click time by comparing `a.host` to `location.host` — not baked into each link's
markup — it automatically covers links rendered after first paint (search
results, the saved page) with nothing to annotate per link. The site header and
same-page anchors are left to navigate in place, and modified clicks
(ctrl/cmd/shift/alt/middle) keep their native behavior.

External links open **programmatically** — `window.open(href, '_blank',
'noopener')` — rather than by setting `target="_blank"` on the element. Mutating
the DOM that way persisted into the back/forward cache, so a restored page came
back with links *(internal ones included)* stuck opening new tabs; opening
programmatically leaves the DOM untouched and keeps the behavior bfcache-safe.
Combined with search state living in the URL and being re-hydrated on a
back/forward restore (see *Back/forward navigation & the bfcache guard* above),
pressing Back brings the results view back **and** internal links still navigate
in the same tab.

This rule is **content-agnostic**, which is what keeps it stable as the data
grows. Host comparison at click time means a newly added workshop's external
website opens a new tab and its in-site page/paper links stay in-tab
automatically — adding workshops or papers never touches the link logic and
cannot change it. The behavior is pinned by `scripts/ui_test.mjs` (internal
workshop/paper titles, the board's workshop name, header nav, and a clicked
result all navigate same-tab; an external workshop website opens a new tab; and
after Back the results restore with internal links still in-tab), so a code
change that regressed any of it would fail the test. See commits `d3f66ce`
(host-based targeting) and `7d5f474` (bfcache-safe `window.open` and
restore-on-back).

## OpenReview only, cached

Paper lists come from the OpenReview API via a monthly job that writes committed
JSON caches; builds never hit the live API. Non-OpenReview workshops just link
out — no scraping of other portals. (CVPR workshops use OpenReview for reviewing
only; their accepted papers live on CVF Open Access, so those entries track
deadlines and links rather than inline paper lists.)

## Typed judgments from Jev (TypeSafe)

Two pipeline jobs ask a model a question and consume the answer as data:
topic tagging, when discovery creates an entry and in the retag sweep (the
topic mechanics are under "Contributors are validated by CI" below), and the
weekly series-identity audit ("Related entries", signal 5). A third caller is
the one interactive one: the alerts Worker's `/match`, behind "Find workshops
for your paper" (its own section below). The model is TypeSafe's Jev, reached
through `lib/jev.mjs` — plain `fetch`, because the API is one POST and an SDK
would be a dependency to track for a forty-line function, and free of any
Node-only import so the Worker can bundle it exactly as it bundles
`lib/identity.mjs` (the status line a job leaves for its workflow, which needs
`node:fs`, lives in `lib/jev_status.mjs` for that reason). It is the scope
exception the README describes, and four rules keep it an exception.

**It judges; it never authors.** Every question is typed — the probability that
a yes/no holds, or a score over named levels — and Jev returns probabilities,
not text. Nothing it produces is prose on the site, and nothing it produces
lacks a fallback. What it does produce is a proposal a person can read and
overrule: a topic list under the same "auto-suggested" note the keyword table
leaves, or a series link recorded with its probability in
`data/series_links.yml`. Freeze-on-touch keeps a curated topic set out of its
reach, and a recorded decision outranks any probability.

**The build never calls it.** Jobs write data; the build reads data. A site
built from a checkout is reproducible with no key and no network, exactly as
before — which is also why the series audit writes a file instead of linking
at build time.

**Unavailable means fall back, never fail.** `askJev()` returns `null` — it
does not throw — when there is no judgment to be had: no `TYPESAFE_API_KEY`
(every fork, every PR preview), an auth failure, a request the API rejected,
or the service throttled or down past a three-retry budget with `retry-after`
honoured. Each caller then does what the pipeline did before Jev: the keyword
table tags the entry; the audit records nothing that week. Neither is
permanent: the audit asks again next week because nothing was recorded, and an
entry tagged by the table because Jev could not be asked says so in its note
and is re-judged by the next discovery run that can ask ("The fallback heals",
under "Contributors are validated by CI"). The job prints a
`::warning::` annotation — once for a missing key, and once per failed request,
because the Worker is one process serving requests for hours and a once-only
warning there hid every failure after the first — and stays green, and
whatever else it computed still publishes (AUTOMATION.md, "A partial crawl fails loudly", is the model). A
twenty-second request timeout keeps a hung socket from holding the
`data-write` lock. The one thing a green fallback would hide is a failure
that does not heal — a revoked key, an exhausted balance — so each job also
leaves its Jev totals in `$JEV_STATUS` (`recordJevStatus`), and the workflow
opens one data-health issue, "Jev did not answer", when any request failed,
quoting the error. It closes itself after the next run in which every request
succeeded; a quiet run that asked nothing leaves it open, since it has learned
nothing. Discovery and the audit share the title on purpose: both mean "the
latest run that asked got no answer", and whichever asks next and succeeds is
the right one to close it.

**The model is pinned.** `JEV_MODEL` is `jev-1.13.0`, not `jev-latest`: the
alias moves on every TypeSafe release, and the thresholds the callers apply
(`TOPIC_MIN`, `LINK_MIN`) were tuned on this version's probabilities over the
real corpus. Moving the pin is a deliberate change — re-run the corpus, read
what moved, then land it — never something a Sunday cron does on its own. The
thresholds live in code and are pinned by tests that replay recorded answers,
so every suite runs offline.

**An answer is read by index, and anything else is no answer.** A yes/no
answer carries one number, the probability that the statement holds
(`answers.<key>.noul`). A score answer carries `probabilities` as an object
keyed by level *index* — `{"0": 0, "1": 0, "2": 0.09, "3": 0.91}` — beside a
`legend` mapping each index to its level; not an array, and not keyed by level
name. Both score readers — `pSame()` in `lib/series_links.mjs` and
`fitFromAnswer()` in `alerts/fit.mjs` — read the index, accept the other two
shapes as well, and return null for anything else, so a change upstream
degrades to "no answer" rather than to a wrong number. The matcher first
shipped reading only the other two shapes: every candidate parsed as unjudged
and the endpoint called the model unavailable while every request had
succeeded — which logs nothing, because nothing failed. So each reader's test
replays the API's real answer verbatim, and a new score question does the same.

Two properties of the model shape how the questions are written, and both are
documented by TypeSafe rather than discovered here. Jev reads literally:
"judging only from the name" made it ignore that a CoRL workshop is about
robots, so the state carries the host conference's `full_name` — "Conference on
Robot Learning" — and the instruction says to use it. Nothing is
per-conference: a new row in `conferences.yml` describes itself. And Jev does
not do arithmetic or compare dates, so it is never asked to: thresholds,
ordering and every date stay in code.

What it costs is not the constraint. Input tokens are billed ($0.042 per
million) and output is free; tagging the whole corpus is about $0.25 at 48
topics, the full series backfill about $0.05, and a typical week of new entries
under a cent. The whole 2026-09-19 vocabulary study — a full dry pass, 23
candidate or reworded topics asked corpus-wide, and the written pass — was
$0.63.
The published rate limit (1,200 requests a minute) is above anything the jobs
do. The real cost is the human one — reading what the audit puts in its review
band — and the rules above are what keep that small.

## Calendar feeds instead of email

Static `.ics` feeds (all / per-conference / per-topic / per-workshop) with
built-in 7-day and 1-day alarms stand in for any notification backend. They are
**currently paused** via the `CALENDAR_ENABLED` flag in `site/src/lib/site.ts`
until imported dates are human-verified; while paused, feeds publish zero events
so earlier subscribers' calendars self-clean.

## What the JSON API exposes for deadlines

`/api/workshops.json` is regenerated on every deploy and is the supported surface
for consumers. Alongside `submission_deadline` / `deadline_utc` (always the
**paper** deadline, so existing consumers keep their meaning) it carries the
two-stage fields: `abstract_deadline` and `abstract_deadline_utc` (null for
single-stage venues), plus `next_stage_utc` and `next_stage_is_abstract` — the
instant the site's countdown targets and which stage that is. `deadline_history`
is intentionally *not* published yet; it is a site-internal derivation for now.

It also publishes the derivations a client cannot compute from a single row:
`location_label` and `location_distinguishes` (whether that conference-year runs
in more than one place — a whole-corpus count; `canonicalLocations()` in
`lib/workshops.mjs` shows each city's most common spelling, keeps a listing of
several host cities as written, and never takes a conference and year —
"NeurIPS 2026", wherever it sits in the value — for a city), `deadline_change` (the note the
board prints, derived from the entry's history), and `deadline_wall_clock` /
`abstract_deadline_wall_clock` (the formatted strings the board displays, so a
client renders "Sep 26, 2026, 12:59 UTC" rather than re-printing the raw stored
value). These exist for the saved list, which renders rows in the browser; see
"One client renderer for three surfaces" below.

Beside the rows, `moved_slugs` maps every slug that has *left* this dump to what
it became, derived from `merged_venue_ids` — the same map `astro.config.mjs`
turns into URL redirects. Anything holding an old slug (a bookmark, another
site's link, this site's own saved list) can follow a merge instead of guessing;
without it a stored slug can only be dropped, which is how `/saved/` came to
count a workshop it could no longer show.

It also carries `short_name` and `track_label` — the site's own one-line identity
for the entry (see "A workshop's one-line identity"). These exist because
`acronym` alone is ambiguous: sibling tracks share one upstream, so 15 pairs in
the corpus have identical acronyms, and the disambiguating label cannot be
reconstructed downstream — it is attached only when an entry actually has
siblings, which the payload never exposed. Without them every consumer either
mislabels those pairs or reimplements `venueFamily()`. This project's own alerts
digest was the first casualty: it built email subjects from `acronym || name`,
so two different workshops produced byte-identical "Deadline update: CVEU".

Both the digest and the site now name a workshop through one shared rule in
`lib/identity.mjs` (`displayAcronym` / `displayLabel`), rather than each
composing a label inline. It shows an acronym only when the stored value really
is one — the same `isAcronymShaped` predicate `acronymDrift` uses, so the
reviewer and the renderer cannot disagree about what an acronym is — after
stripping a venue year the label already carries. Over the corpus that is 566
workshops showing an acronym and 355 not, and it is what stops a stem like
`NeurReps_Extended_Abstracts` reaching an inbox as though it were one. The rule
is pure and lives in `lib/` because the Worker bundles it and the site imports
it; `alerts-worker-deploy.yml` therefore triggers on that file (and on
`lib/events.mjs`, which the digest also bundles) as well as `alerts/**`, and
`alerts-ci.yml` runs the suites on the same paths so a lib change cannot ship
an untested Worker.

### `/changes/` — the same week, as a public page

`data/changes.json` is the week's events, committed by the alerts Action on
every run and rendered by `site/src/pages/changes.astro`. The site is a static
build with no D1 credentials and the events live nowhere else, so the
alternative would be the page deriving its own diff from git history — a second
computation, free to disagree with the email about what happened. One array,
two consumers.

Only events are written, never workshop projections: the site already has every
workshop in `data/`, so the page joins on slug and takes names from the same
corpus (and the same `displayLabel`) as everything else. Each row keeps the day
it was observed — not for the page, which does not show it, but for
`scripts/validate_changes_feed.mjs`, whose checks on a real row are exact only
because of it. Current week only —
there is no archive, and the `events` table is pruned anyway.

The week is `weeklyWindow()` in `alerts/diff.mjs`: anchored to the week's
Monday and six days back from it, both ends inclusive, so every run in a week
— scheduled, late, or a republish — names the same edition, and consecutive
editions tile rather than overlap. The pipeline's query and the `since`/`until`
it writes, the digest's label and its passed-deadline cut-off, and this page
all take the window from that one definition, and both surfaces name it through
`windowLabel()` in `lib/events.mjs` so the email and the page print the same
words for the same week. [ALERTS.md](ALERTS.md) records the 2026-09-07 double
report that a look-back from the run clock produced before either existed.

The file is rewritten **only when the edition changes** — the page is the
published edition of the digest, not a live feed. The CTA on it says as much
("this page, in your inbox every Monday"), and the digest's "and N more" links
point at it as the fuller version of the mail just received. A subscriber who
opens Monday's digest saying "45 deadline changes" and clicks through on
Thursday has to land on those 45, not on a page that has rolled forward to a
different week and a different count. The weekly pass itself runs on every
daily run and is idempotent on the edition — each subscriber is mailed an
edition once, logged in D1, and the audience is fixed at the edition's close —
so a Monday the scheduler started late, or that failed, is made good the next
day with the same edition, and a run that failed after sending mails nobody
again. A dry-run dispatch on any day republishes the page without mailing
anyone.

That is the same principle the page follows internally. Neither its
passed-deadline filter nor its ordering reads the clock — both key off the
feed's own window — so a record of one week reads identically whenever it is
opened. An artifact rewritten daily could not honour that however the page
rendered it.

The file may be absent (a fork, a fresh clone, before the first run) or
legitimately empty (a quiet week); both render the empty state and neither fails
the build.

Both surfaces apply one set of rules, and share the code for the parts that
matter: `lib/events.mjs` collapses a week's events to one row per workshop
carrying the **net** change (extended 7 days then 1 more is `+8d`, not two
rows), and both drop deadlines that had already passed when the window opened
and order what remains by deadline. A row present in the email and absent from
the page, or ordered differently, would give a reader two accounts of the same
seven days.

Filtering reuses the board's own facet URL contract
(`site/src/scripts/facet-params.js`, `?conference=…&topic=…` carrying display
labels), which is also what the digest's "and N more →" links are built against
— so a link made in one place filters the same way in another. The board's own
copy of that parsing is still inline in `index.astro` because its script is
`is:inline` with `define:vars` and cannot import a module;
`scripts/facet_params_test.mjs` asserts structurally that it still speaks the
same contract.

### What the weekly digest looks like

Four sections in reader-priority order — **Your saved workshops** (never capped;
`SECTION_CAP` applies to every other section), **Deadline changes this week**
(grouped by conference), **New this week**, **Closing in the next 7 days**. A
summary strip under the h1 counts the week per subscriber, zero-count clauses
dropped. Each change carries an inline-styled badge (`EXTENDED +5d`, `EARLIER
−2d`, `DEADLINE POSTED`, `NEW`, `CLOSES TODAY`) whose words also appear in the
plaintext part — a parity check pins them together. Deadlines render as a
relative annotation and an absolute anchor ("in 12 days · 6 Sep 2026, 23:59")
with the timezone stated once, under whichever section leads, rather than on
every row; the urgent and saved-change alerts keep their per-subscriber local
reading, being single-deadline messages. A footer line gives the median
extension for the week, omitted entirely in a week with no extensions.

## Build-time Markdown exports

`/exports/<conference>-<year>-workshops.md` is regenerated on every deploy by
`site/src/pages/exports/[export].md.ts`. Like the calendar feeds, the route uses
`getStaticPaths()` to emit one static file per conference-year. Conference pages
link directly to the generated file for downloads, and the Copy action fetches
that same URL on demand; the Markdown payload is never embedded in page HTML.

## Contributors are validated by CI, not by a human

Schema and sanity checks comment on PRs with exactly what to fix, and issue
forms (add and edit) auto-convert to PRs for non-technical contributors, so reviewing data
quality isn't a manual burden. See [AUTOMATION.md](AUTOMATION.md) for the
full workflow list.

The add/edit issue forms collect topics as a **checkbox list** and the
deadline as **year/month/day/hour/minute dropdowns**, so a contributor can't
mistype a topic id or a date format — the previous free-text fields put that
burden on CI to reject. GitHub issue templates are static YAML and can't read
`data/topics.yml` at render time, so the topic options are generated into both
templates (between `topic-options` marker comments) by
`scripts/gen_topic_options.mjs`; `scripts/topic_options_sync_test.mjs` fails CI
if a template drifts from the vocabulary. Each box reads `<id> — <Label>`: the id
because it is what the entry stores and what `parseTopics()` reads (everything
before the dash; a bare id, as every issue opened before 2026-09-19 has, passes
through), the label because an id stopped being enough to choose by once topics
were widened rather than multiplied — `graphs` is "Graphs & geometry", `climate`
covers earth observation, `affinity` is a kind of workshop and not a subject.
The deadline dropdowns feed
`assembleDeadline()` in `lib/dates.mjs`, the single place that turns the parts
into a `YYYY-MM-DD HH:MM` string (defaulting a missing time to 23:59 and
rejecting impossible dates like Feb 30); the existing timezone→UTC conversion is
unchanged, so there's still one source of truth for deadline math.

A bot-imported entry has its topics machine-judged from the venue title — by
Jev, or by the keyword table when no key is set (next paragraph) — so it
carries a short `notes` flag (`AUTO_TOPICS_NOTE` in `discover_openreview.mjs`:
"topics were auto-suggested — edits welcome"). It's deliberately topic-only (the
deadline has its own `deadline_notes` provenance) and carries no import date,
because the edit transform drops it — via `isAutoTopicsNote`, which also matches
the historical "Auto-imported … (topics are keyword-guessed)" wording — the
moment a human changes the topics through the picker. So it can't go stale: it's
shown exactly while the topics are still machine-guessed, and disappears once
they're curated.

The first guess is Jev's (`lib/jev_topics.mjs`; the rules it runs under are in
"Typed judgments from Jev" above). OpenReview exposes no venue description, so
the title and acronym are the whole signal, and the importer asks one yes/no
question per topic over them plus the host conference — its `full_name` from
`conferences.yml`, which is what lets "Learning from Corrections and
Interventions" at CoRL come out as robotics (0.93) rather than nothing. Each
topic's row in `data/topics.yml` carries a one-line `description` the question
quotes, because a label like "Efficiency" is too terse for a literal reader.
Code applies the policy: topics at or above `TOPIC_MIN` (0.6), strongest first,
at most five (what the schema allows); when none clears the bar, the single
best if it reaches `TOPIC_FLOOR` (0.5); `other` is never asked and is what gets
written when not even that does. `scripts/jev_topics_test.mjs` replays answers
recorded from the pinned model, so the thresholds are pinned against what it
actually says.

Those numbers were read off the whole corpus, not chosen (2026-09-19, all 944
entries judged with every probability kept). The bar was 0.5 and the cap three.
Between 0.5 and 0.6 sat one tag in six, and a sample of them was right about
half the time — "privacy" on a safe-world-models workshop, "time series" on a
challenge track — while a wrong tag costs more than a missing one, since it
files the workshop under a filter, a calendar feed and a subscriber's alerts
where it does not belong. The floor keeps the bar from creating `other`s: an
entry with nothing over 0.6 still takes its one best topic at even odds or
better. And the cap of three cut a real topic on 180 entries, because every
COLM workshop spends two on language and every CVPR one on vision before its
actual subject; at five it binds on 13.

**The vocabulary is tuned the same way, and cheaply, because Jev judges each
question on its own.** The same probability comes back for a topic asked alone,
among four, or among all of them, and a request bills about 350 input tokens
plus 125 a question. So a new topic, or a reworded description, is one question
asked over the corpus — two cents — and what it attracts can be read before it
is adopted. That is how the list went from 34 topics to 48, and how three
things that were wrong with it were found:

- *A conference's name read as a topic.* "Conference on Robot Learning" read as
  reinforcement learning: 36 of the 48 CoRL workshops whose titles never
  mention it were tagged with it, against 4 of 44 at ICRA. The description now
  says what does not count ("robot learning, imitation learning, agents or
  alignment in general… unless reinforcement learning is named"): 3 of 51 at
  CoRL, and every real RL workshop still above 0.9. "Math & reasoning" had the
  same fault with anything mathematical — Bayesian inference, optimal
  transport, "Mathematics of Modern Machine Learning" — and was fixed the same
  way, which is also why "Probabilistic methods" exists.
- *Subjects with nowhere to go.* Sixty entries cleared no topic at all, and
  they clustered: twenty affinity workshops (LatinX in AI, WiML, Muslims in
  ML), representation learning, probabilistic inference, human-AI interaction.
  Each cluster of at least five workshops across three series became a topic;
  twenty entries remain `other`, and they are genuinely one-offs.
- *One topic swallowing a conference.* "Computer vision" is true of all 278
  CVPR and ECCV entries and therefore distinguishes none of them, so vision
  gained the subjects people actually browse by: 3D, video, people and faces,
  autonomous driving, creative work.

Three rules keep it that way (`data/topics.yml` states them where an editor
will see them). **A topic earns its place with three workshops** —
`lib/topic_usage.mjs`, counting the tracks of one workshop once; fewer than
that is one series' private label, and belongs in a wider topic's description,
which is how "Graphs" (two workshops, once the titles were actually read)
became "Graphs & geometry" (twelve). `validate.mjs` warns and never fails,
because the count moves with ordinary edits and a contributor whose correction
takes a topic from three to two has done nothing wrong. **An id is forever**: it
is in `/feeds/topic-<id>.ics` URLs and in subscribers' saved choices. **A label
is in shared filter links** (`?topic=<label>`), so it is renamed only when the
old name has become wrong; three were ("Graphs & geometry", "Climate &
environment", "Speech, audio & signals"), and a link carrying an old one
filters to nothing rather than breaking.

The keyword table (`guessTopics`) is the fallback, and still the whole answer on
a fork: it regex-matches the title + acronym against a broad pattern table
(mapping only to `data/topics.yml` ids) and keeps up to three hits, falling back
to `['other']` when nothing matches. It runs whenever Jev has no answer — no
key, an outage, or no topic over the bar. Because the title is the only signal,
the patterns are intentionally generous (e.g. "manipulation"/"humanoid" →
robotics, "visual"/"camera"/"perception" → vision); `scripts/topics_guess_test.mjs`
locks in the tricky cases. Measured on the corpus it is why the model is here:
the table alone sent 157 of 944 entries to `other`, and an `other`-only entry
matches no topic-filtered alerts subscription at all. The table covers the
whole vocabulary — a topic it cannot produce is one no fork, and no run during
an outage, could ever assign — and the test checks that in both directions.

**The fallback heals.** "Jev has no answer" is two different facts, and an
import records which (`topicsForImport`). Asked, and nothing cleared the bar:
the table's guess is the considered answer and the entry carries the plain
auto-suggested note. Could not be asked at all — no key, an outage, an empty
balance: the note gains a second sentence, "They are a keyword match on the
title." (`KEYWORD_TOPICS_NOTE`), which is the entry's own record that a judgment
is still owed. The weekly discovery job ends its crawl with
`retag_topics.mjs --pending`, which re-asks exactly the entries carrying that
sentence and takes it off once Jev has answered — whatever it answered, the same
topics included. Before this a keyword-tagged entry was indistinguishable from
a judged one, so a Sunday with a dead key left its imports on the table's tags
for good: the job green, the "Jev did not answer" issue opened and later closed
by a healthy run, and nothing ever revisited what that Sunday imported. Now the
cost of a bad week is a week. An extra sentence rather than a second note, so
everything that reads the auto note — the edit form, the Markdown export, the
search index's ignore rule — treats the entry as machine-tagged with no change;
a person choosing the topics clears both sentences. It stays true on a fork,
where no judgment is coming. When Jev is still not there the sweep stops after
one unanswered batch rather than spending the retry budget under the
`data-write` lock, and it can never cost the run its other findings.

The "Jev did not answer" issue names them. It used to say a key or a balance
needed looking at and nothing about which workshops were living on the keyword
table's tags meanwhile, which is the question a maintainer has when it
arrives. `scripts/waiting_topics.mjs` lists the entries still carrying the
sentence — from the working tree, so after the sweep — and both workflows that
write the issue quote it just before they do, because whichever runs last
replaces the body and a list only discovery knew about would vanish the first
time the series audit met the same dead key. It is a list to read, not a queue
to work: the issue says nothing needs doing per workshop, and "nobody is
waiting" is stated rather than left blank. `waiting_topics_test.mjs` runs the
issue step of both workflows for real — the JavaScript in the YAML, against a
mock client — since that is where this would silently break. One case stays
quiet by design: with no key at all nothing is asked, so nothing fails and no
issue opens. That is what keeps a fork silent, and it means a secret deleted
from this repo would be too; the entries are still marked, and still heal when
a key returns.

Both guesses can be re-run over already-imported entries with
`scripts/retag_topics.mjs`, which by default re-tags **only** entries still
tagged `['other']` with the auto-suggested note. `--all` widens it to every
entry carrying that note and re-derives each as a fresh import would — Jev's
list, the table's when Jev answers and nothing fits — because a vocabulary or
threshold change is a rule change, and a rule is applied to the whole corpus or
it is not a rule. It was first run on 2026-09-19, when the paper matcher was
found skipping four CoRL workshops the keyword table had never tagged
`robotics` and 933 of 944 entries still carried that table's tags: 746 entries
changed, `other` fell from 53 to 20, and on a sample of twelve published papers
scored against all 31 open calls the matcher's topic gate went from skipping a
good-or-strong call on three of them — the best match, once — to skipping
none. Two guards make it
safe to run unattended. An entry Jev cannot be asked about is left exactly as
it is (`retagDecision()`), so an outage or a missing key never trades a judged
list for a keyword guess — without a key `--all` writes nothing. And a
human-curated topic set is never overwritten, which takes two halves: the
sweep keys on the auto-suggested sentence even when a later job has appended to
it ("… edits welcome. Website removed on review — …", 28 entries), and the
edit form takes that sentence out the moment a person changes the topics,
keeping whatever followed it (`hasAutoTopicsNote` / `withoutAutoTopicsNote`).

## The sitemap dates each page from git, not from the build

`<lastmod>` is a claim to a crawler, and it can be wrong in two directions.

Stamping every URL with the build time is the obvious approach and the worse
one: this site rebuilds itself daily, so it would assert that ~900 pages change
every night. A crawler that keeps refetching pages it finds unchanged learns to
discount the field, and then it is worth nothing on the day a page really does
change.

Deriving the date from what the YAML records about itself — `added`, and the
`recorded` stamps in `deadline_history` — is honest but half-blind. It cannot see
a name being corrected, a website finally being filled in, or a paper list being
refetched, so a page that genuinely changed keeps advertising a months-old date
and never gets recrawled.

Git already knows. `lastDataChange()` in `lib/workshops.mjs` runs one `git log`
over the two directories that feed a workshop page — its own YAML and the
accepted-paper cache it renders — and takes the newest commit touching either.
That is ~70ms for the whole corpus. Only the pages that genuinely track the whole
dataset (home, the hubs, about) carry the build date, because for them it is true.

The fallback matters as much as the mechanism: with no git history the function
returns the in-YAML dates rather than failing the build, so a tarball export or a
shallow checkout still produces a sitemap. That fallback is silent, which is
precisely why `deploy.yml` sets `fetch-depth: 0` — a depth-1 checkout would date
every page to the same single commit and look entirely plausible.
`scripts/sitemap_lastmod_test.mjs` pins the properties rather than the dates:
every page dated, nothing in the future, never older than the YAML's own stamps,
and — the one that catches both failure modes — the dates must spread across many
days rather than collapsing onto one.

## Discoverability: structured data, conference hubs, and llms.txt

The dataset is the point of the site, so several build-time outputs exist purely
to make it findable and citable — by search engines and by AI assistants — with
no added runtime cost.

**Conference hub and conference-year pages.** `/conference/<id>/`
(`site/src/pages/conference/[conf].astro`) is a static page per conference, and
`/conference/<id>/<year>/` (`[conf]/[year].astro`) one per conference edition.
Within a year the listing is ordered by status — open calls first, then
deadline-unknown, then past, with the soonest deadline breaking ties — and both
pages render it through one component, `ConferenceWorkshopList.astro`, so they
cannot drift. The split exists because of what search actually asks for: the
queries this site is shown for are overwhelmingly conference-plus-year ("iclr
2026 workshops", "neurips 2025 workshops"), and one hub spanning three years
ranked on page four for all of them — its title could not say the year, and its
list was three times longer than the answer. So the year page's title says
exactly that query, and the hub lists only its latest year in full (plus any
earlier year that still has an open call), summarising the others with a link,
so no two pages publish the same list and compete. Since the editions sync, a
year page whose edition has main-conference facts is titled "<conf> <year>
Deadline, Dates & Workshops" and exists before any workshop is known, and a hub
with an acceptance-rate history is titled "<conf> Workshops, Deadlines &
Acceptance Rate" (see "Main-conference deadlines, dates and acceptance
rates"). Each carries a data-driven
FAQ and a `BreadcrumbList`; every workshop page's breadcrumb and "All <conf>
<year> workshops" link point at its year page, so each year page has hundreds
of incoming links from the day it exists. `getStaticPaths` iterates
`conferences` (and, for year pages, the years present in the data), so a new
conference or year gets its pages with no further edits. (Astro quirk:
`getStaticPaths` runs in an isolated scope and can't see module-level helpers,
so the status-rank comparator is defined inside it, in each file.)

**One count of workshops.** Every page that says how many workshops there are —
the year page's intro, statline, list heading, description and FAQ, the hub's
intro, statline, per-year lines and FAQ, the `/conference/` table, the homepage
and About statlines and `llms.txt` — reads one rule, `countWorkshops()` in
`lib/workshop_counts.mjs`, through `countsFor` / `countsForConference` /
`totalCounts` in `site/src/lib/data.ts`. An entry is not a workshop in two
ways, and the pages used to print entries: a workshop that publishes each
submission track as its own OpenReview venue is several entries (its
`relatedTracks`, above), and counts once; and an event the maintainer
acknowledged as running but absent from the conference's official list
(`ackedOffList()`, the same predicate the official-list check reads) is an
"other event", listed and counted apart, never a workshop. Status is read per
group: not running only when no track runs. The reason is what gets quoted.
On 2026-12-08 AI assistants answered "NeurIPS 2026 has 127 workshops" (the
year page's running entries) against the conference's own 102, and took the
`/conference/` table's all-years 248, printed in the NeurIPS 2026 row, for
that year's count (the row now counts its own edition); by the rule the year page
says 103 workshops and 12 other events, and a hub says its total per year
("219 … (103 in 2026, 61 in 2025, 55 in 2024)") so a sum over years is never
read as one. Entry counts stay where entries are meant: the board's open-call
and deadline-TBA buckets count calls (each track has its own), the week's
changes feed counts the rows it lists, `/api/workshops.json`'s `count` is its
number of records, and the Pagefind sanity check counts pages.
`scripts/workshop_counts_test.mjs` pins the rule (each fixture checked to fail
with its rule removed) and fails if any page under `site/src` prints a
`.length` as a number of workshops or editions — 16 sites did before the rule.
It runs in `pr-build-check.yml`, which every push runs, because a page edit
alone never triggers `validate.yml`.

**Structured data (JSON-LD).** Pages emit schema.org metadata through a named
`head` slot in `Base.astro`: each workshop page carries a `BreadcrumbList` and,
when it can be complete, an `Event` (with its conference as `superEvent`); each
hub carries a `FAQPage` plus a `BreadcrumbList`; the homepage carries a `Dataset`
pointing at the `/api/workshops.json` download. This targets machine extraction
and Google Dataset Search, not visual rich results — Google retired FAQ rich
results in 2026, and the markup earns its keep through AI extraction and Dataset
eligibility. The visible HTML stays the source of truth for what a reader (or
model) actually sees.

The `Event` is conditional because Google's validator requires both a
`startDate` and a `location` and reports every Event lacking either as an
error — which, when the markup was emitted unconditionally, meant 938 flagged
pages (1,876 items: the nested `superEvent` is an Event too) burying anything
real in the Search Console report. Invalid markup is ignored rather than
penalised, so the fix is hygiene, but hygiene worth having. The two facts come
straight from the entry — the raw `workshop_date` (never the derived fallbacks)
and `locationLabel`, exactly as the page's own "Location" row shows it; nothing
is inferred from sibling workshops, because structured data must describe what
the page visibly says. Both fields are still sparse (`location` arrives with
the OpenReview crawl; `workshop_date` is hand-entered), so today few pages
carry an Event. Each gains it the moment its entry has both, with no code
change.

**Internal links between workshop pages.** Every workshop page ends with a
"More {conference} {year} workshops" list, six at most, chosen by two rules.
Its neighbours on either side in the hub's own ordering are always in, so
every page in a conference-year of three or more is linked from at least two
others, guaranteed rather than hoped. The remaining slots go to the siblings
that share the most topics with it (the catch-all `other` does not count),
ties broken by distinctive words the two names share ("embodied",
"reasoning"; stopwords, the conference name and the track label excluded),
then by hub order so the more urgent of two equally related workshops comes
first; one row per workshop, so sibling tracks do not fill the list with
near-duplicates. The list is *shown* in that relevance order, ring neighbours
included, and each row carries the workshop's short label and its full name.
Before this, over half of all workshop pages had exactly one incoming link,
the hub, and the pages Google had discovered but never crawled were
overwhelmingly those; a page linked from one place looks like a leaf. The
list is `data-pagefind-ignore`, so a search for a workshop's name still
returns only its own page. Not-running editions are never suggested as
neighbours.

**Index hygiene.** `site/src/lib/seo.mjs` is one list of pages that exist for a
visitor mid-workflow rather than for a searcher — the `/alerts/` state pages
and the browser-local `/saved/`. `Base.astro` gives each a
`<meta name="robots" content="noindex,follow">` (and no canonical) and
`astro.config.mjs` keeps the same URLs out of the sitemap, so the two signals
can never disagree. `/alerts/` itself stays indexable: it is the feature's
landing page. Old URLs are handled by Astro's `redirects` — instant
meta-refresh stubs, since GitHub Pages cannot send a 301, which Google treats as
permanent — and the map includes every slug a merged duplicate once had,
derived from `merged_venue_ids` (`mergedSlugRedirects()` in
`lib/workshops.mjs`), so a merge never strands a URL. The same map is published
as `moved_slugs` in `/api/workshops.json`, so a saved star follows a merge the
way a bookmark does (see "A saved slug that leaves the dataset"). Titles and descriptions
drop the " · AI Workshop Tracker" suffix on hubs as they already did on
workshop pages (it pushed the searched-for words past what a result shows),
and sibling tracks of one workshop carry their track label in the description
so no two pages publish the same one. `scripts/slug_redirects_test.mjs` pins
the redirect derivation and the short-name rules.

**`llms.txt`.** `/llms.txt` (`site/src/pages/llms.txt.ts`, a static endpoint like
`rss.xml.ts`) is the [llms.txt](https://llmstxt.org/) summary: what the site is,
its quick facts (below), where the machine-readable JSON API and RSS feed live,
the URL patterns for hubs and workshop pages, and the conferences covered. Its
conference list, full names, ids, and counts are all derived from the data at
build time, so it never drifts.

**What the site says about itself.** About opens with "AI Workshop Tracker in
brief", ten-odd questions and answers that llms.txt repeats word for word and
About marks up as `FAQPage`, all built by `siteFacts()` in
`site/src/lib/facts.mjs`. In the 2026-12-08 baseline, assistants asked what the
site is filled the gaps themselves — one counted ACL among the conferences
covered, others quoted a stale "650+" from an outside page, none knew how often
anything updates. So each answer opens with the answer and names AI Workshop
Tracker in its first sentence (the sentence that gets quoted, so it must make
sense alone); every number comes from the build (counts by the one counting
rule above); the "does not track" list is a short list of conferences people
ask about, filtered against `conferences.yml` so one added later drops out of
it by itself; the calendar and alerts answers follow `CALENDAR_ENABLED` and
`PUBLIC_ALERTS_API`; and each update cadence comes from `CADENCE`, one row per
workflow. `scripts/site_facts_test.mjs` checks those rows against the
workflows' cron schedules, so changing a schedule names the sentence to change
with it, and pins the other rules (each check confirmed to fail with its rule
removed). It runs in `pr-build-check.yml`, beside the `/tools/` registry check,
because `validate.yml` never runs for a change under `site/`.

**"Browse by conference" footer.** `Base.astro` links to every hub from the
sitewide footer (iterating `conferences`), giving the hubs an internal link from
every page — the cheapest form of crawl discovery — and readers a quick switcher.

All of this is data-driven from `data/conferences.yml` plus the workshop data, so
a conference added per `skills/add-conference/` automatically gets its hub page,
footer link, breadcrumbs, and entries in the `Dataset` keywords and `llms.txt` on
the next build. Because statuses are derived at build time (above), the daily
rebuild keeps every derived value current.

## Free tools (`/tools/`)

Seventeen single-purpose pages under `/tools/`, each built for one search
query a researcher types while writing a paper: a DOI finder; BibTeX from a
DOI, an RIS file, an ISBN, a PubMed NBIB file or a URL (and a generator that
takes any of them); the four reference styles (APA 7, MLA 9, IEEE, ACM);
LaTeX to PNG and to SVG; Markdown to LaTeX; a spreadsheet to a LaTeX table;
a LaTeX word count; and an AoE time page. They exist for search traffic. The
tracker's own queries ("neurips workshops", "iclr 2026 workshops") are
seasonal and small; these are year-round, and each page is a box that does
the thing the query asks for, which is what ranks for a tool-shaped query.

**Which tools, and why these.** Every page is a keyword with measured demand
(Semrush, September 2026: "doi finder" 2.4K US and 13.8K global searches a
month at difficulty 34; "ris to bibtex" 720 / 3.6K at difficulty 8; "aoe
time" 1.9K / 6.7K at 34; "latex to png" 720 / 3.0K at 15; "markdown to latex"
480 / 3.2K at 17), low difficulty, a job done while writing a paper, and no
need for a server, an LLM or a paid API. That last rule is the site's own:
the tools run entirely in the browser, so they add nothing to host, patch or
pay for, and the static build is untouched. Larger keywords were skipped on
purpose: "citation generator" and "bibliography generator" belong to the
citation sites, "latex table generator" to tablesgenerator.com, "latex
equation editor" to codecogs, and "token counter" is off the site's subject.
The full research is in the session notes, not here; what matters for the
code is the rule.

**One registry, one frame.** `site/src/lib/tools.mjs` holds every page's
copy: slug, keyword, `<title>`, meta description, H1, lede, the three
sections under the tool (how to use it, why you would, a FAQ) and its
related tools. `ToolPage.astro` renders that around the tool markup, and
emits the FAQ twice: visibly, and as `FAQPage` JSON-LD, beside a
`BreadcrumbList` and a `WebApplication` (free, browser-only). The rules the
pages live by, which is the brief they were built to: the keyword is in the
title, the description and the H1; no em dashes in the copy; a FAQ of real
questions; light theme by default. `scripts/tools_registry_test.mjs` checks
all of it, plus that every registry entry has a page and every page an
entry, and runs in `pr-build-check.yml` before the build.

**The index is one card per tool, one line each.** `/tools/` once showed
each page's lede on its card: two sentences, eleven of the seventeen
starting "Paste ... and get ...", so the page read as one card repeated.
Each entry now also has a `blurb`, one line in the shape "what you give it.
what you get.", capped at ten words by the registry test, and each card
carries the tool's icon: an SVG at `site/src/assets/tools/<slug>.svg`,
inlined at build time by `lib/icons.mjs` so it paints in `currentColor` and
follows the dark toggle (an `<img>` would stay the light theme's green on
the dark tile). The files are committed exactly as exported and the
transform is a rule, so a regenerated set drops in unchanged: the darkest
fill becomes the accent, any paler fill the accent at 40%, and the `<title>`
and the fixed size go. Keyed by slug rather than by a registry field, so
the registry test can insist on one icon per tool and one tool per icon,
and that no fixed colour survives the transform. (Before the icons, the
tile was text naming what you paste, `DOI`, `.bib`, `math`, which did the
same job of telling nine BibTeX cards apart at a glance.) The lede stays
the page's opening paragraph. Rows of chips (one row "Get BibTeX from DOI ·
RIS · ISBN ...") were tried in between and rejected: they demoted the
most-searched tools to the smallest element on the page and left two bars
of white space. `ui_test.mjs` checks every tool is linked exactly once and
every card shows its icon (decorative to a screen reader, in the tile's
colour) and its blurb. The tool pages themselves are untouched: the index
is a list, the pages rank.

**Light by default, toggle still wins.** `Base.astro` takes a `theme` prop,
which the tool pages set to `light`. A tool is landed on from a search
result and used for half a minute; a dark page there reads as the wrong
site. The inline theme script still applies a choice stored by the header
toggle, so a visitor who chose dark gets dark everywhere. (`ui_test.mjs`
pins both directions.)

**Pure libraries, tested under node.** The logic lives in `lib/`, plain ESM
with no DOM, and the pages' scripts under `site/src/scripts/tools/` are thin
wiring around it:

- `citations.mjs`: the one reference model (a `Ref`), LaTeX to Unicode and
  back, name parsing, BibTeX writing with a derived key
  (`vaswani2017attention`) and capital-protecting braces, and the four
  formatters. Not a CSL engine on purpose: a CSL processor is a large
  dependency, and four styles over the entry types researchers cite is a
  few hundred lines that are pinned line by line.
- `bibtex_parse.mjs`, `ris.mjs`, `nbib.mjs`, `csl.mjs`: readers into that
  model from pasted BibTeX (braces, quotes, `#`, `@string`), RIS and NBIB
  exports, and the JSON the registries return (CSL-JSON from doi.org,
  Crossref work items, DataCite, Open Library, Google Books, PubMed
  esummary, and this site's own workshop-paper index).
- `identifiers.mjs`: what was pasted (DOI, arXiv id or link, ISBN with its
  checksum, PubMed id, OpenReview link, URL, or free text), in one place so
  "DOI to BibTeX" and "URL to BibTeX" cannot disagree about what a DOI is.
- `tex.mjs`, `csv2tex.mjs`, `md2tex.mjs`, `texcount.mjs`: the one LaTeX
  escaping rule, the table converter (delimiter detection, RFC 4180
  quoting, numeric columns right-aligned), the Markdown converter, and a
  TeXcount-style word counter (text, headers, captions and footnotes
  separately; math and floats as items; comments, commands, the preamble
  and the bibliography left out). Pandoc and TeXcount cannot run in a
  browser page; these are the parts of them people actually reach for.

`scripts/citations_test.mjs`, `scripts/reference_parsers_test.mjs` and
`scripts/latex_tools_test.mjs` pin them and run in `validate.yml`.

**Fetching happens in the browser, from the registries themselves.** Nothing
is proxied through this site and nothing is stored. Which endpoints a page
can call was verified before it was built, because CORS decides it:
doi.org content negotiation (`Accept: application/vnd.citationstyles.csl+json`)
is answered by Crossref and DataCite with CORS headers, so one code path
resolves journals, proceedings, books and arXiv (every arXiv paper has a
DataCite DOI, `10.48550/arXiv.<id>`); `api.crossref.org` and
`api.datacite.org` (the finder's search), Open Library, Google Books and
NCBI's esummary all allow browser calls. arXiv's own API and the OpenReview
API do not, which is why arXiv goes through DataCite and why OpenReview links
are looked up in `/api/openreview-papers.json`: the tracker's own index of
workshop papers by forum id, generated at build time from the committed
caches, fetched only when an OpenReview link is pasted. That lookup is the
one thing no registry can do: cite a workshop paper with the workshop's full
name, conference and year as the booktitle. `site/src/scripts/tools/refs.js`
is the only file that fetches.

**MathJax is vendored at build time.** The two LaTeX image pages need a TeX
engine in the browser; MathJax's `tex-svg` bundle is a 2 MB classic script
that configures itself from `window.MathJax`, so it is served as a plain
`<script>` on those two pages only, not bundled into any other page's
JavaScript. `site/vendor.mjs` copies it (and the extensions it autoloads)
out of `node_modules` into `public/vendor/` before every `astro dev` and
`astro build` (the `predev` / `prebuild` scripts); the directory is
gitignored, so the repo carries no third-party artefact and the version is
whatever `site/package.json` pins. Output uses `fontCache: 'local'`, so each
SVG embeds the glyph paths it uses and is self-contained; the PNG is the
same SVG drawn onto a canvas at the chosen scale. MathJax paints with
`currentColor`, so the exporter sets the picked colour as a `color`
attribute on the root `<svg>`: a standalone file then has its own default
(the browser's rasteriser honours it for the PNG) while an inline copy still
follows a CSS `color` rule, as the SVG page's FAQ promises. Without it every
saved file was black whatever the picker showed, because the preview's
colour came from the page container. In the preview itself the size and
colour are set on the rendered equation's container, never on the preview
box: the box outlives every render, an inline style on it beats the
placeholder's class rule, and so "Type some LaTeX above." once came back in
the last equation's 24 px and picked colour after the box was emptied.
Emptying the box is the resting state and puts the page back as it arrived,
status line included; `ui_test.mjs` pins that for every tool that converts
as you type. A render is numbered and gives up after each await if a newer
one has started: the renderer arrives on first use, so on a cold page the
first render waits for the bundle, the box can be emptied in that time, and
the equation for text no longer in the box used to land on top of the
placeholder; `ui_test.mjs` holds the bundle back to pin it. A failed
download is forgotten, not cached: the load's promise was kept whatever its
outcome, so one refused fetch (a flaky connection, an ad blocker) left every
later keystroke failing at once until a reload; the next use now appends a
fresh script, and a bundle that loaded but never produced the API is
forgotten the same way. `ui_test.mjs` refuses the bundle for one expression,
serves it empty for the next, and lets the third through. The bundle is
configured
with `enableAssistiveMml: false`: MathJax otherwise attaches a hidden MathML
copy of each equation for screen readers and hides it with a stylesheet that
only a full typeset run injects, so on these convert-only pages the copy
rendered natively under the SVG and the preview showed every equation twice.

**Downloads and the clipboard.** A generated file is saved through a one-off
`<a download>` pointing at a blob URL (`download()` in `ui.js`). Base.astro's
link handler exempts download links (see "External links open a new tab"),
because a blob URL has no host and the handler once sent it to a new tab,
where the browser showed the equation as a page. The LaTeX pages also copy
the PNG to the clipboard as an image (`copyImage()`): the `ClipboardItem` is
built from the still-rendering promise, since Safari only allows a clipboard
write inside the click that asked for it and the canvas has not finished by
then. SVG has no such path — no browser accepts `image/svg+xml` on the
clipboard — so the SVG page copies the markup, which vector editors paste as
graphics, and its FAQ says so. `ui_test.mjs` checks both downloads by
filename and the clipboard copy.

**What they deliberately do not do**, and say so in their FAQs: no tool
calls an LLM; the word counter does not follow `\input`; the URL tool
cannot read another site's page metadata (a browser page cannot), so a plain
web page gets an `@misc` with the fields to fill; the finder's first result
is not assumed correct. The pages are not in the site search (Pagefind
indexes only `[data-pf-ws]` roots), and their sitemap `lastmod` is the build
date like the other corpus-wide pages.

**Measuring.** GoatCounter counts pageviews on `/tools/<slug>/` like any
page; each tool additionally sends one `tools/<slug>/used` event the first
time it produces output on a page load (`used()` in `ui.js`, a no-op when
analytics is off). Pageviews say which tools are found; the event says
which are used. Search traffic for a new page takes months to arrive; judge
the set on Search Console and those two numbers, not on the first weeks.

## The UI behavior suite runs on every PR and every push to main

`scripts/ui_test.mjs` is a headless-browser suite that locks the homepage's
runtime behavior — the dual-index search and its merge-immune counts, the
deterministic result order, the external-vs-internal link rule, the back/forward
restore, and the deploy-staleness heal. It runs in `pr-build-check.yml`, which
already builds the site with the production environment.

Its ordering checks need open calls, and which workshops have one is a fact
about the calendar, not the code. So the suite never names one: the conference
it browses and the keyword it sorts are picked from the build's
`/api/workshops.json` at run time (`scripts/ui_examples.mjs`, pinned by
`ui_examples_test.mjs`). It used to name IROS, and when IROS 2026's last call
closed on 2026-09-26 three checks failed on every run with nothing broken. When
the corpus has nothing to show (off-season), the checks that need open calls are
skipped with a named warning, not failed.

That last clause used to read "so the suite drives the artefact that would
actually ship", and it was not true. `pr-build-check.yml` builds twice, and this
suite drives the *fork* build, where `PUBLIC_ALERTS_API` is empty — and
`Base.astro` emits the alerts scripts only when it is set. So every script that
reaches aiworkshoptracker.com but not a fork is, to `ui_test.mjs`, simply absent:
it can assert whatever it likes about them and pass, because the code that could
break them was never in the artefact it drove.

That is how a blanket `if (location.hash)` in `alerts-session.js` — a `<head>`
script on every page — wiped `#p-<paper>` and `#papers` for twelve days
(`527c480` → `942dd16`), silently sending every paper deep link and every link a
subscriber had been mailed to the top of the page instead of the row. This suite
has asserted `:target` highlighting the whole time and stayed green throughout.
Nobody noticed until a reader clicked one.

`scripts/shipped_ui_test.mjs` closes that hole. It runs against the second,
alerts-configured build, and its remit is exactly the shape of bug that hid
there: anything a `<head>` script on every page could break, and anything whose
only failure mode is the presence of the alerts scripts. Whenever behaviour
depends on a script the fork build does not carry, the assertion belongs there
and not here.

It runs on pushes as well as pull requests. A PR-only trigger was a real hole
rather than a theoretical one: work lands on this repo by pushing straight to
`main`, so a push touching only `site/**` got `validate.mjs` and a build, and not
one assertion about the page it published.

This was a documented gap for a long time, and worth being explicit about why it
mattered here specifically. Data and content changes cannot reach the code these
tests guard, and `validate.yml` already covers those — so adding workshops or
papers was never the risk. The exposure was a **hand-edit to the search / link /
back-nav code that still compiles**: `deploy.yml` only builds, so a behavior
regression would build and ship with nothing flagging it. Given that most changes
to this repo arrive as sweeping edits made across sessions rather than as small
reviewed diffs, that was the single largest unguarded surface in the project.

**Cost.** A Chromium download (~150 MB) cached on `~/.cache/ms-playwright` and
keyed by the Playwright version, so it is fetched once per upgrade and takes
seconds thereafter; the OS libraries are not cacheable, so they are installed
either way. Plus a preview server for the life of the job. Call it two to three
minutes of PR latency. The repo is public, so Actions minutes are free.

**If it goes red, read this first.** A browser suite is the one test category
that fails for timing reasons as well as real ones, and a flaky required check
teaches you to ignore CI — which is worse than not having the check. Two known
shapes, neither of which is a regression:

- **The server was not ready.** The job waits up to 60s for `:4321` to answer and
  prints the preview log on failure. If that log shows a slow start rather than a
  crash, lengthen the wait.
- **Pagefind's parallel chunk fetches stalled.** The engine fetches many index
  chunks at once, and a server that cannot serve them concurrently produces
  intermittent timeouts deep in the suite rather than a clean failure. `astro
  preview` handles this; a single-threaded `python -m http.server` does not, so
  if the server is ever swapped it has to be a threaded one. (`astro preview`
  once double-gzipped the already-gzipped chunks — "invalid gzip data" — but that
  no longer reproduces.)

The fix for either is a retry on the suite step or a longer wait. Deleting the
step, or loosening an assertion to make red go green, gives back exactly the
coverage this section spent so long arguing for.

Run it locally the same way CI does: `npm run build --prefix site`, then
`npm run preview --prefix site` in one shell and
`node scripts/ui_test.mjs http://localhost:4321` in another.
