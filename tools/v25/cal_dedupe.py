# C-0002 (paid calibration): merge duplicate customer records under exact matching rules (reference solution and task text).
import csv, io, re, unicodedata
from common import task, R, C, expect

DATA = '''id,name,email,phone,dob,created_at
c01,Mary Wanjiku,mary.wanjiku@gmail.com,0722000101,1990-04-12,2026-01-05T10:00:00+03:00
c02,Wanjiku Mary,marywanjiku+shop@googlemail.com,,1990-04-12,2026-02-01T09:00:00+03:00
c03,M. Wanjiku,mwanjiku@yahoo.com,+254 722 000 101,,2026-03-10T08:00:00+03:00
c04,John Otieno,j.otieno@company.co.ke,0733000202,1985-11-02,2026-01-20T12:00:00+03:00
c05,John Otieno,jotieno@company.co.ke,0733000203,1985-11-02,2026-01-21T12:00:00+03:00
c06,Otieno John,john.otieno@outlook.com,,1985-11-03,2026-01-22T12:00:00+03:00
c07,Zoë Achieng,zoe.achieng@gmail.com,0711000303,1992-07-30,2026-02-14T15:00:00+03:00
c08,Zoe Achieng,ZOE.ACHIENG@GMAIL.COM ,,,2026-02-13T15:00:00+03:00
c09,Achieng Zoe,zachieng@proton.me,,1992-07-30,2026-03-01T11:00:00+03:00
c10,Peter Kamau,pkamau@gmail.com,0700000404,1979-05-05,2026-01-02T08:00:00+03:00
c11,Peter Kamau,p.kamau@gmail.com,,1980-05-05,2026-01-03T08:00:00+03:00
c12,Grace Njeri,grace@njeri.co.ke,0700000505,,2026-04-01T08:00:00+03:00
c13,Faith Njeri,faith@njeri.co.ke,254700000505,,2026-04-02T08:00:00+03:00
c14,Brian Mwangi,b.mwangi@gmail.com,,1995-02-28,2026-05-01T08:00:00+03:00
c15,Brian Mwangi,brian.mwangi@gmail.com,,1995-02-28,2026-05-01T08:00:00+03:00
c16,Ann Chebet,,,,2026-05-02T08:00:00+03:00
c17,Ann Chebet,,,,2026-05-03T08:00:00+03:00
c18,Ali Hassan,ali.hassan@hotmail.com,0799000606,1988-08-08,2026-06-01T08:00:00+03:00
c19,Hassan Ali,a.li.hassan@hotmail.com,,1988-08-08,2026-06-02T08:00:00+03:00
c20,Ruth Wambui,ruth+news@wambui.org,0798000707,1991-01-01,2026-06-03T08:00:00+03:00
c21,Ruth Wambui,ruth@wambui.org,,1991-01-01,2026-06-04T08:00:00+03:00
c22,Kevin Ouma,kevin.ouma@gmail.com,0798000808,1993-03-03,2026-06-05T08:00:00+03:00
c23,Kevin Ouma,kevinouma@gmail.com,0798000809,1993-03-03,2026-06-05T08:00:00+03:00'''

def phone(p):
    d = re.sub(r'\D', '', p or '')
    if d.startswith('254') and len(d) == 12: return d
    if d.startswith('0') and len(d) == 10: return '254' + d[1:]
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
    toks = re.findall(r'[a-z0-9]+', s)
    return ' '.join(sorted(toks))

ROWS = list(csv.DictReader(io.StringIO(DATA)))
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
    if phone(r['phone']): ks.append(('p', phone(r['phone'])))
    if email(r['email']): ks.append(('e', email(r['email'])))
    if name(r['name']) and r['dob'].strip(): ks.append(('n', name(r['name']), r['dob'].strip()))
    for k in ks:
        if k in keys: union(keys[k], r['id'])
        else: keys[k] = r['id']
clusters = {}
for r in ROWS: clusters.setdefault(find(r['id']), []).append(r)
merged = []
for members in clusters.values():
    if len(members) < 2: continue
    surv = min(members, key=lambda r: (r['created_at'], r['id']))
    merged.append((surv['id'], sorted(m['id'] for m in members)))
merged.sort(key=lambda x: x[1][0])
ANS = ['records=%d' % len(ROWS), 'customers=%d' % len(clusters), 'merged_groups=%d' % len(merged)] + ['%s:%s' % (s, ','.join(ids)) for s, ids in merged]
WANT = ['records=23', 'customers=12', 'merged_groups=9', 'c01:c01,c02,c03', 'c04:c04,c05', 'c08:c07,c08,c09', 'c10:c10,c11',
        'c12:c12,c13', 'c14:c14,c15', 'c18:c18,c19', 'c20:c20,c21', 'c22:c22,c23']
expect(ANS == WANT, 'hand-checked groups: ' + repr(ANS))

WHY = """c01, c02, c03: c02 matches c01 by name and date of birth (word order ignored) and by email (googlemail is gmail; dots and +shop dropped: marywanjiku@gmail.com). c03 matches c01 by phone (+254 722 000 101); its own name "M. Wanjiku" has no date of birth, so it could not match by name. Survivor c01.
c04, c05: same name and date of birth (their emails differ: company.co.ke is not Gmail, so the dot counts; their phones differ). Survivor c04.
c06 stays alone: same name words as c04 but another date of birth (1985-11-03), and no shared phone or email.
c07, c08, c09: c08's "ZOE.ACHIENG@GMAIL.COM " trims and lower-cases to c07's address; c09 matches c07 by name ("Zoë" without its accent is "Zoe", word order ignored) and date of birth. Survivor c08: created a day before c07.
c10, c11: pkamau@gmail.com and p.kamau@gmail.com are one Gmail address, although the dates of birth differ. Survivor c10.
c12, c13: one phone in two formats, although the first names differ: rule (a) alone merges them. Survivor c12. (A real risk: two people sharing a family phone.)
c14, c15: different Gmail addresses (b.mwangi is not brian.mwangi), but the same name and date of birth. Same created_at: the smaller id, c14, survives.
c16, c17: same name, but no date of birth, email or phone: NOT merged.
c18, c19: "Hassan Ali" has the same name words and date of birth as "Ali Hassan": merged by rule (c) (a.li.hassan and ali.hassan at hotmail are different addresses). Survivor c18. (A real risk: in some naming traditions Ali Hassan and Hassan Ali are different people.)
c20, c21: ruth+news@wambui.org is not Gmail, so +news counts and the emails differ; same name and date of birth merges them. Survivor c20.
c22, c23: kevin.ouma and kevinouma at gmail.com are one address. Survivor c22 (same created_at, smaller id)."""
SOLUTION = ('HIDDEN SOLUTION, C-0002 (administrators only)\n\nExpected answers.txt:\n' + '\n'.join(ANS) + '\n\nWhy:\n' + WHY +
  '\n\nGood rules.md points: a shared family phone merges different people (c12 and c13); sorting name words merges Ali Hassan and Hassan Ali; '
  'a missing date of birth stops obvious duplicates (c16 and c17) from merging; Gmail dot-removal is right for Gmail but must not be applied to other domains.\n'
  'Common wrong answers: not trimming c08; keeping accents (c09 not merged); merging c16 and c17 by name alone; merging c06 with c04 by name without the date of birth; '
  'choosing c07 as survivor; pairwise matching without transitivity. Applying the Gmail rule to other domains happens not to change these groups (those pairs '
  'already match by name and date of birth), but it is still wrong in the code: check dedupe.py for it.')

task(code='C-0002', domain='data-science', kind='practice', level='advanced', minutes=150, hours=96,
  title='Merge duplicate customers under exact matching rules',
  summary='Merge 23 customer records into real customers using exact rules for phones, Gmail addresses, name order, accents and dates of birth, with transitive matches and a survivor rule.',
  instructions='''customers.csv (in the context) has 23 records. Two records are the same customer if ANY of these holds:
(a) the same phone, after normalising to 2547XXXXXXXX or 2541XXXXXXXX (accept 07..., 01..., 254..., +254..., with spaces); an empty phone matches nothing;
(b) the same email, after trimming and lower-casing; for gmail.com and googlemail.com (the same domain) also remove every dot in the part before @ and everything from the first + in it; for every other domain the part before @ is kept as it is; an empty email matches nothing;
(c) the same name AND the same non-empty date of birth, where names are compared after removing accents, lower-casing, removing punctuation and sorting the words (so "Wanjiku Mary" equals "Mary Wanjiku").
Matches are transitive: if A matches B and B matches C, all three are one customer.
For each customer with more than one record, the surviving record is the one created first; if two were created at the same moment, the smaller id.

Write dedupe.py, and answers.txt with:
records=<number of records>
customers=<number of customers after merging>
merged_groups=<number of customers with more than one record>
then one line per merged customer, sorted by the smallest id in the group, as survivor:id,id,id (ids sorted).

Also write rules.md with any case where you think the rules give a questionable result for a real business, and why (at most 150 words).''',
  context='A shop is moving to a new CRM and must not merge two different people or keep one person twice. The rules above are the policy; apply them exactly, even where you would choose differently (say so in rules.md).\n\ncustomers.csv:\n' + DATA,
  requirements=R('dedupe.py applies rules (a), (b) and (c) exactly, including the Gmail and googlemail rule and leaving other domains untouched',
    'Matches are transitive, and empty phones, emails and dates of birth never match',
    'The survivor of each group is the earliest created record, with the smaller id on a tie',
    'answers.txt has the counts and one line per merged group in the given format and order, all correct',
    'rules.md points out at least one real risk of these rules with an example from the data, in at most 150 words'),
  examples='"Brian Mwangi" + "b.mwangi@gmail.com" and "Mwangi, Brian" + "bmwangi@googlemail.com" are one customer by rule (b); "a.b@yahoo.com" and "ab@yahoo.com" are not.',
  constraints='Python 3.10 or later; pandas or the standard library.',
  deliverable='One zip with dedupe.py, answers.txt and rules.md.', files=['dedupe.py', 'answers.txt', 'rules.md'],
  rubric=C(('answers.txt is exactly right', 55), ('The rules are implemented exactly and transitively', 25), ('rules.md names a real risk with an example', 20)),
  reviewer_notes='The hidden solution gives every group and why; c06, c16/c17 and c18/c19 decide most answers.',
  solution=SOLUTION, key_values=[a for a in ANS if ':' in a])
