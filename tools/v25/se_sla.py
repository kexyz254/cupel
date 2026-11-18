# S-0010: business-hours SLA deadlines (reference solution and task text).
from datetime import datetime, timedelta, timezone, date, time
from common import task, R, C, expect

NBO = timezone(timedelta(hours=3))
HOLIDAYS = ['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-01', '2026-06-01', '2026-10-10', '2026-10-20', '2026-12-12', '2026-12-25', '2026-12-26',
            '2027-01-01', '2027-03-26', '2027-03-29', '2027-05-01', '2027-06-01', '2027-10-10', '2027-10-20', '2027-12-12', '2027-12-25', '2027-12-26']
LISTED = {date.fromisoformat(d) for d in HOLIDAYS}

def off_days():
    off = set(LISTED)
    for d in sorted(LISTED):
        if d.weekday() == 6:   # Sunday: the next weekday that is not a listed holiday is also off
            n = d + timedelta(days=1)
            while n.weekday() >= 5 or n in LISTED:
                n += timedelta(days=1)
            off.add(n)
    return off
OFF = off_days()
WINDOWS = [(time(8, 0), time(13, 0)), (time(14, 0), time(17, 0))]

def business_day(d):
    return d.weekday() < 5 and d not in OFF

def parse(s):
    if not isinstance(s, str):
        raise ValueError('opened_at must be a string')
    t = datetime.fromisoformat(s.replace('Z', '+00:00'))
    if t.tzinfo is None:
        raise ValueError('opened_at needs a UTC offset')
    return t.astimezone(NBO)

def deadline(opened_at, minutes):
    if isinstance(minutes, bool) or not isinstance(minutes, int) or minutes < 0:
        raise ValueError('minutes must be a whole number of 0 or more')
    t = parse(opened_at)
    left = timedelta(minutes=minutes)
    while True:
        d = t.date()
        if business_day(d):
            for a, b in WINDOWS:
                start = datetime.combine(d, a, NBO); end = datetime.combine(d, b, NBO)
                if t >= end:
                    continue
                cur = max(t, start)
                if left <= end - cur:
                    return (cur + left).strftime('%Y-%m-%dT%H:%M:%S+03:00')
                left -= end - cur
                t = end
        t = datetime.combine(d + timedelta(days=1), time(0, 0), NBO)

# ---- the holiday rule as stated: Saturday holidays move nowhere; Sunday ones add the next free weekday ----
expect(date(2027, 12, 13) in OFF and date(2027, 12, 27) in OFF and date(2027, 10, 11) in OFF, 'Sunday substitutes')
expect(date(2026, 12, 14) not in OFF and date(2027, 5, 3) not in OFF and date(2026, 10, 12) not in OFF, 'no Saturday substitutes')
expect([date.fromisoformat(d).strftime('%a') for d in ['2026-12-12', '2027-05-01', '2027-12-12', '2027-12-25', '2027-12-26', '2027-10-10']] == ['Sat', 'Sat', 'Sun', 'Sat', 'Sun', 'Sun'], 'weekdays of the list')

CHALLENGE = [('2026-12-11T16:30:00Z', 30), ('2026-12-24T12:45:00+03:00', 15), ('2026-12-24T16:00:00+03:00', 120), ('2027-12-10T15:00:00+03:00', 300),
             ('2027-12-24T09:00:00Z', 600), ('2026-10-09T13:00:00+03:00', 0), ('2026-04-02T23:59:59-05:00', 1), ('2027-10-08T16:59:30+03:00', 1),
             ('2026-12-31T08:00:00+03:00', 2400), ('2026-06-01T10:00:00+03:00', 45), ('2027-05-01T09:00:00+03:00', 10), ('2026-03-02T13:30:00+03:00', 31)]
ANS = [deadline(a, m) for a, m in CHALLENGE]
expect(ANS == ['2026-12-14T08:30:00+03:00', '2026-12-24T13:00:00+03:00', '2026-12-28T09:00:00+03:00', '2027-12-14T11:00:00+03:00',
               '2027-12-28T15:00:00+03:00', '2026-10-09T14:00:00+03:00', '2026-04-07T08:01:00+03:00', '2027-10-12T08:00:30+03:00',
               '2027-01-07T17:00:00+03:00', '2026-06-02T08:45:00+03:00', '2027-05-03T08:10:00+03:00', '2026-03-02T14:31:00+03:00'], 'hand-checked answers: ' + repr(ANS))
EXAMPLES = [('2026-11-16T09:00:00+03:00', 90), ('2026-11-16T16:30:00+03:00', 60), ('2026-11-20T12:00:00+03:00', 0)]
EX = [deadline(a, m) for a, m in EXAMPLES]
expect(EX == ['2026-11-16T10:30:00+03:00', '2026-11-17T08:30:00+03:00', '2026-11-20T12:00:00+03:00'], 'examples ' + repr(EX))
HIDDEN = [('2026-12-24T16:59:59+03:00', 0), ('2026-12-24T17:00:00+03:00', 0), ('2027-12-24T13:00:00+03:00', 180), ('2026-12-31T23:00:00+00:00', 1),
          ('2027-03-25T16:00:00+03:00', 61), ('2026-11-16T07:59:59+03:00', 300)]
HID = [deadline(a, m) for a, m in HIDDEN]
for bad in [('2026-11-16T09:00:00', 5), ('2026-11-16T09:00:00+03:00', -1), ('2026-11-16T09:00:00+03:00', True), ('2026-11-16T09:00:00+03:00', 1.5), ('next Monday', 5)]:
    try:
        deadline(*bad); expect(False, 'accepted ' + repr(bad))
    except ValueError:
        pass

REF = '''from datetime import datetime, timedelta, timezone, date, time
NBO = timezone(timedelta(hours=3))
HOLIDAYS = [...]  # the 20 dates from the task
LISTED = {date.fromisoformat(d) for d in HOLIDAYS}
OFF = set(LISTED)
for d in sorted(LISTED):
    if d.weekday() == 6:                       # Sunday holiday: next weekday that is not listed is off too
        n = d + timedelta(days=1)
        while n.weekday() >= 5 or n in LISTED: n += timedelta(days=1)
        OFF.add(n)
WINDOWS = [(time(8), time(13)), (time(14), time(17))]

def deadline(opened_at, minutes):
    if isinstance(minutes, bool) or not isinstance(minutes, int) or minutes < 0: raise ValueError("minutes")
    t = datetime.fromisoformat(opened_at.replace("Z", "+00:00"))
    if t.tzinfo is None: raise ValueError("needs a UTC offset")
    t = t.astimezone(NBO); left = timedelta(minutes=minutes)
    while True:
        d = t.date()
        if d.weekday() < 5 and d not in OFF:
            for a, b in WINDOWS:
                start, end = datetime.combine(d, a, NBO), datetime.combine(d, b, NBO)
                if t >= end: continue
                cur = max(t, start)
                if left <= end - cur: return (cur + left).strftime("%Y-%m-%dT%H:%M:%S+03:00")   # <= : ends AT 13:00 or 17:00
                left -= end - cur; t = end
        t = datetime.combine(d + timedelta(days=1), time(0), NBO)'''

why = ['1. 19:30 Friday local; Sat 12 Dec (Jamhuri, a Saturday: no substitute), Sun 13; Monday 14 Dec is a normal day -> 08:30.',
       '2. 12:45 + 15 min lands exactly on 13:00: the deadline is 13:00, not 14:00.',
       '3. 60 min on Thu 24 Dec; 25 Dec holiday (Fri), weekend, so 60 more from Mon 28 Dec 08:00 -> 09:00.',
       '4. 120 min Fri 10 Dec 2027; Sun 12 Dec is Jamhuri Day so Mon 13 Dec is off; Tue 14: 180 more -> 11:00.',
       '5. 09:00Z = 12:00 local Fri 24 Dec 2027: 60 + 180 = 240; Sat 25 and Sun 26 are holidays; Boxing Day on Sunday makes Mon 27 off; Tue 28: 300 + 60 -> 15:00.',
       '6. Exactly 13:00 is outside (half-open window), 0 minutes -> start of the next window, 14:00.',
       '7. 23:59:59-05:00 = 07:59:59 local on Good Friday 3 Apr 2026; Easter Monday 6 Apr off too -> Tue 7 Apr 08:01.',
       '8. 30 seconds left on Fri 8 Oct 2027; Sun 10 Oct holiday makes Mon 11 off -> Tue 12 Oct 08:00:30.',
       '9. 2400 min = 5 full days; 1 Jan 2027 off; the fifth day ends exactly at 17:00 on Thu 7 Jan -> 17:00, not Fri 08:00.',
       '10. Madaraka Day Mon 1 Jun 2026 -> Tue 2 Jun 08:45.',
       '11. 1 May 2027 is a Saturday: no substitute day, Mon 3 May is a normal day -> 08:10.',
       '12. Opened in the lunch break: the clock starts at 14:00 -> 14:31.']

SOLUTION = ('HIDDEN SOLUTION, S-0010 (administrators only)\n\nExpected answers.txt, one line per challenge input, in order:\n' + '\n'.join(ANS) +
    '\n\nWhy each one:\n' + '\n'.join(why) +
    '\n\nHidden cases to check in their code or tests (input -> expected):\n' + '\n'.join('%s, %d -> %s' % (a, m, r) for (a, m), r in zip(HIDDEN, HID)) +
    '\nValueError for: a time with no offset, minutes -1, minutes True, minutes 1.5, text that is not a time.' +
    '\n\nCommon wrong answers (what weak work and AI models tend to produce):\n- Rolling to the next window when the time runs out exactly at 13:00 or 17:00 (cases 2 and 9).\n'
    '- Substituting a Saturday holiday with Monday (cases 1 and 11), or not substituting the Sunday ones (cases 4, 5 and 8).\n'
    '- Counting 1 Jan 2027 as a working day, or forgetting that the opened time can be in another offset (cases 1, 5 and 7).\n'
    '- Treating 13:00 or 17:00 as inside the window (case 6).\n\nA strong answer: windows half-open, Decimal-free timedelta arithmetic, '
    'off-days computed once from the list, tests named after each rule, README with the command.\n\nReference implementation:\n' + REF)

task(code='S-0010', domain='software-engineering', kind='starter', level='advanced', minutes=180, hours=168,
  title='Business-hours SLA deadlines across holidays and time zones',
  summary='Compute support-ticket deadlines that count only Nairobi business hours, skip lunch, weekends and public holidays (with the Sunday substitute rule), and land exactly on window ends.',
  instructions='''Write sla.py with a function deadline(opened_at, minutes) that returns when a support ticket's response is due.

The rules, all of which matter:
1. opened_at is an ISO 8601 date and time with a UTC offset or Z, for example "2026-12-11T16:30:00Z" or "2026-12-11T19:30:00+03:00". A time without an offset raises ValueError.
2. minutes is a whole number, 0 or more. Anything else (negative, a float, True or False) raises ValueError.
3. Business time is Nairobi local time (UTC+03:00 all year; Kenya has no daylight saving).
4. On a business day the clock runs from 08:00 to 13:00 and from 14:00 to 17:00. Windows are half-open: a moment at exactly 13:00 or exactly 17:00 is outside the window.
5. Business days are Monday to Friday, except the holidays in the list below. If a listed holiday falls on a Sunday, the next weekday that is not itself a listed holiday is also off. A holiday on a Saturday has no substitute.
6. The clock starts at opened_at if that moment is inside a window, otherwise at the start of the next window. The deadline is the moment when exactly `minutes` minutes of business time have passed.
7. If the time runs out exactly at the end of a window (13:00 or 17:00), the deadline is that moment, not the start of the next window.
8. With minutes = 0, the deadline is opened_at if it is inside a window, otherwise the start of the next window.
9. Return the deadline in Nairobi time as "YYYY-MM-DDTHH:MM:SS+03:00", keeping seconds.

Use exactly this holiday list, even where a real gazette differs:
2026-01-01, 2026-04-03, 2026-04-06, 2026-05-01, 2026-06-01, 2026-10-10, 2026-10-20, 2026-12-12, 2026-12-25, 2026-12-26,
2027-01-01, 2027-03-26, 2027-03-29, 2027-05-01, 2027-06-01, 2027-10-10, 2027-10-20, 2027-12-12, 2027-12-25, 2027-12-26

Then run your function on the twelve challenge inputs below and write the twelve results to answers.txt, one per line, in the same order. Add test_sla.py (pytest) with tests for every rule above, and README.md with the command that runs them.''',
  context='''A Nairobi support team promises a first response within a number of business minutes. Customers write from many time zones, and the contract counts only the team's working hours. Disputes about missed deadlines are settled by this function, so every edge matters: lunch, the end of the day, a weekend after a holiday, a holiday on a Sunday.

Challenge inputs (opened_at, minutes), for answers.txt:
1. 2026-12-11T16:30:00Z, 30
2. 2026-12-24T12:45:00+03:00, 15
3. 2026-12-24T16:00:00+03:00, 120
4. 2027-12-10T15:00:00+03:00, 300
5. 2027-12-24T09:00:00Z, 600
6. 2026-10-09T13:00:00+03:00, 0
7. 2026-04-02T23:59:59-05:00, 1
8. 2027-10-08T16:59:30+03:00, 1
9. 2026-12-31T08:00:00+03:00, 2400
10. 2026-06-01T10:00:00+03:00, 45
11. 2027-05-01T09:00:00+03:00, 10
12. 2026-03-02T13:30:00+03:00, 31''',
  requirements=R('sla.py defines deadline(opened_at, minutes) that returns the deadline as "YYYY-MM-DDTHH:MM:SS+03:00" in Nairobi time',
    'Inputs in any UTC offset or Z are converted to Nairobi time first; a time without an offset, and minutes that are negative, not an int, or a bool, raise ValueError',
    'Only 08:00 to 13:00 and 14:00 to 17:00 on business days count, with windows half-open (exactly 13:00 and 17:00 are outside)',
    'Weekends and the listed holidays are skipped; a Sunday holiday also makes the next weekday that is not a listed holiday a day off; Saturday holidays have no substitute',
    'When the time runs out exactly at 13:00 or 17:00 the deadline is that moment; with minutes = 0 the deadline is opened_at or the next window start',
    'answers.txt has exactly twelve lines, the results for the twelve challenge inputs in order, and every one is correct',
    'test_sla.py (pytest) has tests for each rule (time zones, lunch, window ends, weekends, Sunday substitute, Saturday holiday, minutes = 0, ValueError cases) and they pass',
    'README.md gives the command that runs the tests and states any assumption'),
  examples='\n'.join('deadline("%s", %d) == "%s"' % (a, m, r) for (a, m), r in zip(EXAMPLES, EX)) + '\ndeadline("2026-11-16T09:00:00", 5) raises ValueError (no offset)',
  constraints='Python 3.10 or later, standard library only (pytest for the tests). Do not use third-party holiday or business-day packages.',
  deliverable='One zip (or the answer boxes) with sla.py, test_sla.py, answers.txt and README.md.', files=['sla.py', 'test_sla.py', 'answers.txt', 'README.md'],
  rubric=C(('Every challenge answer is correct', 45), ('The rules are implemented exactly, including window ends and the Sunday substitute', 25), ('Tests cover every rule and would catch a wrong implementation', 20), ('README and clear code', 10)),
  reviewer_notes='The hidden solution lists the twelve answers and six hidden cases. Cases 2, 9 (window end), 1 and 11 (Saturday holidays) and 4, 5, 8 (Sunday substitutes) separate strong work from weak.',
  solution=SOLUTION, key_values=ANS)
