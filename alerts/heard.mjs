/**
 * "How did you hear about AI Workshop Tracker?" — the sign-up form's optional
 * question, kept as an anonymous monthly tally and nothing else.
 *
 * **Why ask.** Referrer logs cannot see most of how people find the site: an AI
 * assistant's answer, a colleague's tip or a slide at a talk arrives as a
 * direct visit. The question is the one direct measure of whether being cited
 * by AI assistants brings anyone (the GEO work of December 2026), so its answer
 * set is small, fixed and has an "AI assistant" of its own.
 *
 * **Never stored with the address.** The answer rides in the signed confirm
 * token (alerts/tokens.mjs `h`), not in the subscribers row; when the address
 * is confirmed — once, the first time — the Worker adds one to
 * `heard:<YYYY-MM>:<code>` in `kv` and the answer is gone. A month, not a day,
 * so a tally cannot be lined up with one confirmation time; a confirmation
 * without an answer counts as `none`, so the card can say how many answered.
 * Confirmation, not sign-up, is what counts: an unconfirmed address may be a
 * typo or someone else's, and counting at confirm counts each address once.
 *
 * **Rows in `kv`**, for the reason alerts/usage.mjs gives: no migration, so the
 * first confirmation after a deploy is counted with no step in between. The
 * increment is usage.mjs's own atomic statement. **Counting never fails a
 * confirmation**: bumpHeard swallows every error and reports it.
 *
 * Pure apart from the database handed in, so the Worker, the site's form and
 * scripts/alerts_heard_test.mjs all read this one vocabulary.
 */

import { BUMP_SQL } from './usage.mjs';

export const HEARD_PREFIX = 'heard:';

/** The answers the form offers, in its order. Codes are what is stored. */
export const HEARD_SOURCES = [
  { code: 'search', label: 'Google or another search engine' },
  { code: 'ai', label: 'An AI assistant (ChatGPT, Perplexity, Gemini, Claude…)' },
  { code: 'social', label: 'Social media (X, Reddit, RedNote, LinkedIn…)' },
  { code: 'colleague', label: 'A colleague, advisor or friend' },
  { code: 'conference', label: 'A conference or workshop website, or a mailing list' },
  { code: 'github', label: 'GitHub' },
  { code: 'other', label: 'Somewhere else' },
];
export const HEARD_CODES = HEARD_SOURCES.map((s) => s.code);
/** Counted at confirmation when the form's question was left blank. Never offered. */
export const HEARD_NONE = 'none';

/** A known answer code, or null for anything else (blank, unknown, not a string). */
export function cleanHeard(v) {
  return typeof v === 'string' && HEARD_CODES.includes(v) ? v : null;
}

const MONTH_RE = /^\d{4}-\d{2}$/;
const COUNTED = [...HEARD_CODES, HEARD_NONE];

/** The UTC month a confirmation is counted in. */
export const monthOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 7);

export const heardKey = (month, code) => `${HEARD_PREFIX}${month}:${code}`;

/** `heard:2026-12:ai` -> { month, code }, or null for any other key. */
export function parseHeardKey(k) {
  const raw = String(k ?? '');
  if (!raw.startsWith(HEARD_PREFIX)) return null;
  const month = raw.slice(HEARD_PREFIX.length, HEARD_PREFIX.length + 7);
  const code = raw.slice(HEARD_PREFIX.length + 8);
  if (!MONTH_RE.test(month) || raw[HEARD_PREFIX.length + 7] !== ':' || !COUNTED.includes(code)) return null;
  return { month, code };
}

/**
 * Count one confirmation. `code` is the token's answer, already cleaned or
 * not: anything that is not a known answer counts as `none`. Resolves
 * `{ ok, error? }` and never throws.
 */
export async function bumpHeard(db, month, code) {
  try {
    if (!MONTH_RE.test(String(month ?? ''))) return { ok: false, error: 'bad month' };
    const k = heardKey(month, cleanHeard(code) ?? HEARD_NONE);
    await db.prepare(BUMP_SQL).bind(k, 1, 1).run();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

/**
 * The read for the dashboard: one row per month and answer for the last
 * `months` months including this one. The month and the code are found by
 * offset into the key; `~` sorts after every character a key holds.
 */
export function heardSql(months) {
  const m = Math.min(Math.max(Math.floor(Number(months)) || 12, 1), 120);
  return `
    SELECT substr(k, ${HEARD_PREFIX.length + 1}, 7) AS month,
           substr(k, ${HEARD_PREFIX.length + 9}) AS code,
           SUM(CAST(v AS INTEGER)) AS n
    FROM kv
    WHERE k >= '${HEARD_PREFIX}' || strftime('%Y-%m', 'now', 'start of month', '-${m - 1} months') AND k < '${HEARD_PREFIX}~'
    GROUP BY month, code ORDER BY month ASC`;
}

/**
 * Rows of {month, code, n} to the dashboard's card: every answer with its
 * count (largest first, then the form's order), how many confirmations said
 * nothing, and the total. Unknown codes are dropped.
 */
export function foldHeard(rows) {
  const by = new Map(COUNTED.map((c) => [c, 0]));
  for (const r of rows ?? []) {
    const code = String(r?.code ?? '');
    const v = Number(r?.n) || 0;
    if (by.has(code) && v > 0) by.set(code, by.get(code) + v);
  }
  const answers = HEARD_SOURCES.map((s, i) => ({ code: s.code, label: s.label, n: by.get(s.code), i }))
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map(({ code, label, n }) => ({ code, label, n }));
  const answered = answers.reduce((t, a) => t + a.n, 0);
  return { answers, answered, none: by.get(HEARD_NONE), total: answered + by.get(HEARD_NONE) };
}
