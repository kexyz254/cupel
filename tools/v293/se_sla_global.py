# S-0022 (replaces S-0010): business-hours SLA deadlines under a support contract (global version).
# The contract fixes business time at UTC+05:30 all year (a half-hour offset is its own trap), with its own holiday list.
# Every answer comes from the reference below and is confirmed by an independent second-by-second simulation and by hand.
from datetime import datetime, timedelta, timezone, date, time
from common import task, R, C, expect

TZ = timezone(timedelta(hours=5, minutes=30))
TZS = '+05:30'
HOLIDAYS = ['2026-01-01', '2026-01-26', '2026-04-03', '2026-04-06', '2026-05-01', '2026-08-15', '2026-10-02', '2026-11-08', '2026-12-25', '2026-12-26',
            '2027-01-01', '2027-03-26', '2027-03-29', '2027-05-01', '2027-08-15', '2027-10-02', '2027-11-07', '2027-11-08', '2027-12-25', '2027-12-26']
LISTED = {date.fromisoformat(d) for d in HOLIDAYS}

def off_days():
    off = set(LISTED)
    for d in sorted(LISTED):
        if d.weekday() == 6:   # Sunday: the next weekday that is not itself a listed holiday is also off
            n = d + timedelta(days=1)
            while n.weekday() >= 5 or n in LISTED:
                n += timedelta(days=1)
            off.add(n)
    return off
OFF = off_days()
WINDOWS = [(time(9, 0), time(12, 30)), (time(13, 30), time(18, 0))]

def business_day(d):
    return d.weekday() < 5 and d not in OFF

def parse(s):
    if not isinstance(s, str):
        raise ValueError('opened_at must be a string')
    t = datetime.fromisoformat(s.replace('Z', '+00:00'))
    if t.tzinfo is None:
        raise ValueError('opened_at needs a UTC offset')
    return t.astimezone(TZ)

def deadline(opened_at, minutes):
    if isinstance(minutes, bool) or not isinstance(minutes, int) or minutes < 0:
        raise ValueError('minutes must be a whole number of 0 or more')
    t = parse(opened_at)
    left = timedelta(minutes=minutes)
    while True:
        d = t.date()
        if business_day(d):
            for a, b in WINDOWS:
                start = datetime.combine(d, a, TZ); end = datetime.combine(d, b, TZ)
                if t >= end:
                    continue
                cur = max(t, start)
                if left <= end - cur:
                    return (cur + left).strftime('%Y-%m-%dT%H:%M:%S') + TZS
                left -= end - cur
                t = end
        t = datetime.combine(d + timedelta(days=1), time(0, 0), TZ)

def brute(opened_at, minutes):
    """Independent check: walk forward one second at a time, counting each second [x, x+1) that lies inside a window on a business day.
    Whole days off are skipped at midnight; nothing else is shortened."""
    t = parse(opened_at); need = minutes * 60
    def inside(x):
        return x.weekday() < 5 and x.date() not in OFF and any(a <= x.time() < b for a, b in WINDOWS)
    def skip_day_off(x):
        while not (x.weekday() < 5 and x.date() not in OFF):
            x = datetime.combine(x.date() + timedelta(days=1), time(0, 0), TZ)
        return x
    while True:
        t = skip_day_off(t)
        if need == 0 and inside(t):
            return t.strftime('%Y-%m-%dT%H:%M:%S') + TZS
        if inside(t):
            need -= 1
            t += timedelta(seconds=1)
            if need == 0:
                return t.strftime('%Y-%m-%dT%H:%M:%S') + TZS   # the moment the last second of business time ends
        else:
            t += timedelta(seconds=1)

# ---- the holiday rule as stated ----
expect(date(2026, 11, 9) in OFF and date(2027, 8, 16) in OFF and date(2027, 11, 9) in OFF and date(2027, 12, 27) in OFF, 'Sunday substitutes')
expect(date(2027, 11, 8) in LISTED and date(2027, 11, 10) not in OFF, 'a Sunday holiday followed by a listed Monday moves the day off to Tuesday')
expect(date(2026, 8, 17) not in OFF and date(2027, 5, 3) not in OFF and date(2027, 10, 4) not in OFF and date(2026, 12, 28) not in OFF, 'no Saturday substitutes')

CHALLENGE = [('2026-08-14T12:00:00Z', 60), ('2026-12-24T12:15:00+05:30', 15), ('2026-12-24T17:00:00+05:30', 120), ('2027-08-13T16:00:00+05:30', 300),
             ('2027-11-05T08:00:00Z', 600), ('2026-10-01T12:30:00+05:30', 0), ('2026-04-02T23:59:59-05:00', 1), ('2026-11-06T17:59:30+05:30', 1),
             ('2026-12-31T09:00:00+05:30', 2400), ('2026-01-26T10:00:00+05:30', 45), ('2027-05-01T09:00:00+05:30', 10), ('2026-03-02T12:45:00+05:30', 31)]
ANS = [deadline(a, m) for a, m in CHALLENGE]
HAND = ['2026-08-17T09:30:00+05:30', '2026-12-24T12:30:00+05:30', '2026-12-28T10:00:00+05:30', '2027-08-17T12:00:00+05:30',
        '2027-11-10T15:30:00+05:30', '2026-10-01T13:30:00+05:30', '2026-04-07T09:01:00+05:30', '2026-11-10T09:00:30+05:30',
        '2027-01-07T18:00:00+05:30', '2026-01-27T09:45:00+05:30', '2027-05-03T09:10:00+05:30', '2026-03-02T14:01:00+05:30']
expect(ANS == HAND, 'hand-checked answers: ' + repr(ANS))
EXAMPLES = [('2026-11-16T09:00:00+05:30', 90), ('2026-11-16T17:30:00+05:30', 60), ('2026-11-20T03:30:00Z', 0)]
EX = [deadline(a, m) for a, m in EXAMPLES]
expect(EX == ['2026-11-16T10:30:00+05:30', '2026-11-17T09:30:00+05:30', '2026-11-20T09:00:00+05:30'], 'examples ' + repr(EX))
HIDDEN = [('2026-12-24T17:59:59+05:30', 0), ('2026-12-24T18:00:00+05:30', 0), ('2027-12-24T12:30:00+05:30', 180), ('2026-12-31T18:29:00+00:00', 1),
          ('2027-03-25T17:00:00+05:30', 61), ('2026-11-16T08:59:59+05:30', 300)]
HID = [deadline(a, m) for a, m in HIDDEN]
expect(HID == ['2026-12-24T17:59:59+05:30', '2026-12-28T09:00:00+05:30', '2027-12-24T16:30:00+05:30', '2027-01-04T09:01:00+05:30',
               '2027-03-30T09:01:00+05:30', '2026-11-16T15:00:00+05:30'], 'hidden ' + repr(HID))
for (a, m), want in list(zip(CHALLENGE, ANS)) + list(zip(EXAMPLES, EX)) + list(zip(HIDDEN, HID)):
    expect(brute(a, m) == want, 'the second-by-second check disagrees on %s, %d: %s vs %s' % (a, m, brute(a, m), want))
for bad in [('2026-11-16T09:00:00', 5), ('2026-11-16T09:00:00+05:30', -1), ('2026-11-16T09:00:00+05:30', True), ('2026-11-16T09:00:00+05:30', 1.5), ('next Monday', 5)]:
    try:
        deadline(*bad); expect(False, 'accepted ' + repr(bad))
    except ValueError:
        pass

why = ['1. 12:00Z is 17:30 local on Fri 14 Aug: 30 minutes that day; Sat 15 Aug is a listed holiday on a Saturday (no substitute), so Mon 17 Aug is a normal day: 30 more -> 09:30.',
       '2. 12:15 + 15 minutes lands exactly on 12:30: the deadline is 12:30, not 13:30.',
       '3. 60 minutes on Thu 24 Dec; Fri 25 and Sat 26 are holidays (Saturday: no substitute), Sunday; Mon 28 Dec: 60 more -> 10:00.',
       '4. 120 minutes on Fri 13 Aug 2027; Sun 15 Aug is a holiday, so Mon 16 is off; Tue 17: 180 more -> 12:00.',
       '5. 08:00Z is 13:30 local on Fri 5 Nov 2027: 270 minutes; Sun 7 Nov is a holiday and Mon 8 Nov is itself listed, so the substitute is Tue 9 Nov; Wed 10 Nov: 210 in the morning, 120 from 13:30 -> 15:30.',
       '6. Exactly 12:30 is outside (half-open window); 0 minutes -> the start of the next window, 13:30.',
       '7. 23:59:59-05:00 is 10:29:59 local on Fri 3 Apr 2026, a holiday; Mon 6 Apr is a holiday too -> Tue 7 Apr 09:01.',
       '8. 30 seconds left on Fri 6 Nov 2026; Sun 8 Nov is a holiday, so Mon 9 Nov is off -> Tue 10 Nov 09:00:30.',
       '9. 2400 minutes are five full days of 480: Thu 31 Dec, then (Fri 1 Jan off) Mon 4 to Thu 7 Jan; the fifth day ends exactly at 18:00 -> 18:00 on Thu 7 Jan, not Fri 09:00.',
       '10. Mon 26 Jan 2026 is a holiday -> Tue 27 Jan 09:45.',
       '11. Sat 1 May 2027 is a holiday on a Saturday: no substitute, Mon 3 May is a normal day -> 09:10.',
       '12. Opened in the lunch break: the clock starts at 13:30 -> 14:01.']

REF = '''from datetime import datetime, timedelta, timezone, date, time
TZ = timezone(timedelta(hours=5, minutes=30))
HOLIDAYS = [...]  # the 20 dates from the task
LISTED = {date.fromisoformat(d) for d in HOLIDAYS}
OFF = set(LISTED)
for d in sorted(LISTED):
    if d.weekday() == 6:                       # Sunday holiday: the next weekday that is not listed is off too
        n = d + timedelta(days=1)
        while n.weekday() >= 5 or n in LISTED: n += timedelta(days=1)
        OFF.add(n)
WINDOWS = [(time(9), time(12, 30)), (time(13, 30), time(18))]

def deadline(opened_at, minutes):
    if isinstance(minutes, bool) or not isinstance(minutes, int) or minutes < 0: raise ValueError("minutes")
    t = datetime.fromisoformat(opened_at.replace("Z", "+00:00"))
    if t.tzinfo is None: raise ValueError("needs a UTC offset")
    t = t.astimezone(TZ); left = timedelta(minutes=minutes)
    while True:
        d = t.date()
        if d.weekday() < 5 and d not in OFF:
            for a, b in WINDOWS:
                start, end = datetime.combine(d, a, TZ), datetime.combine(d, b, TZ)
                if t >= end: continue
                cur = max(t, start)
                if left <= end - cur: return (cur + left).strftime("%Y-%m-%dT%H:%M:%S") + "+05:30"   # <= : ends AT 12:30 or 18:00
                left -= end - cur; t = end
        t = datetime.combine(d + timedelta(days=1), time(0), TZ)'''

SOLUTION = ('HIDDEN SOLUTION, S-0022 (administrators only)\n\nExpected answers.txt, one line per challenge input, in order:\n' + '\n'.join(ANS) +
    '\n\nWhy each one:\n' + '\n'.join(why) +
    '\n\nHidden cases to check in their code or tests (input -> expected):\n' + '\n'.join('%s, %d -> %s' % (a, m, r) for (a, m), r in zip(HIDDEN, HID)) +
    '\nValueError for: a time with no offset, minutes -1, minutes True, minutes 1.5, text that is not a time.' +
    '\n\nCommon wrong answers (what weak work and AI models tend to produce):\n'
    '- Converting to UTC+05:00 or UTC+06:00 instead of +05:30, or adding the offset the wrong way (cases 1, 5 and 7).\n'
    '- Rolling to the next window when the time runs out exactly at 12:30 or 18:00 (cases 2 and 9).\n'
    '- Substituting a Saturday holiday with Monday (cases 1 and 11), or not substituting the Sunday ones (cases 4 and 8).\n'
    '- Making Mon 8 Nov 2027 the substitute for Sun 7 Nov, although Mon 8 is itself a listed holiday: the substitute is Tue 9 (case 5).\n'
    '- Treating 12:30 or 18:00 as inside the window (case 6).\n\nA strong answer: half-open windows, timedelta arithmetic, '
    'off-days computed once from the list, tests named after each rule, README with the command.\n\nReference implementation:\n' + REF)

task(code='S-0022', domain='software-engineering', kind='starter', level='advanced', minutes=180, hours=168,
  title='Business-hours SLA deadlines under a support contract',
  summary='Compute support-ticket deadlines that count only contract business hours at UTC+05:30, skip lunch, weekends and listed holidays (with a Sunday substitute rule), and land exactly on window ends.',
  instructions='''Write sla.py with a function deadline(opened_at, minutes) that returns when a support ticket's response is due.

The rules, all of which matter:
1. opened_at is an ISO 8601 date and time with a UTC offset or Z, for example "2026-08-14T12:00:00Z" or "2026-08-14T17:30:00+05:30". A time without an offset raises ValueError.
2. minutes is a whole number, 0 or more. Anything else (negative, a float, True or False) raises ValueError.
3. Business time is the contract's local time, UTC+05:30 all year (the contract fixes the offset; there is no daylight saving).
4. On a business day the clock runs from 09:00 to 12:30 and from 13:30 to 18:00. Windows are half-open: a moment at exactly 12:30 or exactly 18:00 is outside the window.
5. Business days are Monday to Friday, except the holidays in the list below. If a listed holiday falls on a Sunday, the next weekday that is not itself a listed holiday is also off. A holiday on a Saturday has no substitute.
6. The clock starts at opened_at if that moment is inside a window, otherwise at the start of the next window. The deadline is the moment when exactly `minutes` minutes of business time have passed.
7. If the time runs out exactly at the end of a window (12:30 or 18:00), the deadline is that moment, not the start of the next window.
8. With minutes = 0, the deadline is opened_at if it is inside a window, otherwise the start of the next window.
9. Return the deadline in contract time as "YYYY-MM-DDTHH:MM:SS+05:30", keeping seconds.

The contract's holiday list (use exactly this list):
2026-01-01, 2026-01-26, 2026-04-03, 2026-04-06, 2026-05-01, 2026-08-15, 2026-10-02, 2026-11-08, 2026-12-25, 2026-12-26,
2027-01-01, 2027-03-26, 2027-03-29, 2027-05-01, 2027-08-15, 2027-10-02, 2027-11-07, 2027-11-08, 2027-12-25, 2027-12-26

Then run your function on the twelve challenge inputs below and write the twelve results to answers.txt, one per line, in the same order. Add test_sla.py (pytest) with tests for every rule above, and README.md with the command that runs them.''',
  context='''A support team promises enterprise customers a first response within a number of business minutes. Customers write from every time zone, and the contract counts only the team's working hours in the contract's own time zone. Disputes about missed deadlines are settled by this function, so every edge matters: a half-hour offset, lunch, the end of the day, a weekend after a holiday, a holiday on a Sunday followed by another holiday.

Challenge inputs (opened_at, minutes), for answers.txt:
''' + '\n'.join('%d. %s, %d' % (i + 1, a, m) for i, (a, m) in enumerate(CHALLENGE)),
  requirements=R('sla.py defines deadline(opened_at, minutes) that returns the deadline as "YYYY-MM-DDTHH:MM:SS+05:30" in contract time',
    'Inputs in any UTC offset or Z are converted to UTC+05:30 first; a time without an offset, and minutes that are negative, not an int, or a bool, raise ValueError',
    'Only 09:00 to 12:30 and 13:30 to 18:00 on business days count, with windows half-open (exactly 12:30 and 18:00 are outside)',
    'Weekends and the listed holidays are skipped; a Sunday holiday also makes the next weekday that is not a listed holiday a day off; Saturday holidays have no substitute',
    'When the time runs out exactly at 12:30 or 18:00 the deadline is that moment; with minutes = 0 the deadline is opened_at or the next window start',
    'answers.txt has exactly twelve lines, the results for the twelve challenge inputs in order, and every one is correct',
    'test_sla.py (pytest) has tests for each rule (time zones including the half-hour offset, lunch, window ends, weekends, Sunday substitute, Saturday holiday, minutes = 0, ValueError cases) and they pass',
    'README.md gives the command that runs the tests and states any assumption'),
  examples='\n'.join('deadline("%s", %d) == "%s"' % (a, m, r) for (a, m), r in zip(EXAMPLES, EX)) + '\ndeadline("2026-11-16T09:00:00", 5) raises ValueError (no offset)',
  constraints='Python 3.10 or later, standard library only (pytest for the tests). Do not use third-party holiday or business-day packages.',
  deliverable='One zip (or the answer boxes) with sla.py, test_sla.py, answers.txt and README.md.', files=['sla.py', 'test_sla.py', 'answers.txt', 'README.md'],
  rubric=C(('Every challenge answer is correct', 45), ('The rules are implemented exactly, including the half-hour offset, window ends and the Sunday substitute', 25), ('Tests cover every rule and would catch a wrong implementation', 20), ('README and clear code', 10)),
  reviewer_notes='The hidden solution lists the twelve answers and six hidden cases. Cases 2 and 9 (window end), 1 and 11 (Saturday holidays), 4 and 8 (Sunday substitutes) and 5 (a Sunday holiday followed by a listed Monday) separate strong work from weak.',
  solution=SOLUTION, key_values=ANS, replaces='S-0010')
