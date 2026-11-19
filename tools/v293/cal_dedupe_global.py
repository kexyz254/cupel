# C-0005 (replaces C-0002, paid calibration): merge duplicate customer records under exact matching rules (global version).
# International names, phones in E.164 from national numbers and the record's country, Gmail rules, accents, name order and dates of
# birth. Two independent implementations (union-find over match keys, and pairwise matching with a graph search) must agree with the
# hand-checked groups.
import csv, io, re, unicodedata
from datetime import datetime
from common import task, R, C, expect

CALLING = {'GB': '44', 'DE': '49', 'FR': '33', 'AU': '61', 'NG': '234', 'IN': '91', 'US': '1'}
DATA = '''id,name,email,phone,country,dob,created_at
c01,Amelia Clarke,amelia.clarke@gmail.com,07700 900101,GB,1990-04-12,2026-01-05T10:00:00Z
c02,Clarke Amelia,ameliaclarke+shop@googlemail.com,,GB,1990-04-12,2026-02-01T09:00:00Z
c03,A. Clarke,aclarke@yahoo.co.uk,0044 7700 900101,GB,,2026-03-10T08:00:00Z
c04,Lukas Schneider,l.schneider@firma.de,0151 2345 0202,DE,1985-11-02,2026-01-20T12:00:00Z
c05,Lukas Schneider,lschneider@firma.de,0151 2345 0203,DE,1985-11-02,2026-01-21T12:00:00Z
c06,Schneider Lukas,lukas.schneider@outlook.com,,DE,1985-11-03,2026-01-22T12:00:00Z
c07,Zoë Martin,zoe.martin@gmail.com,06 12 34 56 78,FR,1992-07-30,2026-02-14T15:00:00+01:00
c08,Zoe Martin,ZOE.MARTIN@GMAIL.COM ,,FR,,2026-02-13T15:00:00+01:00
c09,Martin Zoe,zmartin@proton.me,,FR,1992-07-30,2026-03-01T11:00:00+01:00
c10,Rahul Sharma,rsharma@gmail.com,098100 00404,IN,1979-05-05,2026-01-02T08:00:00+05:30
c11,Rahul Sharma,r.sharma@gmail.com,,IN,1980-05-05,2026-01-03T08:00:00+05:30
c12,Grace Okafor,grace@okafor.com.ng,0803 000 0505,NG,,2026-04-01T08:00:00Z
c13,Faith Okafor,faith@okafor.com.ng,+234 803 000 0505,NG,,2026-04-02T08:00:00Z
c14,Ben Carter,b.carter@gmail.com,,US,1995-02-28,2026-05-01T08:00:00Z
c15,Ben Carter,ben.carter@gmail.com,,US,1995-02-28,2026-05-01T10:00:00+02:00
c16,Ann Lee,,,AU,,2026-05-02T08:00:00Z
c17,Ann Lee,,,AU,,2026-05-03T08:00:00Z
c18,Ali Hassan,ali.hassan@hotmail.com,07911 123456,GB,1988-08-08,2026-06-01T08:00:00Z
c19,Hassan Ali,a.li.hassan@hotmail.com,,GB,1988-08-08,2026-06-02T08:00:00Z
c20,Ruth Evans,ruth+news@evans.org,0412 000 707,AU,1991-01-01,2026-06-03T08:00:00Z
c21,Ruth Evans,ruth@evans.org,,AU,1991-01-01,2026-06-04T08:00:00Z
c22,Kevin Wu,kevin.wu@gmail.com,+1 (415) 555-0808,US,1993-03-03,2026-06-05T09:00:00+02:00
c23,Kevin Wu,kevinwu@gmail.com,+1 415.555.0809,US,1993-03-03,2026-06-05T08:00:00Z
c24,Oliver Brown,oliver@brown.net.au,0412 345 678,AU,,2026-07-01T08:00:00Z
c25,Olivia Brown,olivia@brown.co.uk,0412 345 678,GB,,2026-07-02T08:00:00Z'''

def phone(p, country):
    s = re.sub(r'[\s().\-]', '', p or '')
    if not s: return ''
    if s.startswith('00'): s = '+' + s[2:]
    if s.startswith('+'): return '+' + re.sub(r'\D', '', s[1:])
    if s.startswith('0') and country in CALLING: return '+' + CALLING[country] + re.sub(r'\D', '', s[1:])
    return ''
def email(e):
    e = (e or '').strip().lower()
    if '@' not in e: return ''
    local, dom = e.rsplit('@', 1)
    if dom == 'googlemail.com': dom = 'gmail.com'
    if dom == 'gmail.com':
        local = local.split('+', 1)[0].replace('.', '')
    return local + '@' + dom
def name(n):
    s = unicodedata.normalize('NFKD', n or '')
    s = ''.join(ch for ch in s if not unicodedata.combining(ch)).lower()
    return ' '.join(sorted(re.findall(r'[a-z0-9]+', s)))
def created(r):
    return datetime.fromisoformat(r['created_at'].replace('Z', '+00:00'))

ROWS = list(csv.DictReader(io.StringIO(DATA)))
expect(phone('0044 7700 900101', 'GB') == phone('07700 900101', 'GB') == '+447700900101', 'GB numbers')
expect(phone('0412 345 678', 'AU') != phone('0412 345 678', 'GB'), 'the same national digits in two countries are two numbers')
expect(phone('+1 (415) 555-0808', 'US') == '+14155550808', 'US punctuation')

# implementation 1: union-find over match keys
parent = {r['id']: r['id'] for r in ROWS}
def find(x):
    while parent[x] != x: parent[x] = parent[parent[x]]; x = parent[x]
    return x
def union(a, b):
    ra, rb = find(a), find(b)
    if ra != rb: parent[max(ra, rb)] = min(ra, rb)
keys = {}
for r in ROWS:
    ks = []
    if phone(r['phone'], r['country']): ks.append(('p', phone(r['phone'], r['country'])))
    if email(r['email']): ks.append(('e', email(r['email'])))
    if name(r['name']) and r['dob'].strip(): ks.append(('n', name(r['name']), r['dob'].strip()))
    for k in ks:
        if k in keys: union(keys[k], r['id'])
        else: keys[k] = r['id']
clusters = {}
for r in ROWS: clusters.setdefault(find(r['id']), []).append(r)

# implementation 2: pairwise matching, then a breadth-first search over the match graph
def match(a, b):
    pa, pb = phone(a['phone'], a['country']), phone(b['phone'], b['country'])
    ea, eb = email(a['email']), email(b['email'])
    return bool((pa and pa == pb) or (ea and ea == eb) or (a['dob'].strip() and a['dob'].strip() == b['dob'].strip() and name(a['name']) == name(b['name'])))
seen = set(); comps = []
for r in ROWS:
    if r['id'] in seen: continue
    comp, todo = [], [r]; seen.add(r['id'])
    while todo:
        x = todo.pop(); comp.append(x['id'])
        for y in ROWS:
            if y['id'] not in seen and match(x, y): seen.add(y['id']); todo.append(y)
    comps.append(sorted(comp))
expect(sorted(comps) == sorted(sorted(m['id'] for m in ms) for ms in clusters.values()), 'the two implementations disagree')

merged = []
for members in clusters.values():
    if len(members) < 2: continue
    surv = min(members, key=lambda r: (created(r), r['id']))
    merged.append((surv['id'], sorted(m['id'] for m in members)))
merged.sort(key=lambda x: x[1][0])
ANS = ['records=%d' % len(ROWS), 'customers=%d' % len(clusters), 'merged_groups=%d' % len(merged)] + ['%s:%s' % (s, ','.join(ids)) for s, ids in merged]
WANT = ['records=25', 'customers=14', 'merged_groups=9', 'c01:c01,c02,c03', 'c04:c04,c05', 'c08:c07,c08,c09', 'c10:c10,c11',
        'c12:c12,c13', 'c14:c14,c15', 'c18:c18,c19', 'c20:c20,c21', 'c22:c22,c23']
expect(ANS == WANT, 'hand-checked groups: ' + repr(ANS))

WHY = """c01, c02, c03: c02 matches c01 by name and date of birth (word order ignored) and by email (googlemail is gmail; dots and +shop dropped: ameliaclarke@gmail.com). c03 matches c01 by phone: 0044 7700 900101 and the national 07700 900101 with country GB are both +447700900101. c03's own name "A. Clarke" has no date of birth, so it could not match by name. Survivor c01.
c04, c05: same name and date of birth (their emails differ: firma.de is not Gmail, so the dot counts; their phones differ by one digit). Survivor c04.
c06 stays alone: same name words as c04 but another date of birth (1985-11-03), and no shared phone or email.
c07, c08, c09: c08's "ZOE.MARTIN@GMAIL.COM " trims and lower-cases to c07's address; c09 matches c07 by name ("Zoë" without its accent is "Zoe", word order ignored) and date of birth. Survivor c08: created a day before c07.
c10, c11: rsharma@gmail.com and r.sharma@gmail.com are one Gmail address, although the dates of birth differ. Survivor c10.
c12, c13: one phone in two forms (national 0803 000 0505 with country NG, and +234 803 000 0505), although the first names differ: rule (a) alone merges them. Survivor c12. (A real risk: two people sharing a family phone.)
c14, c15: different Gmail addresses (b.carter is not ben.carter), but the same name and date of birth. 10:00+02:00 is 08:00 UTC, the same moment as c14: a tie, so the smaller id, c14, survives.
c16, c17: same name, but no date of birth, email or phone: NOT merged.
c18, c19: "Hassan Ali" has the same name words and date of birth as "Ali Hassan": merged by rule (c) (a.li.hassan and ali.hassan at hotmail are different addresses). Survivor c18. (A real risk: in some naming traditions Ali Hassan and Hassan Ali are different people.)
c20, c21: ruth+news@evans.org is not Gmail, so +news counts and the emails differ; same name and date of birth merges them. Survivor c20.
c22, c23: kevin.wu and kevinwu at gmail.com are one address (their phones differ). c22 was created at 09:00+02:00 = 07:00 UTC, before c23 at 08:00 UTC: survivor c22, although "...T08:00:00Z" sorts before "...T09:00:00+02:00" as text.
c24, c25: the same digits 0412 345 678, but national numbers in Australia (+61412345678) and Great Britain (+44412345678) are different numbers: NOT merged (different names, no date of birth, different emails)."""
SOLUTION = ('HIDDEN SOLUTION, C-0005 (administrators only)\n\nExpected answers.txt:\n' + '\n'.join(ANS) + '\n\nWhy:\n' + WHY +
  '\n\nGood rules.md points: a shared family phone merges different people (c12 and c13); sorting name words merges Ali Hassan and Hassan Ali; '
  'a missing date of birth stops obvious duplicates (c16 and c17) from merging; Gmail dot-removal is right for Gmail but must not be applied to other domains; '
  'a national number means nothing without its country.\n'
  'Common wrong answers: not trimming c08; keeping accents (c09 not merged); merging c16 and c17 by name alone; merging c06 with c04 by name without the date of birth; '
  'choosing c07 as survivor; comparing created_at as text (c23 instead of c22); comparing phone digits without the country (merging c24 and c25); '
  'pairwise matching without transitivity.')

task(code='C-0005', domain='data-science', kind='practice', level='advanced', minutes=150, hours=96,
  title='Merge duplicate customers under exact matching rules',
  summary='Merge 25 international customer records into real customers using exact rules for phone numbers and countries, Gmail addresses, name order, accents and dates of birth, with transitive matches and a survivor rule.',
  instructions='''customers.csv (in the context) has 25 records. Two records are the same customer if ANY of these holds:
(a) the same phone number in E.164 form: remove spaces, hyphens, dots and parentheses; a leading 00 means +; a number starting with + keeps its country code; a number starting with a single 0 is national: drop the 0 and put + and the calling code of the record's country in front (GB 44, DE 49, FR 33, AU 61, NG 234, IN 91, US 1); an empty phone matches nothing;
(b) the same email, after trimming and lower-casing; for gmail.com and googlemail.com (the same domain) also remove every dot in the part before @ and everything from the first + in it; for every other domain the part before @ is kept as it is; an empty email matches nothing;
(c) the same name AND the same non-empty date of birth, where names are compared after removing accents, lower-casing, removing punctuation and sorting the words (so "Clarke Amelia" equals "Amelia Clarke").
Matches are transitive: if A matches B and B matches C, all three are one customer.
For each customer with more than one record, the surviving record is the one created first (compare created_at as moments in time, offsets included); if two were created at the same moment, the smaller id.

Write dedupe.py, and answers.txt with:
records=<number of records>
customers=<number of customers after merging>
merged_groups=<number of customers with more than one record>
then one line per merged customer, sorted by the smallest id in the group, as survivor:id,id,id (ids sorted).

Also write rules.md with any case where you think the rules give a questionable result for a real business, and why (at most 150 words).''',
  context='An online retailer that sells in several countries is moving to a new CRM and must not merge two different people or keep one person twice. The rules above are the policy; apply them exactly, even where you would choose differently (say so in rules.md).\n\ncustomers.csv:\n' + DATA,
  requirements=R('dedupe.py applies rules (a), (b) and (c) exactly, including country calling codes for national numbers, the Gmail and googlemail rule, and leaving other domains untouched',
    'Matches are transitive, and empty phones, emails and dates of birth never match',
    'The survivor of each group is the earliest created record, comparing moments in time, with the smaller id on a tie',
    'answers.txt has the counts and one line per merged group in the given format and order, all correct',
    'rules.md points out at least one real risk of these rules with an example from the data, in at most 150 words'),
  examples='"Ben Carter" + "b.carter@gmail.com" and "Carter, Ben" + "bcarter@googlemail.com" are one customer by rule (b); "a.b@yahoo.com" and "ab@yahoo.com" are not. "020 7946 0000" with country GB is +442079460000.',
  constraints='Python 3.10 or later; pandas or the standard library. The data is invented.',
  deliverable='One zip with dedupe.py, answers.txt and rules.md.', files=['dedupe.py', 'answers.txt', 'rules.md'],
  rubric=C(('answers.txt is exactly right', 55), ('The rules are implemented exactly and transitively', 25), ('rules.md names a real risk with an example', 20)),
  reviewer_notes='The hidden solution gives every group and why; c06, c16/c17, c18/c19, c22/c23 (survivor by time) and c24/c25 (country) decide most answers.',
  solution=SOLUTION, key_values=[a for a in ANS if ':' in a], replaces='C-0002')
