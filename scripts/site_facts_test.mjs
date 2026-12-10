#!/usr/bin/env node
/**
 * What AI Workshop Tracker says about itself (site/src/lib/facts.mjs): the
 * About page's Q&A and llms.txt's copy of it.
 *
 * Pins the four properties that make those answers safe to quote: each names
 * the site, the cadences match the workflows that do the work, the "not
 * covered" list never names a covered conference, and the calendar and alerts
 * answers follow the build's switches. Each check was confirmed to fail with
 * its rule removed.
 *
 * Run: node scripts/site_facts_test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { siteFacts, notCovered, CADENCE, BRAND, OFTEN_ASKED_NOT_COVERED } from '../site/src/lib/facts.mjs';
import { loadConferences } from '../lib/workshops.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `  (${detail})`}`);
}

const conferences = loadConferences();
const editionCounts = [
  { conference: 'neurips', year: 2024, workshops: 55 },
  { conference: 'neurips', year: 2026, workshops: 103 },
  { conference: 'icml', year: 2026, workshops: 45 },
  { conference: 'icra', year: 2027, workshops: 1 },
  { conference: 'iclr', year: 2028, workshops: 0 },
];
const base = { siteHost: 'aiworkshoptracker.com', conferences, editionCounts, paperCount: 20606, alertsOn: true, calendarOn: false };
const facts = siteFacts(base);
const answer = (re) => facts.find((f) => re.test(f.q))?.a ?? '';

/* --------------------------------------------- every answer stands alone ----- */
// The first sentence is what gets quoted, so that is where the name must be.
const firstSentence = (a) => a.split(/(?<=[.!?])\s/)[0];
check('every answer names AI Workshop Tracker in its first sentence, so it reads on its own when quoted',
  facts.every((f) => firstSentence(f.a).includes(BRAND)), facts.filter((f) => !firstSentence(f.a).includes(BRAND)).map((f) => f.q).join(' | '));
check('no answer calls it "this site" or "this tool"', facts.every((f) => !/\bthis (site|tool)\b/i.test(f.a)));

/* ----------------------------------------- numbers come from the counts ----- */
{
  const years = answer(/Which years/);
  check('the years answer gives each year its own count, oldest first',
    /55 in 2024, 148 in 2026 and 1 in 2027/.test(years), years);
  check('a year with no workshops yet is not listed as one', !/2028/.test(years) && !/(^|\D)0 in \d{4}/.test(years), years);
  check('the totals agree: "what is" states the sum of the years', /tracks 204 workshop editions from 2024 on/.test(answer(/^What is/)), answer(/^What is/));
}

/* ------------------------------------------------ what is not covered ----- */
{
  const confs = answer(/Which conferences/);
  check('every covered conference is named', conferences.every((c) => confs.includes(c.name)), confs);
  check('the not-covered list names the often-asked conferences the tracker lacks',
    notCovered(conferences).length > 0 && notCovered(conferences).every((n) => confs.includes(n)), confs);
  const withIccv = [...conferences, { id: 'iccv', name: 'ICCV' }];
  const after = siteFacts({ ...base, conferences: withIccv }).find((f) => /Which conferences/.test(f.q)).a;
  check('a conference added to conferences.yml drops out of the not-covered list by itself',
    OFTEN_ASKED_NOT_COVERED.includes('ICCV') && !/not track[^.]*ICCV/.test(after) && /ICCV/.test(after), after);
  check('...matched by id as well as by name', !notCovered([{ id: 'acl', name: 'ACL Anthology venue' }]).includes('ACL'));
}

/* ------------------------------------- switches the answers must follow ----- */
{
  check('with calendar feeds off, the calendar answer says they are paused', /paused/.test(answer(/calendar/)));
  const on = siteFacts({ ...base, calendarOn: true }).find((f) => /calendar/.test(f.q)).a;
  check('with them on, it points at the .ics link instead', /\.ics/.test(on) && !/paused/.test(on), on);
  check('the alerts question is asked only on a build with alerts',
    facts.some((f) => /email me/.test(f.q)) && !siteFacts({ ...base, alertsOn: false }).some((f) => /email me/.test(f.q)));
  check('without alerts, nothing points at them',
    siteFacts({ ...base, alertsOn: false }).every((f) => !/email alert/i.test(f.a)));
}

/* --------------------------- the cadences are the workflows' schedules ----- */
{
  // A cron's day-of-month and day-of-week fields say its period: both "*" is
  // daily, a day of week is weekly, a day of month is monthly.
  const periodOf = (cron) => {
    const [, , dom, , dow] = cron.trim().split(/\s+/);
    return dom === '*' && dow === '*' ? 'day' : dom === '*' ? 'week' : dow === '*' ? 'month' : 'other';
  };
  for (const c of CADENCE) {
    const file = path.join(ROOT, '.github', 'workflows', c.workflow);
    if (!fs.existsSync(file)) {
      check(`${c.workflow} exists, for "${c.what}"`, false);
      continue;
    }
    const crons = [...fs.readFileSync(file, 'utf8').matchAll(/^\s*- cron:\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    check(`"${c.what}" every ${c.every}: ${c.workflow} runs every ${c.every}`,
      crons.length > 0 && crons.every((cr) => periodOf(cr) === c.every), crons.join(', ') || 'no schedule');
  }
  const updated = answer(/How often/);
  check('the cadence answer states every schedule', CADENCE.filter((c) => c.workflow !== 'deploy.yml').every((c) => updated.includes(c.what)), updated);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
