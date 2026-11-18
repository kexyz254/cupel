# Writes db/seed/0008_v22_task_drafts.sql: the first ten calibration tasks, as DRAFTS (the owner reviews and publishes them).
# Every example and expected answer below is computed here from a reference solution, so the task text cannot drift
# from what a correct submission produces. Run: python3 tools/gen_v22_tasks.py
import csv, io, json, math, pathlib, sqlite3
from datetime import date

def expect(cond, msg):
    if not cond: raise SystemExit('reference check failed: ' + msg)

T = []
def task(code, domain, level, pay, minutes, hours, title, summary, instructions, context, requirements, examples, constraints, deliverable, files, rubric, notes):
    expect(sum(w for _, w in rubric) == 100, code + ' weights must add to 100')
    T.append(dict(code=code, domain=domain, level=level, pay=pay, minutes=minutes, hours=hours, title=title, summary=summary, instructions=instructions, context=context,
                  requirements=requirements, examples=examples, constraints=constraints, deliverable=deliverable, files=files, rubric=rubric, notes=notes))

# ---- T-0001 totals per customer ----
sample1 = "customer,amount\nA,10\nB,5.50\n A,2.25\nC,abc\nB,0.25\n"
def totals(text):
    out = {}
    for r in csv.DictReader(io.StringIO(text)):
        try: amt = float(r['amount'])
        except (TypeError, ValueError): continue
        k = r['customer'].strip(); out[k] = round(out.get(k, 0) + amt, 2)
    return out
r1 = totals(sample1); expect(r1 == {'A': 12.25, 'B': 5.75}, 'T1'); expect(totals("customer,amount\n") == {}, 'T1 empty')
task('T-0001', 'software-engineering', 'basic', 300, 45, 24, 'Total the payments per customer in a CSV',
  'Read a payments CSV and return the total per customer, skipping malformed rows.',
  'Write solution.py with a function totals(path) that reads a CSV file with the header customer,amount and returns a dict that maps each customer to the total of their amounts.',
  'The file is a nightly export from a payments system. Most rows are clean, but some have a stray space before the name or an amount that is not a number.',
  ['solution.py defines totals(path) returning a dict of customer to total amount, each total rounded to 2 decimal places',
   'A file that has only the header row returns an empty dict',
   'Rows whose amount is not a number are skipped; the totals of the valid rows are still returned',
   'Customer names are trimmed, so " A" and "A" are the same customer',
   'test_solution.py has at least 4 tests that together cover R1 to R4 and run with python -m pytest',
   'README.md gives the exact command to run the tests and states any assumption you made'],
  'payments.csv:\n' + sample1 + '\ntotals("payments.csv") == ' + json.dumps(r1) + '\n(C appears only with an invalid amount, so C is not in the result.)',
  'Python 3.10 or later. Standard library only in solution.py; pytest is allowed for the tests.',
  'One zip with solution.py, test_solution.py and README.md.', ['solution.py', 'test_solution.py', 'README.md'],
  [('Correct totals on the example and the edge cases', 40), ('Tests cover the requirements and would catch a wrong implementation', 30), ('Bad rows are handled without crashing', 20), ('Clear README', 10)],
  'Run their tests, then try: a file with a byte-order mark, a negative amount (should be added), an empty amount field (skipped). Rounding should be round(x, 2), not string formatting.')

# ---- T-0002 ISO 8601 durations ----
import re
def parse_duration(s):
    m = re.fullmatch(r'P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?', s or '')
    if not m or s in ('P', '') or s.endswith('T'): raise ValueError(s)
    d, h, mi, se = (int(x) if x else 0 for x in m.groups())
    return d * 86400 + h * 3600 + mi * 60 + se
cases2 = {'PT1H30M': None, 'P1DT2H': None, 'PT45S': None, 'P2D': None, 'P0D': None}
for k in cases2: cases2[k] = parse_duration(k)
expect(cases2 == {'PT1H30M': 5400, 'P1DT2H': 93600, 'PT45S': 45, 'P2D': 172800, 'P0D': 0}, 'T2')
for bad in ['', 'PT', 'P1H', 'PT30M1H', '1D', 'P-1D', 'PT1.5H']:
    try: parse_duration(bad); raise SystemExit('T2 accepted ' + bad)
    except ValueError: pass
task('T-0002', 'software-engineering', 'standard', 500, 60, 48, 'Parse ISO 8601 durations into seconds',
  'Turn durations such as PT1H30M into a number of seconds, and refuse anything malformed.',
  'Write solution.py with a function parse_duration(text) that converts an ISO 8601 duration made of days, hours, minutes and seconds into a whole number of seconds.',
  'The durations come from a scheduling API. Only whole numbers and the units D, H, M and S are used; years, months and weeks never appear.',
  ['parse_duration handles any combination of days (D), hours (H), minutes (M) and seconds (S), in that order, with time units after T',
   'It returns the total as an int number of seconds',
   'It raises ValueError for: an empty string, a missing P, a T with no time units after it, units out of order, unknown units, negative numbers and fractions',
   '"P0D" returns 0',
   'test_solution.py has at least 8 tests, including at least 4 invalid inputs',
   'README.md gives the command to run the tests'],
  '\n'.join('parse_duration("%s") == %d' % (k, v) for k, v in cases2.items()) + '\nparse_duration("PT")      raises ValueError\nparse_duration("P1H")     raises ValueError   (hours need T)\nparse_duration("PT30M1H") raises ValueError   (out of order)',
  'Python 3.10 or later, standard library only (no isodate or dateutil).',
  'One zip with solution.py, test_solution.py and README.md.', ['solution.py', 'test_solution.py', 'README.md'],
  [('Correct results for valid durations', 40), ('Every invalid form in R3 is refused', 35), ('Tests are thorough and readable', 25)],
  'Try "P1DT", "PT0S", "P01D" (leading zero: accept), "pt1h" (lowercase: refuse unless they state otherwise), and very large numbers.')

# ---- T-0003 tests that expose a date bug ----
buggy3 = '''def days_between(a: str, b: str) -> int:
    """Whole days from date a to date b, both 'YYYY-MM-DD'. Negative if b is before a."""
    y1, m1, d1 = map(int, a.split('-'))
    y2, m2, d2 = map(int, b.split('-'))
    return (y2 - y1) * 365 + (m2 - m1) * 30 + (d2 - d1)'''
ns = {}; exec(buggy3, ns); bug = ns['days_between']
good = lambda a, b: (date.fromisoformat(b) - date.fromisoformat(a)).days
pairs3 = [('2024-02-28', '2024-03-01'), ('2024-01-01', '2025-01-01'), ('2026-03-15', '2026-03-01')]
rows3 = [(a, b, bug(a, b), good(a, b)) for a, b in pairs3]
expect(rows3[0][2:] == (3, 2) and rows3[1][2:] == (365, 366) and rows3[2][2:] == (-14, -14), 'T3 ' + str(rows3))
task('T-0003', 'software-engineering', 'standard', 600, 60, 48, 'Expose and fix the bugs in a date function',
  'Write tests that catch a broken days_between function, fix it, and explain each bug with evidence.',
  'The function below is in production and gives wrong answers. Write fixed.py with a correct days_between, tests that would have caught the original, and a short explanation of each bug.',
  'This is the code under test, exactly as it is in production:\n\n' + buggy3,
  ['fixed.py defines days_between(a, b) with the same name and arguments, correct for leap years, month lengths and dates in either order',
   'test_days.py has at least 6 tests and all of them pass against fixed.py',
   'At least 3 of those tests fail when fixed.py contains the original code (README.md shows how to check this)',
   'BUGS.md lists at least two distinct bugs, each with an input, the wrong result the original gives and the correct result',
   'README.md gives the commands to run the tests against fixed.py and against the original'],
  '\n'.join('days_between("%s", "%s"): original gives %d, correct is %d' % r for r in rows3[:2]) + '\n(The third case, "%s" to "%s", happens to give %d in both: a test like that alone would not catch the bug.)' % (rows3[2][0], rows3[2][1], rows3[2][3]),
  'Python 3.10 or later. Standard library only (datetime is fine).',
  'One zip with fixed.py, test_days.py, BUGS.md and README.md.', ['fixed.py', 'test_days.py', 'BUGS.md', 'README.md'],
  [('The tests actually catch the original bugs', 40), ('fixed.py is correct', 30), ('BUGS.md evidence is exact', 20), ('Clear instructions', 10)],
  'Paste the original into fixed.py and run their tests: at least 3 must fail. Check BUGS.md numbers against the examples: Feb 28 to Mar 1 2024 is 2 days.')

# ---- T-0004 deduplicate customers ----
cust = """id,name,email,phone,updated_at
1,Amina Otieno,amina.otieno@example.com,0712 345 678,2026-03-01
2,Amina Otieno,AMINA.OTIENO@example.com ,+254712345678,2026-05-10
3,Brian Kip,brian@example.org,0722-111-222,2026-01-20
4,Brian K.,,254722111222,2026-04-02
5,Carol Wanjiru,carol.w@example.net,0733 000 111,2026-02-14
6,Dan Mwangi,dan@example.com,0744 222 333,2026-06-30
7,Daniel Mwangi,dan.m@example.com,0744222333,2026-02-01
8,Daniel M.,dan.m@example.com,0755 999 000,2026-07-15
9,Esther Akinyi,esther@example.com,0766 123 456,2026-03-03
10,Esther A.,esther.akinyi@example.com,0711 000 222,2026-03-04
11,Faith Njeri,faith@example.com,,2026-01-01
12,Faith Njeri,,,2026-01-02
"""
def norm_email(e): return (e or '').strip().lower() or None
def norm_phone(p):
    d = re.sub(r'\D', '', p or '')
    if d.startswith('0') and len(d) == 10: d = '254' + d[1:]
    return d if len(d) == 12 and d.startswith('254') else None
rows4 = list(csv.DictReader(io.StringIO(cust)))
parent = {r['id']: r['id'] for r in rows4}
def find(x):
    while parent[x] != x: parent[x] = parent[parent[x]]; x = parent[x]
    return x
seen = {}
for r in rows4:
    for key in [('e', norm_email(r['email'])), ('p', norm_phone(r['phone']))]:
        if key[1] is None: continue
        if key in seen: parent[find(r['id'])] = find(seen[key])
        else: seen[key] = r['id']
groups = {}
for r in rows4: groups.setdefault(find(r['id']), []).append(r)
expect(len(groups) == 8, 'T4 groups %d' % len(groups))
merges = sorted(sorted(int(r['id']) for r in g) for g in groups.values() if len(g) > 1)
expect(merges == [[1, 2], [3, 4], [6, 7, 8]], 'T4 merges ' + str(merges))
kept = sorted(max(g, key=lambda r: r['updated_at'])['id'] for g in groups.values())
task('T-0004', 'data-science', 'advanced', 800, 90, 48, 'Deduplicate customer records',
  'Merge duplicate customers that share an email or a phone number, and document every merge.',
  'Write dedupe.py that reads customers.csv (below) and writes customers_clean.csv with one row per real customer, and RULES.md explaining the rules and listing every merge.',
  'The records come from two sign-up forms that were never connected. People typed emails in different cases and phone numbers in different formats. Two names alone never prove two records are the same person.',
  ['dedupe.py reads customers.csv and writes customers_clean.csv',
   'Two records are the same customer if their normalised emails match or their normalised phone numbers match. Normalise emails by trimming and lower-casing; normalise Kenyan phone numbers to 2547XXXXXXXX (or 2541XXXXXXXX), from formats such as 07XX XXX XXX, +2547XXXXXXXX and 2547XXXXXXXX. Empty values never match',
   'Matching is transitive: if A matches B by email and B matches C by phone, A, B and C are one customer',
   'For each customer the output keeps the record with the latest updated_at, with the original columns in the original order plus a last column merged_ids listing every source id in the group, joined by ;',
   'Names are never used to decide a match',
   'RULES.md states each normalisation rule and lists every merge as a group of ids',
   'On the example file the output has exactly the number of rows the rules produce, and README.md states that number'],
  'customers.csv:\n' + cust,
  'Python 3.10 or later, standard library only.',
  'One zip with dedupe.py, customers_clean.csv, RULES.md and README.md.', ['dedupe.py', 'customers_clean.csv', 'RULES.md', 'README.md'],
  [('Correct groups, including the transitive one', 45), ('Correct kept record and merged_ids', 25), ('Rules are stated precisely', 20), ('Code is clear', 10)],
  'Expected: %d customers. Merged groups (ids): %s. Kept ids: %s. Record 12 (Faith, no email, no phone) must NOT merge with 11 by name; 9 and 10 do not match (different email and phone).' % (len(groups), merges, ', '.join(kept)))

# ---- T-0005 SQL monthly active users and retention ----
events = [(1, '2026-01-03'), (1, '2026-02-10'), (2, '2026-01-15'), (2, '2026-01-20'), (3, '2026-01-28'), (3, '2026-03-02'), (4, '2026-02-01'), (4, '2026-02-15'),
          (5, '2026-01-09'), (5, '2026-02-27'), (6, '2026-03-11'), (7, '2026-02-14'), (7, '2026-03-14'), (8, '2025-12-30'), (8, '2026-01-02')]
db = sqlite3.connect(':memory:'); db.execute('create table events(user_id integer not null, event_date text not null)'); db.executemany('insert into events values (?, ?)', events)
mau = db.execute("select substr(event_date, 1, 7) as month, count(distinct user_id) as active_users from events group by month order by month").fetchall()
ret = db.execute("""with firsts as (select user_id, min(event_date) as first_date from events group by user_id),
  cohort as (select user_id from firsts where substr(first_date, 1, 7) = '2026-01')
  select round(100.0 * count(distinct e.user_id) / (select count(*) from cohort), 1) from cohort c left join events e on e.user_id = c.user_id and substr(e.event_date, 1, 7) = '2026-02'""").fetchone()[0]
expect(mau == [('2025-12', 1), ('2026-01', 5), ('2026-02', 4), ('2026-03', 3)], 'T5 mau ' + str(mau)); expect(ret == 50.0, 'T5 retention %s' % ret)
inserts = 'insert into events values\n' + ',\n'.join("  (%d, '%s')" % e for e in events) + ';'
task('T-0005', 'data-science', 'standard', 800, 75, 48, 'SQL: monthly active users and January retention',
  'Write two SQLite queries over an events table and report their results exactly.',
  'Using the events table below, write queries.sql with two queries: monthly active users, and the share of the January 2026 cohort that came back in February 2026. Put the outputs in results.md.',
  'Each row is one event by one user on one day. A user is active in a month if they have at least one event in it. A user belongs to the January 2026 cohort if their first ever event is in January 2026.',
  ['queries.sql runs on SQLite 3 against the schema and data below without errors',
   'Query 1 returns month as YYYY-MM and the number of distinct active users, for every month in the data, oldest first',
   'Query 2 returns the percentage of the January 2026 cohort with at least one event in February 2026, rounded to one decimal',
   'Users whose first event is before January 2026 are not in the cohort, even if they were active in January',
   'results.md shows both outputs, and the numbers match what the queries return on this data',
   'Each query has a comment explaining its steps'],
  'create table events(user_id integer not null, event_date text not null);\n' + inserts,
  'SQLite 3 only: no extensions, no other database.',
  'One zip with queries.sql and results.md.', ['queries.sql', 'results.md'],
  [('Query 1 is correct', 35), ('Query 2 is correct, including the cohort rule', 40), ('Results match and are clearly shown', 15), ('Comments explain the steps', 10)],
  'Expected: monthly active users %s; January cohort retention %.1f%% (cohort is users 1, 2, 3 and 5; user 8 started in December and must be excluded). Run their file with sqlite3 :memory: < queries.sql after loading the data.' % (mau, ret))

# ---- T-0006 pagination off-by-one ----
buggy6 = '''def page(items, page_number, page_size):
    """Return the items on page page_number (pages start at 1)."""
    start = page_number * page_size
    end = start + page_size
    return items[start:end]

def total_pages(n_items, page_size):
    return n_items // page_size'''
def page(items, n, size):
    if n < 1 or size < 1: raise ValueError
    return items[(n - 1) * size:n * size]
def total_pages(n, size): return math.ceil(n / size) if n else 0
expect(page(list(range(10)), 1, 3) == [0, 1, 2] and page(list(range(10)), 4, 3) == [9] and total_pages(10, 3) == 4 and total_pages(0, 3) == 0 and page([], 1, 3) == [], 'T6')
task('T-0006', 'software-engineering', 'basic', 400, 40, 24, 'Fix the off-by-one errors in a pagination helper',
  'Two small functions return the wrong page and the wrong page count. Fix them and prove it.',
  'Fix the two functions below in solution.py, keeping their names and arguments, add the input checks in the requirements, and write tests.',
  'Code under test, as it is now:\n\n' + buggy6,
  ['page() returns the right items for pages that start at 1, including a last page that is only partly full',
   'total_pages(n_items, page_size) returns the number of pages needed, and 0 when there are no items',
   'page() raises ValueError when page_number or page_size is below 1',
   'test_solution.py has at least 5 tests, including the last partial page and an empty list',
   'FIX.md explains each of the two bugs in no more than two sentences'],
  'page(list(range(10)), 1, 3) == [0, 1, 2]\npage(list(range(10)), 4, 3) == [9]\ntotal_pages(10, 3) == 4\ntotal_pages(0, 3) == 0\npage([], 1, 3) == []',
  'Python 3.10 or later, standard library only.',
  'One zip with solution.py, test_solution.py and FIX.md.', ['solution.py', 'test_solution.py', 'FIX.md'],
  [('Both functions are correct', 50), ('Input checks and tests', 35), ('FIX.md is precise', 15)],
  'Check page beyond the end (page 5 of 10 items at size 3 returns []), and that total_pages does not use floating point badly for large numbers (integer ceil is better).')

# ---- T-0007 sliding window rate limiter ----
class RL:
    def __init__(s, limit, window, clock): s.l, s.w, s.c, s.h = limit, window, clock, {}
    def allow(s, k):
        now = s.c(); q = [t for t in s.h.get(k, []) if t > now - s.w]
        if len(q) < s.l: q.append(now); s.h[k] = q; return True
        s.h[k] = q; return False
clk = [0.0]; rl = RL(2, 10, lambda: clk[0]); seq = []
for t in [0, 1, 5, 10, 10.5, 11]:
    clk[0] = t; seq.append((t, rl.allow('a')))
expect([x[1] for x in seq] == [True, True, False, True, False, True], 'T7 ' + str(seq))
task('T-0007', 'software-engineering', 'advanced', 1200, 120, 72, 'Build a sliding-window rate limiter',
  'A rate limiter that allows at most N calls per key in any rolling window, testable without sleeping.',
  'Write ratelimit.py with a class RateLimiter(limit, window_seconds, clock=time.monotonic) and a method allow(key) that returns True if the call is allowed and records it, or False if it is refused.',
  'An API gateway uses this to protect a slow service. Fixed per-minute buckets let bursts through at the boundaries, so the window must slide: a call at time t counts the calls recorded in the half-open interval (t - window_seconds, t].',
  ['allow(key) permits at most limit calls per key in any interval (t - window_seconds, t], so a call exactly window_seconds after an earlier one no longer counts that earlier one',
   'Different keys are limited independently',
   'The clock is injectable, and the tests use a fake clock instead of sleeping',
   'Memory per key stays bounded by limit: old timestamps are dropped',
   'allow() is safe to call from several threads at once (use a lock), and README.md says how',
   'test_ratelimit.py has at least 6 tests, including the exact-boundary case in the example',
   'README.md states the time and memory cost of allow()'],
  'RateLimiter(limit=2, window_seconds=10, clock=fake), one key:\n' + '\n'.join('t=%-4s allow() -> %s' % (('%g' % t), a) for t, a in seq),
  'Python 3.10 or later, standard library only.',
  'One zip with ratelimit.py, test_ratelimit.py and README.md.', ['ratelimit.py', 'test_ratelimit.py', 'README.md'],
  [('Correct sliding-window behaviour, including the boundary', 40), ('Bounded memory and thread safety', 25), ('Tests use a fake clock and cover the cases', 25), ('README is accurate', 10)],
  'Run the example sequence: True, True, False, True, False, True. A fixed-bucket implementation will get t=10.5 wrong. Check for a lock around read-modify-write and a deque or pruning.')

# ---- T-0008 data quality report ----
sensor = """station,date,temp,unit,humidity
NBO-1,2026-04-01,21.4,C,64
NBO-1,2026-04-02,70.5,F,58
NBO-1,02/04/2026,21.0,C,59
NBO-2,2026-04-01,19.8,C,71
NBO-2,2026-04-01,19.8,C,71
NBO-2,2026-04-02,,C,70
NBO-2,2026-04-03,20.6,C,104
MSA-1,2026-04-01,86.0,F,80
MSA-1,2026-04-02,29.9,C,78
MSA-1,03/04/2026,30.4,C,77
MSA-1,2026-04-04,31.0,c,-3
KSM-1,2026-04-01,23.5,C,66
KSM-1,2026-04-02,74.3,F,62
"""
rows8 = list(csv.reader(io.StringIO(sensor)))[1:]
issues = {'dup': [], 'missing_temp': [], 'bad_humidity': [], 'fahrenheit': [], 'date_format': [], 'unit_case': []}
seen8 = set(); clean = []
for i, r in enumerate(rows8, start=2):
    st, d, tp, u, h = r
    if tuple(r) in seen8: issues['dup'].append(i); continue
    seen8.add(tuple(r))
    if u == 'F': issues['fahrenheit'].append(i)
    if u not in ('C', 'F'): issues['unit_case'].append(i)
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', d): issues['date_format'].append(i)
    if tp == '': issues['missing_temp'].append(i); continue
    if not (0 <= float(h) <= 100): issues['bad_humidity'].append(i); continue
    dd = d if '-' in d[:5] else '-'.join(reversed(d.split('/')))
    t = float(tp); t = (t - 32) * 5 / 9 if u.upper() == 'F' else t
    clean.append((st, dd, round(t, 1), int(h)))
expect(len(clean) == 9 and issues['dup'] == [6] and issues['missing_temp'] == [7] and issues['bad_humidity'] == [8, 12], 'T8 %d %s' % (len(clean), issues))
task('T-0008', 'data-science', 'standard', 1000, 90, 48, 'Data quality report and cleaning for sensor readings',
  'Find every data problem in a small sensor file, report it by row, and produce a clean file.',
  'Write clean.py to turn readings.csv (below) into clean.csv, and report.md listing every problem you found with the row numbers affected.',
  'Weather stations upload daily readings. Some stations report Fahrenheit, one used day/month/year dates, one upload was sent twice, and some sensors misbehaved. Row numbers count the header as row 1.',
  ['report.md lists every problem type with the row numbers affected, counting the header as row 1',
   'clean.csv has all temperatures in Celsius rounded to 1 decimal, and a unit column is no longer needed',
   'An exact duplicate row appears only once in clean.csv',
   'Rows with a missing temperature, or humidity outside 0 to 100, are removed and listed in report.md',
   'All dates in clean.csv are YYYY-MM-DD; DD/MM/YYYY dates are converted, not dropped',
   'Units are read case-insensitively (c is Celsius)',
   'report.md states the final number of rows in clean.csv'],
  'readings.csv:\n' + sensor,
  'Python 3.10 or later, standard library only.',
  'One zip with clean.py, clean.csv and report.md.', ['clean.py', 'clean.csv', 'report.md'],
  [('Every problem found, with correct row numbers', 40), ('clean.csv is correct', 40), ('Report is clear and complete', 20)],
  'Expected clean.csv: %d rows. Problems by row: duplicate %s; missing temperature %s; humidity out of range %s; Fahrenheit %s; DD/MM/YYYY dates %s; lower-case unit %s. Example: row 3 (70.5 F) becomes 21.4 C.' % (len(clean), issues['dup'], issues['missing_temp'], issues['bad_humidity'], issues['fahrenheit'], issues['date_format'], issues['unit_case']))

# ---- T-0009 review AI-written code ----
code9 = '''def median(values):
    """Median of a list of numbers."""
    values.sort()
    mid = len(values) // 2
    return values[mid]

def test_median_odd():
    assert median([3, 1, 2]) == 2

def test_median_sorted():
    assert median([1, 2, 3, 4, 5]) == 3'''
ns9 = {}; exec(code9, ns9); m9 = ns9['median']
expect(m9([1, 2, 3, 4]) == 3, 'T9 even'); x = [3, 1, 2]; m9(x); expect(x == [1, 2, 3], 'T9 mutation')
task('T-0009', 'software-engineering', 'standard', 600, 60, 48, 'Review an AI-written function and its tests',
  'Find what is wrong with a median function and its tests, with evidence and exact fixes.',
  'An AI assistant wrote the function and tests below, and they pass. Review them the way a Cupel auditor would: findings with evidence and fixes, then fixed code and better tests.',
  'Code and tests under review:\n\n' + code9,
  ['findings.md lists at least 3 distinct defects in median(), each with an input, the actual result and the expected result',
   'findings.md has at least one finding about the tests themselves: what they fail to catch and why they still pass',
   'Every finding has a severity (high, medium or low) and an exact fix',
   'fixed.py fixes every defect listed in findings.md without changing the function name or argument',
   'test_fixed.py has at least one test per defect; each fails on the original code and passes on fixed.py'],
  'For example, median([1, 2, 3, 4]) returns %d with the original code. What should it return, and what else is wrong?' % m9([1, 2, 3, 4]),
  'Python 3.10 or later, standard library only. Decide and state what median([]) should do.',
  'One zip with findings.md, fixed.py and test_fixed.py.', ['findings.md', 'fixed.py', 'test_fixed.py'],
  [('Defects found are real and complete', 40), ('Evidence and fixes are exact', 30), ('Tests prove each defect', 30)],
  'Expected defects: even-length lists (returns upper middle: [1,2,3,4] gives 3, should be 2.5); sorts the caller\'s list in place; empty list raises IndexError instead of a clear error. Test gaps: no even case, no check that the input is unchanged, no empty case.')

# ---- T-0010 write a task with a shortcut-proof verifier ----
task('T-0010', 'software-engineering', 'expert', 1500, 180, 96, 'Write a coding task whose tests resist shortcuts',
  'Author a small benchmark-style coding task with a reference solution and a verifier that rejects two plausible shortcuts.',
  'Design a small coding task of your own (for example a parser, a scheduler rule or a data transform). Write it the way Cupel tasks are written, with a reference solution, a test suite that verifies it, and two wrong solutions that a weak test suite would accept but yours rejects.',
  'This is the work Cupel audits for AI labs: tasks whose tests pass wrong solutions are worthless for training and evaluation. Common shortcuts are hard-coding the visible examples, ignoring an edge case the text states, and returning a value of the right type without computing it.',
  ['task.md states the problem, numbered requirements and at least 3 examples, and the tests check nothing the text does not state',
   'solution.py passes every test in test_solution.py',
   'shortcuts/ has exactly two plausible wrong solutions, each starting with a comment that names the shortcut it takes',
   'test_solution.py fails against both shortcut solutions, and README.md shows the commands to check this',
   'The tests are deterministic: no network, no timing, and no randomness without a fixed seed',
   'VERIFIER.md explains in under 200 words why the tests catch each shortcut'],
  'A shortcut solution might be:\n\n# shortcut: hard-codes the examples from task.md\ndef solve(x):\n    return {"abc": 3, "": 0}.get(x, 0)',
  'Python 3.10 or later, standard library only, plus pytest for the tests.',
  'One zip with task.md, solution.py, test_solution.py, shortcuts/ (two files), VERIFIER.md and README.md.', ['task.md', 'solution.py', 'test_solution.py', 'VERIFIER.md', 'README.md'],
  [('The task is clear and fully specified', 25), ('The verifier is correct and rejects both shortcuts', 40), ('The shortcuts are plausible, not strawmen', 20), ('Determinism and explanation', 15)],
  'Run: pytest against solution.py (all pass), then swap in each shortcut (must fail). Look for hidden requirements in the tests that task.md does not state: that is the most common defect.')

# ---- emit SQL ----
def lit(s): return "$q$" + s.replace('$q$', '') + "$q$"
out = ["-- Cupel 2.2: the first ten calibration tasks, as drafts. The owner reviews, edits and publishes each one.",
       "-- Generated by tools/gen_v22_tasks.py, which checks every example against a reference solution. Total pay if all are accepted: $%.2f." % (sum(t['pay'] for t in T) / 100)]
for t in T:
    req = [{'id': 'R%d' % (i + 1), 'text': r} for i, r in enumerate(t['requirements'])]
    rub = [{'id': 'c%d' % (i + 1), 'criterion': c, 'weight': w} for i, (c, w) in enumerate(t['rubric'])]
    out.append("insert into app.paid_tasks(code, domain_id, title, summary, instructions, context, requirements, examples, constraints, reviewer_notes, deliverable, required_files, rubric, kind, pay_cents, level, hours_allowed, est_minutes, status)\nvalues (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s::text[], %s::jsonb, 'practice', %d, %s, %d, %d, 'draft') on conflict (code) do nothing;" % (
        lit(t['code']), lit(t['domain']), lit(t['title']), lit(t['summary']), lit(t['instructions']), lit(t['context']), lit(json.dumps(req)), lit(t['examples']), lit(t['constraints']), lit(t['notes']),
        lit(t['deliverable']), lit('{' + ','.join('"%s"' % f for f in t['files']) + '}'), lit(json.dumps(rub)), t['pay'], lit(t['level']), t['hours'], t['minutes']))
out.append("select setval('app.paid_task_code_seq', greatest((select max(substr(code, 3)::int) from app.paid_tasks), 1));")
p = pathlib.Path(__file__).resolve().parent.parent / 'db' / 'seed' / '0008_v22_task_drafts.sql'
p.write_text('\n'.join(out) + '\n')
print('wrote', p.name, len(T), 'tasks, total $%.2f' % (sum(t['pay'] for t in T) / 100))
