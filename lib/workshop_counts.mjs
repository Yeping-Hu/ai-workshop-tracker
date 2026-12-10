/**
 * How many workshops a conference-year has: one rule, read by every page that
 * states a count (the year page, the conference hub, the conference table, the
 * homepage, About, llms.txt).
 *
 * Why. Pages used to print the number of ENTRIES, and an entry is not a
 * workshop in two ways:
 *
 * - Tracks. A workshop that publishes each submission track as its own
 *   OpenReview venue arrives as several entries (NeurIPS 2026 NeurReps is three:
 *   extended abstracts, findings, proceedings). computeRelations() already links
 *   them as `relatedTracks`; an entry and its tracks are ONE workshop here.
 * - Other events. An affinity event or competition the conference hosts under
 *   its own OpenReview namespace, which the maintainer confirmed is running but
 *   absent from the conference's official workshop list (ackedOffList(), the
 *   same test the official-list check uses), keeps its entry and its page but
 *   is counted apart, never as a workshop.
 *
 * On 2026-12-08 AI assistants answered "NeurIPS 2026 has 127 workshops" (the
 * year page's running entries) against the conference's own 102: 115 entries
 * for the 102 listed workshops, 12 acknowledged events. By this rule the page
 * says 103 workshops and 12 other events (the one over 102 is an entry the
 * official check matched by title alone: a data question, left to the
 * maintainer, which a counting rule must not paper over).
 *
 * Read per group, not per entry: a group is
 *   - not running when none of its entries runs;
 *   - an other event when every running entry is acknowledged off the list;
 *   - a workshop otherwise (a listed workshop whose competition track is an
 *     acknowledged event is still one workshop).
 * A group never crosses a conference-year, because relatedTracks never does;
 * the counts for several years are their sum (sumCounts).
 *
 * Pure: entries in, numbers out. Pinned by scripts/workshop_counts_test.mjs.
 */
import { ackedOffList } from './official_match.mjs';

/**
 * @param entries          loadWorkshops() entries of ONE conference-year
 * @param officialListUrl  that edition's `workshop_list_url`, or null
 * @returns {{workshops:number, otherEvents:number, notRunning:number, trackEntries:number}}
 *          trackEntries = running listed entries beyond the first of their workshop
 */
export function countWorkshops(entries, { officialListUrl = null } = {}) {
  const bySlug = new Map(entries.map((e) => [e.slug, e]));
  const seen = new Set();
  const out = { workshops: 0, otherEvents: 0, notRunning: 0, trackEntries: 0 };
  for (const start of entries) {
    if (seen.has(start.slug)) continue;
    // The entry's whole group, walked rather than read off one entry's list,
    // so a group is the same whichever member the loop meets first.
    const group = [];
    const todo = [start];
    seen.add(start.slug);
    while (todo.length) {
      const e = todo.pop();
      group.push(e);
      for (const t of e.relatedTracks ?? []) {
        const sib = bySlug.get(t.slug);
        if (sib && !seen.has(sib.slug)) {
          seen.add(sib.slug);
          todo.push(sib);
        }
      }
    }
    const running = group.filter((e) => e.status !== 'not_running');
    if (!running.length) {
      out.notRunning++;
      continue;
    }
    const listed = running.filter((e) => !ackedOffList(e, officialListUrl));
    if (listed.length) {
      out.workshops++;
      out.trackEntries += listed.length - 1;
    } else {
      out.otherEvents++;
    }
  }
  return out;
}

/**
 * countWorkshops() for every conference-year the entries cover.
 * @param workshops  loadWorkshops() entries, any number of conferences and years
 * @param editions   data/editions.yml rows ({conference, year, workshop_list_url})
 * @returns {{conference:string, year:number, workshops:number, otherEvents:number, notRunning:number, trackEntries:number}[]}
 *          newest year first, then by conference id
 */
export function countByEdition(workshops, editions = []) {
  const listUrl = new Map(editions.map((e) => [`${e.conference}|${e.year}`, e.workshop_list_url ?? null]));
  const groups = new Map();
  for (const w of workshops) {
    const k = `${w.conference}|${w.year}`;
    if (!groups.has(k)) groups.set(k, { conference: w.conference, year: w.year, entries: [] });
    groups.get(k).entries.push(w);
  }
  return [...groups.values()]
    .map(({ conference, year, entries }) => ({
      conference,
      year,
      ...countWorkshops(entries, { officialListUrl: listUrl.get(`${conference}|${year}`) ?? null }),
    }))
    .sort((a, b) => b.year - a.year || String(a.conference).localeCompare(String(b.conference)));
}

/** Sum of several countWorkshops() results — the counts for many years at once. */
export function sumCounts(rows) {
  const out = { workshops: 0, otherEvents: 0, notRunning: 0, trackEntries: 0 };
  for (const r of rows) for (const k of Object.keys(out)) out[k] += r[k] ?? 0;
  return out;
}
