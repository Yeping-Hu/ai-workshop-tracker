#!/usr/bin/env node
/**
 * One rule for "how many workshops" (lib/workshop_counts.mjs).
 *
 * The real-shaped fixtures are NeurIPS 2026 entries as loadWorkshops() resolves
 * them on 2026-12-09, cut down to the fields the rule reads: NeurReps' three
 * track entries, two acknowledged affinity events, a plain listed workshop and
 * one not running. The edge cases after them pin decisions the corpus has no
 * instance of yet (no group mixes statuses or acknowledgements today), so they
 * are written as rules, not records. Each was checked to FAIL with the rule
 * it pins removed.
 *
 * The last block is the call-site half: no page may print an entry count as a
 * number of workshops. It was checked to fail on the tree before the rule
 * landed (16 sites).
 *
 * Run: node scripts/workshop_counts_test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countWorkshops, countByEdition, sumCounts } from '../lib/workshop_counts.mjs';
import { ackedOffList, matchOfficialList } from '../lib/official_match.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `  (${detail})`}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const LIST = 'https://blog.neurips.cc/2026/08/10/announcing-the-neurips-2026-workshops/';
const OLD_LIST = 'https://blog.neurips.cc/2026/07/01/a-draft-list/';
const tracksOf = (slugs) => (slug) => slugs.filter((s) => s !== slug).map((s) => ({ slug: s }));
const NEURREPS = ['neurips-2026-neurreps-extended-abstracts', 'neurips-2026-neurreps-findings', 'neurips-2026-neurreps-proceedings'];
const neurrepsTracks = tracksOf(NEURREPS);
const entry = (slug, extra = {}) => ({ slug, conference: 'neurips', year: 2026, status: 'deadline_passed', relatedTracks: [], ...extra });

const REAL = [
  ...NEURREPS.map((s) => entry(s, { relatedTracks: neurrepsTracks(s) })),
  entry('neurips-2026-wiml', { review_ack: { official_list: LIST } }),
  entry('neurips-2026-queerinai', { review_ack: { official_list: LIST } }),
  entry('neurips-2026-wm-pai'),
  entry('neurips-2026-eiml', { status: 'not_running' }),
];

/* --------------------------------------------- the real-shaped edition ----- */
{
  const c = countWorkshops(REAL, { officialListUrl: LIST });
  check('three NeurReps track entries are one workshop', c.workshops === 2, JSON.stringify(c));
  check('the extra track entries are counted as such', c.trackEntries === 2, JSON.stringify(c));
  check('acknowledged affinity events are other events, not workshops', c.otherEvents === 2, JSON.stringify(c));
  check('a not-running edition is counted apart', c.notRunning === 1, JSON.stringify(c));
  const shuffled = [...REAL].reverse();
  check('the counts do not depend on entry order', same(countWorkshops(shuffled, { officialListUrl: LIST }), c));
}

/* --------------------------------------- acknowledgements are per list ----- */
{
  const stale = [entry('neurips-2026-wiml', { review_ack: { official_list: OLD_LIST } })];
  check('an acknowledgement against an older list does not make an other event',
    same(countWorkshops(stale, { officialListUrl: LIST }), { workshops: 1, otherEvents: 0, notRunning: 0, trackEntries: 0 }));
  const noList = [entry('neurips-2026-wiml', { review_ack: { official_list: LIST } })];
  check('with no official list on record, nothing is an other event',
    same(countWorkshops(noList, { officialListUrl: null }), { workshops: 1, otherEvents: 0, notRunning: 0, trackEntries: 0 }));
  check('a trailing slash or www. on either URL still matches',
    ackedOffList(entry('x', { review_ack: { official_list: LIST.replace('https://', 'https://www.').replace(/\/$/, '') } }), LIST));
  check('an entry with no acknowledgement is never acknowledged', !ackedOffList(entry('x'), LIST));
  check('a not-running entry is never an acknowledged event',
    !ackedOffList(entry('x', { status: 'not_running', review_ack: { official_list: LIST } }), LIST));
}

/* ------------------------------------------------ groups, not entries ----- */
{
  const pair = tracksOf(['w-main', 'w-challenge']);
  const mixedAck = [
    entry('w-main', { relatedTracks: pair('w-main') }),
    entry('w-challenge', { relatedTracks: pair('w-challenge'), review_ack: { official_list: LIST } }),
  ];
  check('a listed workshop whose challenge track is acknowledged is one workshop, no other event',
    same(countWorkshops(mixedAck, { officialListUrl: LIST }), { workshops: 1, otherEvents: 0, notRunning: 0, trackEntries: 0 }));

  const mixedStatus = [
    entry('w-main', { relatedTracks: pair('w-main') }),
    entry('w-challenge', { relatedTracks: pair('w-challenge'), status: 'not_running' }),
  ];
  check('a workshop with one track not running is a running workshop',
    same(countWorkshops(mixedStatus, { officialListUrl: LIST }), { workshops: 1, otherEvents: 0, notRunning: 0, trackEntries: 0 }));

  const allOff = mixedStatus.map((e) => ({ ...e, status: 'not_running' }));
  check('a workshop with every track not running is one not-running edition',
    same(countWorkshops(allOff, { officialListUrl: LIST }), { workshops: 0, otherEvents: 0, notRunning: 1, trackEntries: 0 }));

  // A chain: A lists B, B lists C, A does not list C. relatedTracks is symmetric
  // and complete today, but the group must not depend on which member is met first.
  const chain = [
    entry('c-a', { relatedTracks: [{ slug: 'c-b' }] }),
    entry('c-b', { relatedTracks: [{ slug: 'c-a' }, { slug: 'c-c' }] }),
    entry('c-c', { relatedTracks: [{ slug: 'c-b' }] }),
  ];
  check('a group is walked whole, whichever member comes first',
    countWorkshops(chain).workshops === 1 && countWorkshops([...chain].reverse()).workshops === 1);

  const outside = [entry('o-a', { relatedTracks: [{ slug: 'some-other-year-entry' }] })];
  check('a sibling outside the given entries is ignored', countWorkshops(outside).workshops === 1);
}

/* ---------------------------------------------- editions and totals ----- */
{
  const two = [...REAL, entry('neurips-2025-wiml', { year: 2025, review_ack: { official_list: LIST } })];
  const rows = countByEdition(two, [{ conference: 'neurips', year: 2026, workshop_list_url: LIST }]);
  const r2026 = rows.find((r) => r.year === 2026);
  const r2025 = rows.find((r) => r.year === 2025);
  check('each edition is read against its own list', r2026?.otherEvents === 2 && r2025?.otherEvents === 0 && r2025?.workshops === 1,
    JSON.stringify(rows));
  check('editions come newest first', rows[0]?.year === 2026);
  check('totals are the sum of the editions',
    same(sumCounts(rows), { workshops: 3, otherEvents: 2, notRunning: 1, trackEntries: 2 }), JSON.stringify(sumCounts(rows)));
}

/* -------------------------- the official-list check reads the same rule ----- */
{
  const m = matchOfficialList(REAL, [], { listUrl: LIST });
  const acked = REAL.filter((e) => ackedOffList(e, LIST)).map((e) => e.slug);
  check('matchOfficialList leaves exactly the acknowledged entries out of offList',
    acked.length === 2 && !m.offList.some((e) => acked.includes(e.slug)) && m.offList.length === 4,
    `offList ${m.offList.map((e) => e.slug).join(',')}`);
}

/* ------------------------- no page prints an entry count as workshops ----- */
{
  // `{list.length} workshops`, `${running.length} ${confName} workshop edition…`,
  // `workshops: mine.length` — every way the pages said it before the rule.
  // Two kinds of count are not a census and stay entry counts on purpose:
  // the board's buckets (open calls, upcoming, deadline TBA) count CALLS, and
  // each track has its own call and deadline; and the week's changes feed
  // counts the rows it lists.
  const PATTERNS = [
    /\$?\{\s*([A-Za-z_][\w.]*)\.length\s*\}[^\n`]{0,60}?\b(workshops?|editions?)\b/g,
    /\bworkshops\s*:\s*([A-Za-z_][\w.]*)\.length\b/g,
  ];
  const allowed = (file, name) =>
    /open|call|upcoming/i.test(name) || (file === 'site/src/pages/changes.astro' && name === 'added');
  const offenders = [];
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.(astro|ts|mjs|js)$/.test(f.name)) {
        const file = path.relative(ROOT, p).split(path.sep).join('/');
        const lines = fs.readFileSync(p, 'utf8').split('\n');
        lines.forEach((line, i) => {
          for (const re of PATTERNS) {
            for (const m of line.matchAll(re)) {
              if (!allowed(file, m[1])) offenders.push(`${file}:${i + 1} (${m[1]}.length)`);
            }
          }
        });
      }
    }
  };
  walk(path.join(ROOT, 'site', 'src'));
  check('no page prints an entry count as a number of workshops', offenders.length === 0, offenders.join(', '));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
