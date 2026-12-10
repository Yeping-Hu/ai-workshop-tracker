/**
 * Build-time bridge to the repo-root data libraries.
 * Everything here runs at build only (static output) — no client cost.
 */
// @ts-ignore - shared plain-JS module at the repo root
import {
  loadWorkshops,
  loadConferences,
  loadEditions,
  loadTopics,
  loadPaperCache,
  loadProposalCalls,
  sortByDeadline,
  workshopShortName,
  nameTokens,
  latestProposalCall,
  mergedSlugRedirects,
} from '../../../lib/workshops.mjs';

// @ts-ignore - shared plain-JS module at the repo root
import { resolveEdition, loadAcceptanceRates } from '../../../lib/editions.mjs';
// @ts-ignore - shared plain-JS module at the repo root
import { countByEdition, sumCounts } from '../../../lib/workshop_counts.mjs';

export type Workshop = Record<string, any>;
export type Conference = Record<string, any>;
export type Topic = { id: string; label: string };

/** One build-time "now" for every derived value on the site. */
const NOW = Date.now();
export const workshops: Workshop[] = loadWorkshops(NOW);
export const conferences: Conference[] = loadConferences();
export const topics: Topic[] = loadTopics();
export const conferenceById = new Map(conferences.map((c: Conference) => [c.id, c]));
/**
 * Conference editions (data/editions.yml) resolved for display — dates, the
 * main conference's deadlines with wall clocks and openness, place, site —
 * keyed `conf-year`. The rows themselves are exported for the hub, which
 * picks the edition to headline (featuredEdition) from all of them.
 */
export const editions: Record<string, any>[] = loadEditions().map((e: Record<string, any>) => resolveEdition(e, NOW));
export const editionByKey = new Map<string, Record<string, any>>(
  editions.map((e: Record<string, any>) => [`${e.conference}-${e.year}`, e]),
);
/** Main-conference acceptance rates (data/acceptance_rates.yml), raw rows. */
export const acceptanceRates: Record<string, any>[] = loadAcceptanceRates();
export const topicById = new Map(topics.map((t: Topic) => [t.id, t]));
export { loadPaperCache };

export const upcoming = sortByDeadline(workshops.filter((w: Workshop) => w.status === 'upcoming'));
export const upcomingWithDeadline = upcoming.filter((w: Workshop) => w.deadlineUtcMs != null);
export const upcomingTba = upcoming.filter((w: Workshop) => w.deadlineUtcMs == null);
export const proposalCalls = loadProposalCalls();

/**
 * Old slug -> current slug for every workshop that was merged away, derived
 * from `merged_venue_ids` (mergedSlugRedirects). astro.config.mjs turns the
 * same map into URL redirects; this copy is for the payloads a browser reads,
 * where a saved star pointing at the old slug has to be able to follow it.
 */
export const movedSlugs: Record<string, string> = Object.fromEntries(mergedSlugRedirects());

/**
 * Editions recorded as not taking place. `status: 'not_running'` is why none of
 * the four buckets above pick them up — the board, the TBA list and the archive
 * all drop them with no change here — while `[slug].astro` still builds a page
 * for every entry in `workshops`, so anyone who starred one still lands
 * somewhere. Exported so the count is greppable rather than implicit.
 */
export const notRunning = workshops.filter((w: Workshop) => w.status === 'not_running');

/** Summed from what loadWorkshops() already attached to each entry, rather
 *  than re-reading every paper cache a second time. */
export const paperCount = workshops.reduce((n: number, w: Workshop) => n + (w.paperCount ?? 0), 0);

/**
 * How many workshops each conference-year has, by the one rule every page
 * states a count with (lib/workshop_counts.mjs): a workshop's separate track
 * entries count once, and an event acknowledged as absent from the official
 * list is an "other event", never a workshop. `workshops.length` is the number
 * of ENTRIES (pages, search records, API rows) and is never printed as a
 * number of workshops; scripts/workshop_counts_test.mjs fails if a page does.
 */
export type WorkshopCounts = { workshops: number; otherEvents: number; notRunning: number; trackEntries: number };
export const editionCounts: (WorkshopCounts & { conference: string; year: number })[] = countByEdition(workshops, editions);
const NO_COUNTS: WorkshopCounts = { workshops: 0, otherEvents: 0, notRunning: 0, trackEntries: 0 };
/** One conference-year's counts (zeros for an edition with no entries yet). */
export const countsFor = (conference: string, year: number): WorkshopCounts =>
  editionCounts.find((r) => r.conference === conference && r.year === year) ?? NO_COUNTS;
/** A conference's counts across every year it has entries for. */
export const countsForConference = (conference: string): WorkshopCounts =>
  sumCounts(editionCounts.filter((r) => r.conference === conference));
/** The whole site's counts: what the homepage, About and llms.txt say. */
export const totalCounts: WorkshopCounts = sumCounts(editionCounts);

/** Re-exported for pages that need a workshop's one-line identity. */
export { workshopShortName, nameTokens };
/** Re-exported for the hub's proposal-call line. */
export { latestProposalCall };
