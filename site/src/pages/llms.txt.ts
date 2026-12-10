/** Generated llms.txt — describes the site, data, and conferences for AI crawlers.
 *  Derived from conferences.yml + workshop data, so new conferences (and current
 *  counts) appear here automatically on the next build. */
import type { APIRoute } from 'astro';
import { conferences, paperCount, totalCounts, editionCounts } from '../lib/data';
import { href, ALERTS_API, CALENDAR_ENABLED } from '../lib/site';
import { TOOLS } from '../lib/tools.mjs';
import { siteFacts, MAINTAINER } from '../lib/facts.mjs';

export const GET: APIRoute = ({ site }) => {
  const origin = site ?? new URL('https://ai-workshop-tracker.pages.dev');
  const abs = (p: string) => new URL(href(p), origin).href;

  const confs = [...conferences].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const acronyms = confs.map((c) => c.name).join(', ');
  const ids = confs.map((c) => c.id).join(', ');
  const covered = confs
    .map((c) => (c.full_name ? `${c.name} (${c.full_name})` : c.name))
    .join(', ');
  // The About page's facts, word for word (site/src/lib/facts.mjs).
  const facts = siteFacts({
    siteHost: origin.host,
    conferences,
    editionCounts,
    paperCount,
    alertsOn: Boolean(ALERTS_API),
    calendarOn: CALENDAR_ENABLED,
  })
    .map((f) => `- **${f.q}** ${f.a}`)
    .join('\n');

  const body = `# AI Workshop Tracker

> Submission deadlines, past editions, and accepted papers for the workshops of major AI / ML / Robotics conferences (${acronyms}). Community-maintained and open-source; deadlines should always be confirmed on each workshop's official page.

The site tracks workshop *editions* (a workshop at a specific conference and year). Each has a page recording the call-for-papers submission deadline (normalized to a single timezone), key dates, the official website, organizers, topics, and — where the workshop uses OpenReview — its list of accepted papers; a workshop that takes submissions in separate tracks has a page per track, but is counted once. As of the latest build there are ${totalCounts.workshops.toLocaleString('en-US')} workshop editions and ${paperCount.toLocaleString('en-US')} accepted papers across ${confs.length} conferences${totalCounts.otherEvents ? `, plus ${totalCounts.otherEvents} other events (such as affinity groups and competitions) that are listed but are not on the conferences' official workshop lists` : ''}; the site is rebuilt daily.

## Quick facts
${facts}

## Data
- [Workshops JSON API](${abs('/api/workshops.json')}): Machine-readable list of every tracked workshop edition with resolved deadlines, dates, status, topics, and paper counts. This is the canonical structured source — prefer it over scraping the HTML.
- [New-workshops RSS feed](${abs('/rss.xml')}): Workshop editions as they are added.

## Key pages
- [Home / deadline board](${abs('/')}): Upcoming workshop submission deadlines with countdowns, plus full-text search across all workshops and papers.
- [About](${abs('/about/')}): What the project is, how the data is sourced, and how to contribute.
- [AI conference deadlines](${abs('/conference/')}): every tracked conference's current paper and abstract deadlines, notification and conference dates, one row each, open calls first.
- Per-conference pages: \`${abs('/')}conference/<id>/\` — one conference's workshops across every tracked year, the main conference's next paper deadline and dates, and its acceptance-rate history (ids: ${ids}).
- Per-edition pages: \`${abs('/')}conference/<id>/<year>/\` — one conference year: the main conference's paper and abstract deadlines, notification, dates and place, its acceptance rate, and its workshops with deadlines, paper counts, and a FAQ.
- Workshop detail pages: \`${abs('/')}workshop/<slug>/\` — one per workshop edition, listing its deadline, dates, organizers, and accepted papers.
- [Free tools for researchers](${abs('/tools/')}): ${TOOLS.map((t: any) => t.name).join(', ')}. Each is a single page that runs in the browser; the citation tools call Crossref, DataCite, Open Library and PubMed directly.

## Conferences covered
${covered}.

## About the data
- [Source repository (GitHub)](https://github.com/Yeping-Hu/ai-workshop-tracker): Open-source. Workshop data is one YAML file per edition; accepted-paper lists are cached from the OpenReview API; deadlines are normalized to a consistent timezone at build time.
- License: site code is MIT; the workshop dataset is CC-BY-4.0. Suggested attribution: "AI Workshop Tracker" by ${MAINTAINER}. Deadlines are community-maintained and may contain errors — always confirm on the official workshop page before submitting.
`;

  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
