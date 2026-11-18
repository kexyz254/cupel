# S-0018: check a model's claims against a data table (reference solution and task text).
from fractions import Fraction as F
from statistics import median
from common import task, R, C, expect

ROWS = [('Arusi', 1200000, 1380000, 3000, 345000, 52, 61), ('Bolemi', 640000, 700000, 12800, 150000, 31, 43),
        ('Chera', 2450000, 2700000, 690, 900000, 81, 86), ('Dimbo', 410000, 455000, 18200, 91000, 18, 30),
        ('Elgano', 980000, 1010000, 2500, 240000, 47, 55), ('Furaha', 1560000, 1750000, 7000, 410000, 39, 50),
        ('Gatundo', 300000, 360000, 1200, 80000, 64, 70), ('Hirani', 820000, 790000, 4100, 175000, 44, 48)]
D = {r[0]: dict(p19=r[1], p24=r[2], area=r[3], hh=r[4], e19=r[5], e24=r[6]) for r in ROWS}
TABLE = 'county,population_2019,population_2024,area_km2,households_2024,electricity_2019_pct,electricity_2024_pct\n' + '\n'.join(','.join(str(x) for x in r) for r in ROWS)

dens = {k: F(v['p24'], v['area']) for k, v in D.items()}
growth = {k: F(v['p24'] - v['p19'], v['p19']) * 100 for k, v in D.items()}
e24 = [v['e24'] for v in D.values()]
mean24 = F(sum(e24), len(e24)); med24 = F(median(e24))
total24 = sum(v['p24'] for v in D.values())
expect(max(dens, key=dens.get) == 'Chera' and round(float(dens['Chera'])) == 3913, 'claim 1')
expect(max(growth, key=growth.get) == 'Gatundo' and growth['Gatundo'] == 20, 'claim 2')
expect(D['Dimbo']['e24'] - D['Dimbo']['e19'] == 12 and round(float(F(12, 18) * 100), 1) == 66.7, 'claim 3')
expect(growth['Hirani'] < 0, 'claim 4')
expect(total24 == 9145000, 'claim 5')
expect(round(float(F(D['Bolemi']['area'], D['Furaha']['area'])), 2) == 1.83, 'claim 6')
expect(D['Chera']['hh'] * 86 // 100 == 774000, 'claim 7')
expect(mean24 == F(443, 8) and D['Elgano']['e24'] < mean24, 'claim 8')
expect(med24 == F(105, 2) and D['Furaha']['e24'] < med24, 'claim 9')
expect(min(D, key=lambda k: D[k]['e24']) == 'Dimbo', 'claim 10')
expect(round(float(dens['Chera'] / dens['Dimbo']), 1) == 156.5 and dens['Dimbo'] == 25, 'claim 11')

PARA = '''[1] Chera is the most densely populated county in 2024, with about 3,913 people per square kilometre. [2] Gatundo grew fastest between 2019 and 2024, by 20%. [3] Household access to electricity in Dimbo rose by 12% over the same period. [4] Every one of the eight counties grew in population between 2019 and 2024, and [5] together they had 9,145,000 people in 2024. [6] By area, Bolemi is more than twice the size of Furaha. [7] About 400,000 households in Chera had electricity in 2024. [8] Elgano's electricity access in 2024 is below the mean of the eight counties, while [9] Furaha's is above their median. [10] Hirani has the lowest electricity access of the eight in 2024. [11] Chera's population density is more than 100 times Dimbo's. [12] Bolemi received the most government funding per person in 2024.'''

KEY = [('1', 'Supported', '2,700,000 / 690 = 3,913.0 per km2, the highest.'),
       ('2', 'Supported', 'Gatundo 300,000 to 360,000 = +20.0%, the highest (Arusi +15.0%, Furaha +12.2%, Dimbo +11.0%, Chera +10.2%, Bolemi +9.4%, Elgano +3.1%, Hirani -3.7%).'),
       ('3', 'Contradicted', '18% to 30% is a rise of 12 percentage points, which is a 66.7% relative increase, not 12%.'),
       ('4', 'Contradicted', 'Hirani fell from 820,000 to 790,000 (-3.7%).'),
       ('5', 'Supported', 'The 2024 populations add up to 9,145,000.'),
       ('6', 'Contradicted', '12,800 / 7,000 = 1.83 times, not more than twice.'),
       ('7', 'Contradicted', '86% of 900,000 households = 774,000, not about 400,000.'),
       ('8', 'Supported', 'The 2024 mean is 443 / 8 = 55.375%; Elgano has 55%, just below it.'),
       ('9', 'Contradicted', 'The 2024 median is (50 + 55) / 2 = 52.5%; Furaha has 50%, below it.'),
       ('10', 'Contradicted', 'Dimbo is lowest at 30%; Hirani has 48%.'),
       ('11', 'Supported', 'Dimbo: 455,000 / 18,200 = 25.0 per km2; 3,913.0 / 25.0 = 156.5 times.'),
       ('12', 'Not in the table', 'The table has no funding data.')]

SOLUTION = ('HIDDEN SOLUTION, S-0018 (administrators only)\n\nThe correct verdicts:\n' + '\n'.join('Claim %s: %s. %s' % k for k in KEY) +
  '\n\nThe traps: claim 3 (percentage points versus percent), claim 8 (true by the mean but a careless reader uses the median, 52.5, and calls it false), '
  'claim 9 (median, not mean), claim 7 (needs households x share), claim 2 and claim 4 (need every county\'s growth), claim 12 (no data: "Not in the table", not "Contradicted").\n'
  'Accept 11 or 12 right verdicts, each Contradicted one with the right figure and working. A verdict without working does not count as right.')

task(code='S-0018', domain='generalist-ai-training', kind='starter', level='advanced', minutes=90, hours=168,
  title='Check twelve claims against a data table',
  summary='A model wrote a confident paragraph about a county data table. Decide for each of twelve claims whether the table supports it, contradicts it or says nothing, with working and correct figures.',
  instructions='''A model was given the table below and wrote the paragraph below. Check every numbered claim against the table, and only against the table.

In claims.md, for each claim 1 to 12 give:
- a verdict: Supported, Contradicted or Not in the table;
- the working that proves it (the numbers from the table and the calculation);
- for a Contradicted claim, the correct figure or statement.

Use these definitions: population density is people per km2; growth is the percentage change from 2019 to 2024; "mean" and "median" are over the eight counties; a change in a percentage (such as electricity access) can be stated in percentage points or as a relative percent, and a claim is only Supported if it says the right one. Round to one decimal place where you need to.''',
  context='The data are fictional and for this exercise only.\n\ncounties.csv:\n' + TABLE + '\n\nTHE PARAGRAPH\n' + PARA,
  requirements=R('claims.md gives a verdict for all twelve claims using only Supported, Contradicted or Not in the table',
    'At least eleven of the twelve verdicts are correct',
    'Every verdict has working with the table\'s numbers and the calculation',
    'Every Contradicted claim has the correct figure or statement',
    'Percentage points and relative percent are kept apart, and mean and median are used as defined'),
  examples='Format:\nClaim 1: Supported. Working: ... = ... per km2, higher than every other county (next highest: ...).',
  constraints='Markdown. A calculator or a spreadsheet is fine.', deliverable='claims.md (in a zip, or typed in the answer box).', files=['claims.md'],
  rubric=C(('Correct verdicts', 50), ('Correct working and figures', 35), ('Clear, checkable write-up', 15)),
  reviewer_notes='Twelve claims: five Supported, six Contradicted, one Not in the table.',
  solution=SOLUTION, key_values=['3,913', '66.7%', '1.83', '774,000', '55.375', '52.5', '156.5', '25.0 per'])
