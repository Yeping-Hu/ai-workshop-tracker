/**
 * What AI Workshop Tracker says about itself: the question-and-answer list the
 * About page shows (and marks up as FAQPage) and llms.txt repeats, built from
 * one function so the two cannot disagree.
 *
 * Why it exists. In the 2026-12-08 baseline, AI assistants asked "what is AI
 * Workshop Tracker?" filled the gaps themselves: one counted ACL among the
 * conferences covered, others quoted a stale "650+" from elsewhere, and none
 * could say how often the data changes. An assistant quotes what a page states
 * plainly, so each answer here
 *   - opens with the answer, and names AI Workshop Tracker rather than "this
 *     site", so it still makes sense quoted on its own;
 *   - takes every number from the build (counts by the one counting rule,
 *     lib/workshop_counts.mjs), never from prose that drifts;
 *   - says what is NOT covered, from a list checked against conferences.yml so
 *     a conference added later drops out of it by itself;
 *   - states each update cadence from CADENCE, which scripts/site_facts_test.mjs
 *     checks against the workflows' cron schedules.
 *
 * Plain .mjs, like tools.mjs, so the test can import it without a build.
 */

/** Who maintains the project: the name llms.txt's suggested attribution gives. */
export const MAINTAINER = 'Yeping Hu';
export const BRAND = 'AI Workshop Tracker';

/**
 * Conferences people ask about alongside the covered ones, that the tracker
 * does not cover. Filtered against the covered list at build time, so adding
 * one of them to data/conferences.yml removes it here with no edit.
 */
export const OFTEN_ASKED_NOT_COVERED = ['AAAI', 'ACL', 'EMNLP', 'ICCV', 'IJCAI', 'KDD'];

/**
 * The schedules the cadence answer states, one per workflow. `every` is
 * checked against that workflow's cron by scripts/site_facts_test.mjs: change
 * a schedule and the test says which sentence to change with it.
 */
export const CADENCE = [
  { workflow: 'deploy.yml', every: 'day', what: 'the site is rebuilt' },
  { workflow: 'recheck-imminent.yml', every: 'day', what: 'deadlines about to close are re-checked for extensions' },
  { workflow: 'sync-editions.yml', every: 'day', what: 'main-conference deadlines and dates are synced from ccfddl and ai-deadlines' },
  { workflow: 'discover.yml', every: 'week', what: 'new workshops are discovered on OpenReview' },
  { workflow: 'official-list-check.yml', every: 'week', what: "the workshops are checked against each conference's official list" },
  { workflow: 'openreview-refresh.yml', every: 'month', what: 'accepted-paper lists are refreshed from OpenReview' },
];

const num = (n) => Number(n).toLocaleString('en-US');
/** "a, b and c" */
const and = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs.join(''));
/** "a, b or c" */
const or = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : xs.join(''));

/** The often-asked conferences that are not in `conferences`, by name or id. */
export function notCovered(conferences) {
  const have = new Set(conferences.flatMap((c) => [String(c.name ?? '').toLowerCase(), String(c.id ?? '').toLowerCase()]));
  return OFTEN_ASKED_NOT_COVERED.filter((n) => !have.has(n.toLowerCase()));
}

/**
 * @param siteHost       'aiworkshoptracker.com'
 * @param conferences    data/conferences.yml rows ({id, name})
 * @param editionCounts  countByEdition() rows ({conference, year, workshops})
 * @param paperCount     accepted papers listed across the site
 * @param alertsOn       whether this build has email alerts (PUBLIC_ALERTS_API)
 * @param calendarOn     CALENDAR_ENABLED
 * @returns {{q: string, a: string}[]}
 */
export function siteFacts({ siteHost, conferences, editionCounts, paperCount, alertsOn, calendarOn }) {
  const names = conferences.map((c) => String(c.name)).sort((a, b) => a.localeCompare(b));
  const byYear = new Map();
  for (const r of editionCounts) byYear.set(r.year, (byYear.get(r.year) ?? 0) + r.workshops);
  const years = [...byYear.keys()].filter((y) => byYear.get(y) > 0).sort((a, b) => a - b);
  const total = years.reduce((n, y) => n + byYear.get(y), 0);
  const firstYear = years[0];
  const missing = notCovered(conferences);
  const cadence = (every) => CADENCE.filter((c) => c.every === every && c.workflow !== 'deploy.yml').map((c) => c.what);

  const facts = [
    {
      q: `What is ${BRAND}?`,
      a:
        `${BRAND} (${siteHost}) is a free website that lists the workshops of ${names.length} AI, machine learning, computer vision, ` +
        `language modelling and robotics conferences — each workshop's call-for-papers deadline, dates, official website and ` +
        `accepted papers — in one searchable place. It tracks ${num(total)} workshop editions` +
        (firstYear ? ` from ${firstYear} on` : '') +
        ` and ${num(paperCount)} accepted papers, and is rebuilt every day.`,
    },
    {
      q: `Which conferences does ${BRAND} cover?`,
      a:
        `${BRAND} covers the workshops of ${names.length} conferences: ${and(names)}.` +
        (missing.length ? ` It does not track the workshops of ${or(missing)}.` : ''),
    },
    {
      q: `Which years does ${BRAND} cover?`,
      a: years.length
        ? `${BRAND} covers workshops from ${firstYear} on: ${and(years.map((y) => `${num(byYear.get(y))} in ${y}`))}. ` +
          `A workshop's separate submission tracks count once. Each conference's new workshops are added as it announces them, ` +
          `so the latest year keeps growing through the season.`
        : `${BRAND} has no workshops yet.`,
    },
    {
      q: `How is ${BRAND} different from conference deadline trackers such as aideadlin.es or ccfddl?`,
      a:
        `${BRAND} tracks the workshops; those trackers list main-conference paper deadlines. Each workshop sets its own ` +
        `call-for-papers deadline, separate from and usually later than the main conference's, and ${BRAND} lists those ` +
        `deadlines with countdowns, along with each workshop's dates, website and accepted papers. Main-conference deadlines are ` +
        `on its AI conference deadlines page too, synced daily from ccfddl and ai-deadlines.`,
    },
    {
      q: `Where does ${BRAND}'s data come from?`,
      a:
        `${BRAND} imports every workshop that uses OpenReview automatically, with its deadline and accepted papers, and checks ` +
        `them against the conference's official workshop list where one is on record. Workshops that run their own submission ` +
        `site come from their websites and from contributors, who add or fix an entry through a short form. Main-conference ` +
        `dates come from the community trackers ccfddl and ai-deadlines. Deadlines change, so confirm one on the workshop's ` +
        `official page before submitting.`,
    },
    {
      q: `How often is ${BRAND} updated?`,
      a:
        `${BRAND} is rebuilt every day. ` +
        [
          cadence('day').length ? `Every day, ${and(cadence('day'))}` : null,
          cadence('week').length ? `every week, ${and(cadence('week'))}` : null,
          cadence('month').length ? `every month, ${and(cadence('month'))}` : null,
        ]
          .filter(Boolean)
          .join('; ') +
        '.',
    },
    {
      q: `Does ${BRAND} list accepted workshop papers?`,
      a:
        `Yes: ${BRAND} lists ${num(paperCount)} accepted workshop papers, imported from OpenReview for the workshops that ` +
        `publish there. Each workshop's page lists its own, and the search on the homepage covers every paper title at once.`,
    },
    ...(alertsOn
      ? [
          {
            q: `Can ${BRAND} email me about workshop deadlines?`,
            a:
              `Yes, ${BRAND}'s email alerts are free: pick conferences and topics and you get a weekly digest every Monday of ` +
              `new workshops and deadline changes, plus, for workshops you save, a reminder 72 hours before the deadline and an ` +
              `alert whenever the deadline changes. Nothing is sent until you confirm by email, and unsubscribing deletes your record.`,
          },
        ]
      : []),
    {
      q: `Can I add ${BRAND} deadlines to my calendar?`,
      a: calendarOn
        ? `Yes: every ${BRAND} workshop page with a deadline has an "Add deadline to calendar (.ics)" link.`
        : `Not at the moment: ${BRAND}'s calendar (.ics) feeds are paused while imported dates are verified, because a wrong ` +
          `deadline in a calendar is worse than none. ` +
          (alertsOn
            ? `Email alerts, including a reminder 72 hours before a saved workshop's deadline, cover the gap meanwhile.`
            : `Saving a workshop keeps it, with its countdown, on your saved list meanwhile.`),
    },
    {
      q: `Is ${BRAND} free, and who runs it?`,
      a:
        `Yes, ${BRAND} is free, with no account and no ads. It is open source, with MIT-licensed code and a CC-BY-4.0 dataset ` +
        `on GitHub, maintained by ${MAINTAINER}; anyone can add or fix a workshop through a two-minute form.`,
    },
  ];
  return facts;
}
