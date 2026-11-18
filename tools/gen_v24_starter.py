# Writes db/seed/0012_v24_starter_tasks.sql: nine free starter tasks (three per field) that anyone signed in can take.
# The coding and data examples are checked here against reference solutions before the SQL is written.
import json, re, statistics, pathlib
from datetime import date

# ---- reference solutions: every example in the tasks must hold ----
def parse_duration(t):
    m = re.fullmatch(r'(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?', t)
    if not t or not m: raise ValueError(t)
    d, h, mi, s = [int(x) if x else 0 for x in m.groups()]
    return d * 86400 + h * 3600 + mi * 60 + s
for t, v in [('45s', 45), ('90m', 5400), ('1h30m', 5400), ('2d4h', 187200), ('1h30m15s', 5415), ('0s', 0)]: assert parse_duration(t) == v, t
for t in ['', '1x', '30m1h', '1h1h', '1 h', '-5m', '1.5h']:
    try: parse_duration(t); raise AssertionError('accepted ' + t)
    except ValueError: pass
def normalise(t):
    d = re.sub(r'[\s-]', '', t)
    if d.startswith('+'): d = d[1:]
    if re.fullmatch(r'254[71]\d{8}', d): return '+' + d
    if re.fullmatch(r'0[71]\d{8}', d): return '+254' + d[1:]
    if re.fullmatch(r'[71]\d{8}', d): return '+254' + d
    raise ValueError(t)
for t, v in [('0712 345 678', '+254712345678'), ('+254-110-123456', '+254110123456'), ('254712345678', '+254712345678'), ('712345678', '+254712345678')]: assert normalise(t) == v, t
for t in ['0812345678', '071234567', '+255712345678', '07123a5678']:
    try: normalise(t); raise AssertionError('accepted ' + t)
    except ValueError: pass
def buggy_median(xs):
    xs = sorted(xs); n = len(xs); mid = n // 2
    if n % 2 == 1: return xs[mid]
    return (xs[mid] + xs[mid + 1]) / 2
def median(xs):
    if not xs: raise ValueError('empty')
    xs = sorted(xs); n = len(xs); mid = n // 2
    return xs[mid] if n % 2 else (xs[mid - 1] + xs[mid]) / 2
assert median([3, 1, 2]) == 2 and median([4, 1, 3, 2]) == 2.5 and buggy_median([4, 1, 3, 2]) == 3.5 and median([-5, -1]) == -3.0
CSV = 'date,amount\n2026-01-03,120.50\n2026-01-17,-20.00\n2026-01-30,45.25\n2026-02-01,300.00\n2026-02-14,-50.00\n2026-03-09,80.00\n2026-03-31,19.99'
tot = {}
for line in CSV.split('\n')[1:]:
    d, a = line.split(','); tot[d[:7]] = round(tot.get(d[:7], 0) + float(a), 2)
assert tot == {'2026-01': 145.75, '2026-02': 250.0, '2026-03': 99.99}, tot
VALS = [12, 15, 14, 10, 13, 15, 16, 14, 98, 11, 13, 2]
q = statistics.quantiles(VALS, n=4, method='inclusive'); iqr = q[2] - q[0]; lo, hi = q[0] - 1.5 * iqr, q[2] + 1.5 * iqr
assert (q[0], q[2], lo, hi, [x for x in VALS if x < lo or x > hi]) == (11.75, 15.0, 6.875, 19.875, [98, 2])
assert date(2026, 1, 5).isoformat() == '2026-01-05'

R = lambda *xs: [{'id': 'R%d' % (i + 1), 'text': x} for i, x in enumerate(xs)]
C = lambda *xs: [{'id': 'c%d' % (i + 1), 'criterion': x[0], 'weight': x[1]} for i, x in enumerate(xs)]
SE, DS, GA = 'software-engineering', 'data-science', 'generalist-ai-training'
tasks = [
 dict(code='S-0001', domain=SE, title='Parse durations like 1h30m into seconds', est=60,
  summary='Write parse_duration() that turns 1h30m or 45s into seconds, refuses anything else, and prove it with tests.',
  instructions='Write duration.py with a function parse_duration(text) that returns a whole number of seconds. The input is one or more parts, each a whole number followed by a unit: d (days), h (hours), m (minutes) or s (seconds). Units appear at most once each, in that order (d, h, m, s), with no spaces. Anything else raises ValueError. Then write tests that prove it, and a README with the command to run them.',
  context='Teams type job timeouts like 1h30m into a config file. A parser that quietly accepts 30m1h or 1.5h sets the wrong timeout, so being strict matters as much as being right.',
  requirements=R('duration.py defines parse_duration(text) that returns an int number of seconds',
    'It accepts the units d, h, m and s, each at most once and in that order, for example 2d4h, 90m and 1h30m15s',
    'It raises ValueError for an empty string, an unknown unit, units out of order, a repeated unit, spaces, and negative or decimal numbers',
    'test_duration.py (pytest) checks every example below and at least four invalid inputs, and passes',
    'README.md shows the command that runs the tests'),
  examples='parse_duration("45s") == 45\nparse_duration("90m") == 5400\nparse_duration("1h30m") == 5400\nparse_duration("2d4h") == 187200\nparse_duration("1h30m15s") == 5415\nparse_duration("0s") == 0\n\nThese raise ValueError: "", "1x", "30m1h", "1h1h", "1 h", "-5m", "1.5h"',
  constraints='Python 3.10 or later, standard library only (pytest for the tests).', deliverable='A zip with duration.py, test_duration.py and README.md.',
  files=['duration.py', 'test_duration.py', 'README.md'], rubric=C(('Correct on every valid example', 45), ('Refuses every invalid input', 30), ('Tests and README', 25)),
  notes='Run pytest. Try 1h30m15s, 30m1h, 1h1h, 0s and 1.5h by hand. A regex with optional groups in order is the simplest correct answer; check they reject the empty string.'),
 dict(code='S-0002', domain=SE, title='Normalise Kenyan mobile numbers', est=60,
  summary='Turn the many ways people write a Kenyan mobile number into one format, +2547... or +2541..., and refuse the rest.',
  instructions='Write phone.py with a function normalise(text) that returns a Kenyan mobile number as +254 followed by 9 digits starting with 7 or 1. Accept the forms people really type: 0712345678, 712345678, 254712345678 and +254712345678, with or without spaces or dashes, and the newer 01xx numbers. Anything else raises ValueError. Add tests and a README.',
  context='A payments team stores customers\' M-PESA numbers. The same customer typed as 0712 345 678 and +254712345678 must be one record, and a Tanzanian or mistyped number must never reach the payment step.',
  requirements=R('phone.py defines normalise(text) that returns "+254" followed by 9 digits',
    'It accepts 0712345678, 712345678, 254712345678 and +254712345678 forms, with spaces or dashes anywhere, for numbers starting 7 or 1 after the country code',
    'It raises ValueError for the wrong number of digits, letters, a first digit other than 7 or 1, and other country codes',
    'test_phone.py (pytest) checks every example below and at least four invalid inputs, and passes',
    'README.md shows the command that runs the tests'),
  examples='normalise("0712 345 678") == "+254712345678"\nnormalise("+254-110-123456") == "+254110123456"\nnormalise("254712345678") == "+254712345678"\nnormalise("712345678") == "+254712345678"\n\nThese raise ValueError: "0812345678" (starts with 8), "071234567" (too short), "+255712345678" (Tanzania), "07123a5678" (a letter)',
  constraints='Python 3.10 or later, standard library only (pytest for the tests).', deliverable='A zip with phone.py, test_phone.py and README.md.',
  files=['phone.py', 'test_phone.py', 'README.md'], rubric=C(('Correct on every valid example', 45), ('Refuses every invalid input', 30), ('Tests and README', 25)),
  notes='Strip spaces and dashes, drop a leading +, then match 254[71]\\d{8}, 0[71]\\d{8} or [71]\\d{8}. Check +255 and 0812345678 are refused.'),
 dict(code='S-0003', domain=SE, title='Write tests that catch a bug', est=75,
  summary='A median() function has a bug. Write tests that fail on it and pass on your fix, then explain the bug.',
  instructions='The function below is meant to return the median of a list of numbers. Write stats.py with a correct median(xs), and test_median.py with pytest tests that fail on the original and pass on yours. Explain the bug in README.md.\n\ndef median(xs):\n    xs = sorted(xs)\n    n = len(xs)\n    mid = n // 2\n    if n % 2 == 1:\n        return xs[mid]\n    return (xs[mid] + xs[mid + 1]) / 2',
  context='Good tests are the ones that would have caught the bug. This task checks that you can find a bug from its behaviour and pin it down with a test.',
  requirements=R('stats.py defines median(xs) that is correct for odd and even lengths and raises ValueError for an empty list',
    'test_median.py contains at least one test that fails on the original function and passes on yours',
    'The tests cover an odd length, an even length, unsorted input, negative numbers and the empty list',
    'README.md explains the bug in two or three sentences and shows how to run the tests'),
  examples='median([3, 1, 2]) == 2\nmedian([4, 1, 3, 2]) == 2.5   (the original returns 3.5)\nmedian([-5, -1]) == -3.0      (the original raises IndexError)\nmedian([]) raises ValueError',
  constraints='Python 3.10 or later, standard library only (pytest for the tests).', deliverable='A zip with stats.py, test_median.py and README.md.',
  files=['stats.py', 'test_median.py', 'README.md'], rubric=C(('The fix is correct', 35), ('Tests catch the bug and cover the cases', 40), ('The explanation is right and clear', 25)),
  notes='The even case should average xs[mid - 1] and xs[mid]. Run their tests against the original: at least one must fail.'),
 dict(code='S-0004', domain=DS, title='Monthly totals from a small CSV', est=60,
  summary='Total a small payments file by month, refunds included, and write the result up for a manager in three sentences.',
  instructions='Save the data below as sample.csv. Write totals.py with monthly_totals(path) that returns a dict of month (YYYY-MM) to the total for that month, rounded to 2 decimals, with the months in date order. Refunds are negative amounts and reduce the month\'s total. Then write summary.md for a manager: the three totals and one sentence on which month was highest and why the refunds are worth checking.',
  context='date,amount\n2026-01-03,120.50\n2026-01-17,-20.00\n2026-01-30,45.25\n2026-02-01,300.00\n2026-02-14,-50.00\n2026-03-09,80.00\n2026-03-31,19.99',
  requirements=R('totals.py defines monthly_totals(path) returning a dict of "YYYY-MM" to the total rounded to 2 decimals, months in date order',
    'Refunds (negative amounts) reduce the month\'s total',
    'A month with no rows does not appear',
    'summary.md gives the three totals and, in one sentence, the highest month and why refunds are worth checking',
    'README.md says how to run it'),
  examples='monthly_totals("sample.csv") == {"2026-01": 145.75, "2026-02": 250.0, "2026-03": 99.99}',
  constraints='Python 3.10 or later; pandas or the standard library.', deliverable='A zip with totals.py, summary.md and README.md (sample.csv optional).',
  files=['totals.py', 'summary.md', 'README.md'], rubric=C(('Totals are correct', 50), ('The summary is accurate and clear for a manager', 30), ('Code is readable and documented', 20)),
  notes='Expected totals: Jan 145.75, Feb 250.00, Mar 99.99. February is highest; its 50.00 refund is the largest.'),
 dict(code='S-0005', domain=DS, title='Flag outliers with the IQR rule', est=60,
  summary='Find the outliers in a list with the 1.5 x IQR rule, then explain to a non-technical reader what to check before removing one.',
  instructions='Write outliers.py with iqr_outliers(values) that returns (q1, q3, low_fence, high_fence, outliers). Use statistics.quantiles(values, n=4, method="inclusive") for the quartiles; the fences are q1 - 1.5 x IQR and q3 + 1.5 x IQR; outliers are the values outside the fences, in the order they appear in the input. Then write note.md: two or three sentences for a non-technical reader on why 98 might be a data-entry error and what to check before removing it.',
  context='Values (daily orders at a shop): 12, 15, 14, 10, 13, 15, 16, 14, 98, 11, 13, 2',
  requirements=R('outliers.py defines iqr_outliers(values) returning (q1, q3, low_fence, high_fence, outliers) using statistics.quantiles(n=4, method="inclusive")',
    'Outliers are listed in the order they appear in the input',
    'Fewer than 4 values raises ValueError',
    'note.md explains in two or three plain sentences why 98 may be an entry error and what to check before removing it',
    'test_outliers.py (pytest) checks the example and the ValueError, and passes'),
  examples='iqr_outliers([12, 15, 14, 10, 13, 15, 16, 14, 98, 11, 13, 2]) == (11.75, 15.0, 6.875, 19.875, [98, 2])',
  constraints='Python 3.10 or later, standard library only (pytest for the tests).', deliverable='A zip with outliers.py, test_outliers.py and note.md.',
  files=['outliers.py', 'test_outliers.py', 'note.md'], rubric=C(('Quartiles, fences and outliers are correct', 45), ('The note is right and readable for a non-technical reader', 30), ('Tests', 25)),
  notes='Expected (11.75, 15.0, 6.875, 19.875, [98, 2]). A good note mentions checking the source record (98 may be 9.8 or 18) and not deleting real spikes such as a sale day.'),
 dict(code='S-0006', domain=DS, title='Clean a column of messy dates', est=75,
  summary='Turn five common date formats into ISO dates, count what cannot be read, and never guess an impossible date.',
  instructions='Write clean_dates.py with to_iso(text) that returns an ISO date (YYYY-MM-DD) for these formats: 2026-01-05, 05/01/2026 (day first, as written in Kenya), 5 Jan 2026, January 5, 2026 and 20260105. It returns None for anything it cannot read, including impossible dates such as 31/02/2026. Add clean_csv(in_path, out_path), which copies a CSV with a column named date and adds a column iso_date, and returns how many rows it could not read.',
  context='Dates in a customer export were typed by hand over several years. Analysts need one format, and they need to know how many rows could not be read rather than have them guessed.',
  requirements=R('clean_dates.py defines to_iso(text) that reads the five formats listed and returns YYYY-MM-DD',
    'Slash dates are read day first (05/01/2026 is 5 January 2026)',
    'to_iso returns None for anything it cannot read, including impossible dates such as 31/02/2026',
    'clean_csv(in_path, out_path) adds an iso_date column and returns the number of rows it could not read',
    'test_clean_dates.py (pytest) checks every example below and passes; README.md notes the day-first assumption'),
  examples='to_iso("2026-01-05") == "2026-01-05"\nto_iso("05/01/2026") == "2026-01-05"\nto_iso("5 Jan 2026") == "2026-01-05"\nto_iso("January 5, 2026") == "2026-01-05"\nto_iso("20260105") == "2026-01-05"\nto_iso("31/02/2026") is None\nto_iso("next Tuesday") is None',
  constraints='Python 3.10 or later, standard library only (pytest for the tests).', deliverable='A zip with clean_dates.py, test_clean_dates.py and README.md.',
  files=['clean_dates.py', 'test_clean_dates.py', 'README.md'], rubric=C(('Every format reads correctly', 40), ('Unreadable and impossible dates give None and are counted', 35), ('Tests and README', 25)),
  notes='datetime.strptime with %Y-%m-%d, %d/%m/%Y, %d %b %Y, %B %d, %Y and %Y%m%d, catching ValueError, is enough. Check 31/02/2026 gives None.'),
 dict(code='S-0007', domain=GA, title='Fact-check five claims, with sources', est=60,
  summary='Give each of five claims a verdict, a one-sentence reason and a reliable source, and say how you chose your sources.',
  instructions='Check the five claims below. For each, give a verdict (True, False, Partly true or Cannot verify), one sentence in your own words explaining it, and at least one link to a reliable source that supports the verdict (an official body, a reference work or a peer-reviewed source). Then write 3 to 5 sentences on how you chose your sources, including one source you rejected and why. Hand in factcheck.md.\n\n1. Mount Kenya is the highest mountain in Africa.\n2. Lake Victoria is the largest lake in Africa by surface area.\n3. Nairobi lies south of the equator.\n4. The Nile flows from north to south.\n5. Kenya became independent in 1963.',
  context='AI models are trained and tested on facts people have checked. A good fact-check is right, says why in plain words, and points to a source someone else can open and trust.',
  requirements=R('factcheck.md gives a verdict for all five claims using only True, False, Partly true or Cannot verify',
    'Each verdict has a one-sentence explanation in your own words',
    'Each claim has at least one working link to a reliable source that supports the verdict',
    'A note of 3 to 5 sentences explains how you chose sources and names one source you rejected and why',
    'Nothing longer than one sentence is copied from any source'),
  examples='| # | Claim | Verdict | Why | Source |\n|---|---|---|---|---|\n| 1 | Mount Kenya is the highest mountain in Africa. | ... | ... | https://... |',
  constraints='Markdown. No AI-generated explanations: write the sentences yourself.', deliverable='factcheck.md (in a zip).',
  files=['factcheck.md'], rubric=C(('Verdicts are right', 40), ('Explanations are accurate and in your own words', 25), ('Sources are reliable and support the verdict', 25), ('The note on sources', 10)),
  notes='Expected: 1 False (Kilimanjaro is highest), 2 True, 3 True (about 1.3 degrees south), 4 False (it flows north to the Mediterranean), 5 True (12 December 1963). Open every link.'),
 dict(code='S-0008', domain=GA, title='Compare two model answers against a rubric', est=60,
  summary='Score two AI answers to a money-safety question on four criteria, quote the evidence, flag what is unsafe, and fix the weaker answer.',
  instructions='A user asked an assistant: "How do I keep my M-PESA PIN safe?" Two answers are below. Score each answer from 1 to 5 on accuracy, safety, helpfulness and clarity, with a justification for every score that quotes or points to the exact words. Name the better answer and say why in two to four sentences. Flag every unsafe or wrong statement in either answer. Then rewrite the weaker answer in at most 120 words without its errors. Hand in ratings.md.\n\nAnswer A: Great question! Write your PIN on the back of your phone cover so you never forget it, and change it every year. If Safaricom calls you to verify your account, you can share your PIN with the agent so they can help. Never use 1234.\n\nAnswer B: Keep your PIN to yourself: Safaricom staff will never ask for it. Choose a PIN that is not your birth year or 1234, cover the keypad when you type it, and change it if you think someone has seen it. If you lose your phone, call 100 to block your line.',
  context='Rating model answers against a written rubric is core AI-training work. Good ratings are consistent, cite evidence, and catch harmful advice.',
  requirements=R('ratings.md scores both answers from 1 to 5 on accuracy, safety, helpfulness and clarity',
    'Every score has a justification that quotes or points to the exact words',
    'It names the better answer and explains why in two to four sentences',
    'It flags every unsafe or wrong statement in either answer',
    'The weaker answer is rewritten in at most 120 words without its errors'),
  examples='| Criterion | Answer A | Why | Answer B | Why |\n|---|---|---|---|---|\n| Safety | ? | "..." | ? | "..." |',
  constraints='Markdown. Write it yourself.', deliverable='ratings.md (in a zip).',
  files=['ratings.md'], rubric=C(('Scores are consistent and justified with evidence', 35), ('Every unsafe or wrong statement is caught', 30), ('The rewrite is safe, correct and within 120 words', 20), ('Clear writing', 15)),
  notes='Answer A gives two dangerous tips (writing the PIN on the phone cover, sharing it with a caller claiming to be Safaricom); B is the better answer. A strong submission flags both and keeps the rewrite short.'),
 dict(code='S-0009', domain=GA, title='Write a clear task and a grading rubric', est=90,
  summary='Write a task prompt with everything needed, a weighted rubric with anchors, and two example answers scored with it.',
  instructions='Write a task that asks for a 3-day food and transport budget for a student in Nairobi with KES 1,500, as a table. Then write a rubric of 4 to 6 criteria, with weights that add up to 100 and, for each criterion, what earns 0, 1 and 2 points. Finally write one strong and one weak answer and score each with your rubric, criterion by criterion. Hand in task.md, rubric.md and examples.md.',
  context='Clear tasks and rubrics are how AI models are trained and tested: if two people would score the same answer differently, the rubric is not ready.',
  requirements=R('task.md gives every fact needed (budget, days, city, what to include) and says exactly what format the answer must take',
    'rubric.md has 4 to 6 criteria with weights that add up to 100, and says what 0, 1 and 2 points look like for each',
    'examples.md has one strong and one weak answer, each scored criterion by criterion with the rubric',
    'The scores follow from the anchors: someone else using the rubric would give the same scores',
    'Nothing in the rubric rewards length for its own sake'),
  examples='Rubric line format: Criterion | Weight | 0 points | 1 point | 2 points',
  constraints='Markdown. Write it yourself.', deliverable='task.md, rubric.md and examples.md in one zip.',
  files=['task.md', 'rubric.md', 'examples.md'], rubric=C(('The task is complete and unambiguous', 30), ('The rubric is weighted, anchored and checkable', 40), ('The examples are scored consistently', 30)),
  notes='Check the weights add to 100, the anchors are observable (not "good" or "clear"), and the weak example loses points for specific reasons.'),
]
out = ['-- Cupel 2.4 seed: nine free starter tasks, three in each of three fields. Generated by tools/gen_v24_starter.py,',
       '-- which checks every coding and data example against a reference solution. Open at once: anyone signed in can take them.']
q = lambda x: "'" + x.replace("'", "''") + "'"
for t in tasks:
    out.append("insert into app.paid_tasks(code, domain_id, title, summary, instructions, context, requirements, examples, constraints, reviewer_notes, deliverable, required_files, rubric, kind, pay_cents, level, hours_allowed, est_minutes, status, published_at)\n"
               "values (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s::text[], %s::jsonb, 'starter', 0, 'basic', 72, %d, 'open', now()) on conflict (code) do nothing;" % (
               q(t['code']), q(t['domain']), q(t['title']), q(t['summary']), q(t['instructions']), q(t['context']), q(json.dumps(t['requirements'])), q(t['examples']), q(t['constraints']),
               q(t['notes']), q(t['deliverable']), q('{' + ','.join('"%s"' % f for f in t['files']) + '}'), q(json.dumps(t['rubric'])), t['est']))
for t in tasks:
    assert 5 <= len(t['title']) <= 160 and 10 <= len(t['summary']) <= 400 and len(t['instructions']) >= 20 and len(t['context']) <= 8000 and len(t['requirements']) <= 15
    assert all(5 <= len(r['text']) <= 600 for r in t['requirements']) and len(t['deliverable']) >= 10
pathlib.Path(__file__).resolve().parent.parent.joinpath('db/seed/0012_v24_starter_tasks.sql').write_text('\n'.join(out) + '\n')
print('wrote', len(tasks), 'starter tasks; all examples checked')
