#!/usr/bin/env node
/**
 * "How did you hear about AI Workshop Tracker?" (alerts/heard.mjs): the sign-up
 * form's optional question, counted at confirmation as an anonymous monthly
 * tally.
 *
 * Three promises are pinned. The answer is never stored with the address: it
 * travels only in the confirm token, and the subscribers table's statements
 * never name it. Each address counts once, at its first confirmation, and a
 * failed count never fails that confirmation. And the SQL does what its
 * comments say — run against node:sqlite, since the read finds the month and
 * the answer by character offset into the key, where an off-by-one would show
 * as a card of zeros rather than an error.
 *
 * Run: node scripts/alerts_heard_test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HEARD_SOURCES, HEARD_CODES, HEARD_NONE, cleanHeard, heardKey, parseHeardKey, monthOf, bumpHeard, heardSql, foldHeard,
} from '../alerts/heard.mjs';
import { BUMP_SQL } from '../alerts/usage.mjs';
import { mintToken, verifyToken } from '../alerts/tokens.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `  (${detail})`}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------ vocabulary */
{
  check('an "AI assistant" answer exists — the reason the question is asked', HEARD_CODES.includes('ai'));
  check('codes are unique', new Set(HEARD_CODES).size === HEARD_CODES.length);
  check('"none" is counted but never offered', !HEARD_CODES.includes(HEARD_NONE));
  check('every answer has a label', HEARD_SOURCES.every((s) => typeof s.label === 'string' && s.label.length > 2));
  for (const c of HEARD_CODES) check(`"${c}" is accepted`, cleanHeard(c) === c);
  for (const bad of ['', 'none', 'AI', ' ai', 'chatgpt', 'search; DROP TABLE kv', null, undefined, 1, ['ai'], { code: 'ai' }]) {
    check(`${JSON.stringify(bad)} is not an answer`, cleanHeard(bad) === null);
  }
}

/* ------------------------------------------------------------------ keys */
{
  check('a key is prefix, month, answer', heardKey('2026-12', 'ai') === 'heard:2026-12:ai');
  check('...and parses back', eq(parseHeardKey('heard:2026-12:ai'), { month: '2026-12', code: 'ai' }));
  check('"none" parses too', eq(parseHeardKey('heard:2026-12:none'), { month: '2026-12', code: 'none' }));
  for (const bad of ['snapshot', 'matchuse:2026-12-01:answered', 'heard:', 'heard:2026-12', 'heard:2026-12:', 'heard:2026-12:email',
    'heard:2026-12-01:ai', 'heard:2026-1:ai', 'heard:2026-12-ai', null]) {
    check(`${JSON.stringify(bad)} is not a tally key`, parseHeardKey(bad) === null);
  }
  check('a month, never a day: the key cannot line up with one confirmation time', /^\d{4}-\d{2}$/.test(monthOf(Date.UTC(2026, 11, 10, 9))));
  check('the month is UTC', monthOf(Date.UTC(2026, 11, 31, 23, 30)) === '2026-12' && monthOf(Date.UTC(2027, 0, 1, 0, 30)) === '2027-01');
}

/* ------------------------------------------------- counting never fails */
{
  const calls = [];
  const okDb = { prepare: (sql) => ({ bind: (...args) => ({ run: async () => { calls.push({ sql, args }); } }) }) };
  check('a confirmation is one statement', (await bumpHeard(okDb, '2026-12', 'ai')).ok && calls.length === 1);
  check('...the shared atomic increment, by one', calls[0].sql === BUMP_SQL && eq(calls[0].args, ['heard:2026-12:ai', 1, 1]), JSON.stringify(calls[0]));
  await bumpHeard(okDb, '2026-12', null);
  await bumpHeard(okDb, '2026-12', 'made-up');
  check('no answer, or an unknown one, counts as "none"', calls[1].args[0] === 'heard:2026-12:none' && calls[2].args[0] === 'heard:2026-12:none');
  const down = { prepare: () => { throw new Error('D1_ERROR: no such table: kv'); } };
  const rejecting = { prepare: () => ({ bind: () => ({ run: async () => { throw new Error('D1 is overloaded'); } }) }) };
  for (const [label, db] of [['a throwing prepare', down], ['a rejected write', rejecting], ['no database at all', undefined]]) {
    let r;
    try { r = await bumpHeard(db, '2026-12', 'ai'); } catch (e) { r = { threw: e.message }; }
    check(`${label} is reported, never thrown`, r && r.ok === false && typeof r.error === 'string', JSON.stringify(r));
  }
  check('a nonsense month writes nothing', (await bumpHeard(okDb, 'December', 'ai')).ok === false && calls.length === 3);
}

/* ------------------------------------- the answer travels only in the token */
{
  const SECRET = 'test-secret-value-long-enough-for-hmac-0000000000';
  const confirm = await mintToken({ email: 'a@b.org', nonce: 'n1', purpose: 'confirm', ttlSeconds: 3600, heard: 'ai' }, SECRET);
  const p = await verifyToken(confirm, SECRET, { purpose: 'confirm' });
  check('a confirm token carries the answer', p.h === 'ai', JSON.stringify(p));
  const plain = await verifyToken(await mintToken({ email: 'a@b.org', nonce: 'n1', purpose: 'confirm', ttlSeconds: 3600 }, SECRET), SECRET, { purpose: 'confirm' });
  check('...and one minted without an answer carries none', !('h' in plain), JSON.stringify(plain));
  for (const purpose of ['manage', 'magic', 'unsub']) {
    const q = await verifyToken(await mintToken({ email: 'a@b.org', nonce: 'n1', purpose, ttlSeconds: 60, heard: 'ai' }, SECRET), SECRET, { purpose });
    check(`a ${purpose} token never carries it`, !('h' in q), JSON.stringify(q));
  }

  // The Worker: read at sign-up, cleaned, put in the confirm token — and in no
  // statement that touches the subscribers table; counted only inside the
  // first-confirmation branch.
  const worker = fs.readFileSync(path.join(ROOT, 'alerts', 'worker', 'src', 'index.mjs'), 'utf8');
  const subscribe = worker.slice(worker.indexOf('async function handleSubscribe'), worker.indexOf('async function handleConfirm'));
  const confirmFn = worker.slice(worker.indexOf('async function handleConfirm'), worker.indexOf('async function handleMagicLink'));
  check('/subscribe reads the answer through cleanHeard', /const heard = cleanHeard\(body\.heard\)/.test(subscribe));
  check('...and puts it in the confirm token', /purpose: 'confirm'[^}]*\bheard\b/.test(subscribe));
  const subscriberSql = [...worker.matchAll(/(?:INSERT INTO|UPDATE) subscribers[^'`]*['`][^;]*?\)/g)].map((m) => m[0]);
  check('no statement on the subscribers table names it', subscriberSql.length >= 3 && subscriberSql.every((s) => !/heard/i.test(s)),
    `${subscriberSql.length} statements`);
  const branch = confirmFn.slice(confirmFn.indexOf('if (!row.confirmed_at)'));
  const branchEnd = branch.indexOf('\n  }\n');
  check('/confirm counts only on the first confirmation',
    branch.slice(0, branchEnd).includes('bumpHeard(') && confirmFn.split('bumpHeard(').length === 2);
  check('...from the token, cleaned', /bumpHeard\(env\.DB, monthOf\(\), cleanHeard\(payload\.h\)\)/.test(confirmFn));
  check('...and a failed count is logged, not returned', /if \(!counted\.ok\) console\.warn/.test(confirmFn));
}

/* ---------------------------------------------------------- the fold */
{
  const f = foldHeard([
    { month: '2026-11', code: 'search', n: 3 }, { month: '2026-12', code: 'ai', n: 2 }, { month: '2026-12', code: 'search', n: 1 },
    { month: '2026-12', code: 'none', n: 5 }, { month: '2026-12', code: 'bogus', n: 9 }, { month: '2026-12', code: 'github', n: 0 },
  ]);
  check('answers are summed across months, largest first', f.answers[0].code === 'search' && f.answers[0].n === 4 && f.answers[1].code === 'ai' && f.answers[1].n === 2,
    JSON.stringify(f.answers.slice(0, 3)));
  check('every answer is listed, zeros included, so the card is always the same shape', f.answers.length === HEARD_CODES.length);
  check('"answered" excludes "none"; the total includes it', f.answered === 6 && f.none === 5 && f.total === 11, JSON.stringify(f));
  check('an unknown code is dropped', !JSON.stringify(f).includes('bogus'));
  check('nothing at all folds to zeros', eq({ answered: foldHeard([]).answered, total: foldHeard(undefined).total }, { answered: 0, total: 0 }));
}

/* ----------------------------------------------- the SQL, on real SQLite */
{
  let sqlite = null;
  try {
    sqlite = await import('node:sqlite');
  } catch {
    // node:sqlite arrived in Node 22.5; every workflow here runs 22.
    console.log('- node:sqlite is not available in this Node; the SQL checks were skipped');
  }
  if (sqlite) {
    const db = new sqlite.DatabaseSync(':memory:');
    db.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    db.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run('snapshot', '{"workshops":[]}');
    db.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run('matchuse:2026-12-01:answered', '7');
    const d1 = { prepare: (sql) => ({ bind: (...a) => ({ run: async () => db.prepare(sql).run(...a) }) }) };
    const thisMonth = monthOf();
    const monthsAgo = (n) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - n); return monthOf(d.getTime()); };
    await bumpHeard(d1, thisMonth, 'ai');
    await bumpHeard(d1, thisMonth, 'ai');
    await bumpHeard(d1, thisMonth, null);
    await bumpHeard(d1, monthsAgo(2), 'search');
    await bumpHeard(d1, monthsAgo(30), 'github');
    const stored = db.prepare('SELECT v, typeof(v) AS t FROM kv WHERE k = ?').get(heardKey(thisMonth, 'ai'));
    check('a second confirmation adds to the month', stored.v === '2' && stored.t === 'text', JSON.stringify(stored));
    const rows = db.prepare(heardSql(12)).all().map((r) => ({ ...r }));
    check('the read finds the month and the answer in the key',
      rows.every((r) => /^\d{4}-\d{2}$/.test(r.month) && [...HEARD_CODES, HEARD_NONE].includes(r.code)), JSON.stringify(rows));
    check('...reads only tally rows, and nothing older than the window',
      rows.length === 3 && !rows.some((r) => r.code === 'github') && !JSON.stringify(rows).includes('snapshot'), JSON.stringify(rows));
    const f = foldHeard(rows);
    check('end to end: confirmations in, card figures out', f.answered === 3 && f.none === 1 && f.answers[0].code === 'ai' && f.answers[0].n === 2,
      JSON.stringify(f));
    for (const evil of ['1; DROP TABLE kv', '1 OR 1=1', 'abc', -5, 1e9, null]) {
      const sql = heardSql(evil);
      check(`heardSql(${JSON.stringify(evil)}) stays a plain integer`, /'-\d+ months'/.test(sql) && !/DROP|OR 1=1|abc/i.test(sql), sql.slice(0, 160));
    }
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
