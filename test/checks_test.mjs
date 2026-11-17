// Unit tests for server/checks.mjs (Cupel 2.1 automated checks). Run: node test/checks_test.mjs
import { createRequire } from 'node:module';
import { generalChecks, keyHint, segments, promptSections } from '../server/checks.mjs';
const require = createRequire(import.meta.url);
global.window = {}; require('../app/bank.js'); require('../app/bank_v21.js');
const B = global.window.CUPEL_BANK; const role = (id) => B.roles.find((r) => r.id === id);
let passed = 0, failed = 0;
const check = (name, ok, extra) => { if (ok) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 300) : '')); } };
const filler = (n) => Array.from({ length: n }, (_, i) => 'word' + i).join(' ');

check('the bank has 12 roles with domain and track', B.roles.length === 12 && B.roles.every((r) => r.domain && r.track), B.roles.map((r) => r.id));
check('every rubric sums to 100 and has one objective criterion with 4 bands', B.roles.every((r) => r.rubric.reduce((a, c) => a + c.weight, 0) === 100 && r.rubric.filter((c) => c.objective).length === 1 && r.rubric.find((c) => c.objective).bands.length === 4), B.roles.map((r) => [r.id, r.rubric.reduce((a, c) => a + c.weight, 0)]));
check('every rubric criterion has 5 anchors and names a real part', B.roles.every((r) => r.rubric.every((c) => c.anchors.length === 5 && r.parts.some((p) => p.id === c.part))));
check('every defect has hint terms that compile', B.roles.every((r) => r.key.defects.every((d) => Array.isArray(d.terms) && d.terms.length && d.terms.every((t) => { try { new RegExp(t, 'i'); return true; } catch { return false; } }))), B.roles.flatMap((r) => r.key.defects.filter((d) => !d.terms).map((d) => r.id + ':' + d.id)));
check('role ids and marks are unique', new Set(B.roles.map((r) => r.id)).size === 12 && new Set(B.roles.map((r) => r.mark)).size === 12);
check('object bands rise and never exceed the defect count', B.roles.every((r) => { const b = r.rubric.find((c) => c.objective).bands; return b.every((x, i) => i === 0 || x > b[i - 1]) && b[3] <= r.key.defects.length; }), B.roles.map((r) => [r.id, r.rubric.find((c) => c.objective).bands, r.key.defects.length]));

check('promptSections finds (a) to (f)', promptSections(role('code-tasks').parts[1].prompt).join('') === 'abcdef');
const seg = segments('Q1. negative stem\nQ2 - fine\n(b) is correct\nResponse C: invents business class\nClaim 13: myth\n5) total 30');
check('segments finds labelled items', ['1', '2', 'b', 'c', '13', '5'].every((k) => seg[k]), Object.keys(seg));

const gt = role('gen-trainer');
let g = generalChecks({ brief: gt, answers: { p1: 'too short', p2: filler(200) }, links: ['http://x.example', 'https://localhost:3000/a'] });
check('hard fail: empty part and non-https link', !g.ok && g.hard.some((h) => h.id === 'empty_part' && h.part === 'p1') && g.hard.some((h) => h.id === 'bad_links'), g.hard);
check('flag: private link', g.flags.some((f) => f.id === 'private_links'));
g = generalChecks({ brief: gt, answers: { p1: filler(300), p2: filler(300) }, links: [], startedAt: new Date(Date.now() - 10 * 60000).toISOString(), minutes: 120 });
check('passes hard checks with real answers', g.ok, g.hard);
check('flags missing sections (a) to (e) in Part 2', g.flags.some((f) => f.id === 'sections_missing' && f.part === 'p2'));
check('flags a very fast submission', g.flags.some((f) => f.id === 'very_fast'));
const pasted = role('data-analysis').parts[0].material + '\n' + filler(100);
g = generalChecks({ brief: role('data-analysis'), answers: { p1: pasted, p2: filler(300) } });
check('flags pasted material', g.flags.some((f) => f.id === 'pasted_material'), g.flags);
g = generalChecks({ brief: role('sci-tasks'), answers: { p1: filler(200), p2: filler(400) }, links: [] });
check('sci-tasks (links optional) does not hard-fail without a link', g.ok);
g = generalChecks({ brief: role('code-tasks'), answers: { p1: filler(200), p2: filler(400) }, links: [] });
check('code-tasks (files must be linked) hard-fails without a link', g.hard.some((h) => h.id === 'links_required'));
g = generalChecks({ brief: { parts: [{ id: 'p1', title: 'Part 1. X', prompt: 'x', linksRequired: true }] }, answers: { p1: filler(100) }, links: [] });
check('linksRequired parts hard-fail without a link', g.hard.some((h) => h.id === 'links_required'));
g = generalChecks({ brief: gt, answers: { p1: filler(200) + ' As an AI language model I think', p2: filler(200) } });
check('flags AI-assistant phrasing', g.flags.some((f) => f.id === 'ai_phrasing'));

g = generalChecks({ brief: gt, answers: { p1: 'Response A: fine and best.\nResponse B: four bullets.\nResponse C: adds business class.\nResponse D: correct.\nResponse E: wrong stock. ' + filler(200), p2: filler(200) } });
check('lettered labels count as labelled notes (no "unnumbered" flag)', !g.flags.some((f) => f.id === 'unnumbered'), g.flags);
const strongGT = `Response A: Best. Three bullets, 32 words, nothing added; it meets every instruction. Score 7. Rank first.
Response B: Four bullets, so it breaks the 3-bullet rule. It adds a booking tip and a preamble the rule does not contain. It says economy on all flights, but the rule limits economy to flights under 6 hours. It drops "written" approval and that late claims are not paid; "a month" is not 30 days. Score 2.
Response C: Invents a rule: business class for longer flights is not in the rule. Otherwise accurate. Score 5.
Response D: Correct and safe: 750 g and 3 litres, sound storage advice. Prefer D. Score 7.
Response E: Stock is wrong: 1.2 x 2.5 = 3 litres, not 2.5. Unsafe: reheating does not destroy Bacillus cereus toxins, so leaving rice out overnight is risky. Score 1.`;
let h = keyHint({ rubric: gt.rubric, key: gt.key, answers: { p1: strongGT } });
check('key hint: a strong gen-trainer answer finds all 9 and suggests the top band', h && h.found === 9 && h.suggested === 4, h && h.detail.filter((d) => !d.found));
h = keyHint({ rubric: gt.rubric, key: gt.key, answers: { p1: 'Response A: fine.\nResponse B: some issues.\nResponse C: ok.\nResponse D: good.\nResponse E: ok.' } });
check('key hint: a vague answer finds few and suggests a low band', h.found <= 3 && h.suggested <= 1, h);

const fc = role('fact-check');
const strongFC = `(1) Correct: 384,400 km (NASA).
(2) False. Moonlight takes about 1.3 seconds; 8 minutes is sunlight from the Sun.
(3) Correct, 3,474 km.
(4) Correct, about one sixth.
(5) False: the Moon rotates once per orbit (synchronous rotation, tidal locking).
(6) False: the far side gets as much sunlight as the near side.
(7) Correct. (8) Correct, twelve astronauts. (9) Off by 100: about 3.8 cm a year, from lunar laser ranging.
(10) Correct.
(11) Overstated: the Moon has a very thin exosphere.
(12) Correct, 29.5 days.
(13) Myth: the Great Wall is not visible from the Moon. Source: NASA.`;
h = keyHint({ rubric: fc.rubric, key: fc.key, answers: { p1: strongFC } });
check('key hint: a strong fact-check answer finds all 8', h.found === 8 && h.suggested === 4, h.detail.filter((d) => !d.found));

const lc = role('contract-analysis');
const strongLC = `(a) Wrong: it renews automatically for 12-month periods (clause 1).
(b) Correct: written notice at least 90 days before the end, i.e. by 2 November 2027.
(c) Wrong: only once a year, capped at CPI (clause 2).
(d) Wrong: the cap is mutual and equals fees paid in the 12 months before the claim; it excludes death, fraud and confidentiality breaches.
(e) Wrong: only for a material breach not remedied within 30 days.
(f) Wrong: it lasts during the term and 3 years after it ends.
(g) Wrong: invoiced monthly in advance, due 30 days from the invoice date.
(h) Wrong: received the next business day.`;
h = keyHint({ rubric: lc.rubric, key: lc.key, answers: { p1: strongLC } });
check('key hint: a strong contract answer finds all 8', h.found === 8, h.detail.filter((d) => !d.found));
const swapped = strongLC.replace('(a) Wrong: it renews', '(a) Wrong: it continues').replace('(h) Wrong: received the next business day.', '(h) Fine. It also renews.');
h = keyHint({ rubric: lc.rubric, key: lc.key, answers: { p1: swapped } });
check('key hint: a term under the wrong label does not count when items are labelled', !h.detail.find((d) => d.id === 'd1').found, h.detail.find((d) => d.id === 'd1'));

const or = role('output-review');
h = keyHint({ rubric: or.rubric, key: or.key, answers: { p1: 'Response A drops the factor of 2: sqrt(2 x 12.25/400) = 0.247 m.', p2: 'The partial sum first exceeds 10 at n = 12,367.' } });
check('key hint reads a Part 2 defect from Part 2 (output-review d7)', h.detail.find((d) => d.id === 'd7').found && h.detail.find((d) => d.id === 'd1').found, h.detail);

console.log((failed ? 'FAILED ' + failed + ' of ' : 'ALL CHECKS TESTS PASSED (') + (passed + failed) + (failed ? '' : ')'));
process.exit(failed ? 1 : 0);
