# C-0006 (replaces C-0003, paid calibration): grade six answers with a point rubric, exactly (global version: a delivery courier in US dollars).
# The six answers keep C-0003's six grading situations; every number is recomputed here.
from common import task, R, C, expect

PROBLEM = ('A delivery courier earns $12 per delivery and makes 14 deliveries a day, 6 days a week. Each delivery averages 5 km. The scooter uses 1 litre of fuel per 35 km, '
           'and fuel costs $2 per litre. The courier also pays $140 a week to lease the scooter. What is the courier\'s weekly profit? Show your working.')
rev = 12 * 14 * 6; km = 14 * 6 * 5; litres = km / 35; fuel = litres * 2; profit = rev - fuel - 140
expect((rev, km, litres, fuel, profit) == (1008, 420, 12, 24, 844), 'the worked answer')
# the wrong numbers the answers use
rev7 = 12 * 14 * 7; km7 = 14 * 7 * 5; fuel7 = km7 / 35 * 2
expect((rev7, km7, fuel7, rev7 - fuel7 - 140) == (1176, 490, 28, 1008), 'answer 2 (7 days)')
expect(rev - fuel == 984, 'answer 3 (no lease)')
per_trip = 5 / 35 * 2
expect(round(per_trip, 2) == 0.29 and round(84 * round(per_trip, 2), 2) == 24.36, 'answer 5 (per delivery, rounded)')

RUBRIC = '''P1 (1 point): the weekly income is $1,008, with its working.
P2 (1 point): the weekly fuel cost is $24, with the litres (or the cost per km or per delivery) shown.
P3 (1 point): the final answer is exactly $844 and is labelled in dollars ($ or USD). No credit for a wrong final number, even if the method was right.
P4 (1 point): every step has working, and no two statements in the answer contradict each other.
Score each point 0 or 1 independently: an error in an earlier step does not cost a later point twice, but a wrong number never earns its own point.'''

ANSWERS = [
'''Income: 12 x 14 = 168 a day; x 6 days = $1,008.
Distance: 14 x 5 = 70 km a day; x 6 = 420 km. Fuel: 420 / 35 = 12 litres x 2 = $24.
Profit: 1,008 - 24 - 140 = $844 a week.''',
'''Daily income 12 x 14 = 168. Weekly: 168 x 7 = $1,176.
Weekly km: 70 x 7 = 490 km, which is 14 litres, so fuel is 14 x 2 = $28.
Profit = 1,176 - 28 - 140 = $1,008.''',
'''Income per week = 12 x 14 x 6 = $1,008.
Fuel: 420 km a week at 35 km per litre = 12 litres = $24.
Weekly profit = 1,008 - 24 = $984.''',
'''The courier makes $844 profit a week.''',
'''Income: 14 deliveries x 6 days x $12 = $1,008.
Fuel per delivery: 5 km / 35 km per litre x $2 = $0.29; for 84 deliveries that is about $24.
Profit: 1,008 - 24 - 140 = 844 litres.''',
'''Income: 12 x 14 x 6 = 1,008.
Fuel: 420 km / 35 = 12 L, 12 x 2 = 24.
1,008 - 24 - 140 = 844.
Weekly profit: $848.''']
GOLD = [(1, 1, 1, 1), (0, 0, 0, 1), (1, 1, 0, 1), (0, 0, 1, 0), (1, 1, 0, 1), (1, 1, 0, 0)]
expect(len(ANSWERS) == len(GOLD) == 6, 'six answers')
for i, want in enumerate(['$844 a week', '$1,008.', '$984.', '$844 profit', '844 litres', '$848']):
    expect(want in ANSWERS[i], 'answer %d says %s' % (i + 1, want))
WHY = ['Answer 1: 4 (P1 1, P2 1, P3 1, P4 1). Every step right and shown.',
       'Answer 2: 1 (P1 0, P2 0, P3 0, P4 1). Uses 7 days, so income, fuel and profit are all wrong numbers; the working is complete and consistent, so P4 stands. (Its profit, $1,008, happens to equal the right income: it is still a wrong final answer.)',
       'Answer 3: 3 (P1 1, P2 1, P3 0, P4 1). Forgets the $140 lease: the final number is wrong; everything else right and shown.',
       'Answer 4: 1 (P1 0, P2 0, P3 1, P4 0). The final answer is right and labelled, but there is no working at all.',
       'Answer 5: 3 (P1 1, P2 1, P3 0, P4 1). The method and numbers are right, but the final answer is labelled "litres", not dollars, so P3 fails. "About $24" from 84 x 0.29 = 24.36 is acceptable rounding for P2.',
       'Answer 6: 2 (P1 1, P2 1, P3 0, P4 0). The working reaches 844 but the final line says $848: the final answer is wrong (P3) and contradicts the working (P4). Some graders give P3 here for "the working shows 844": the rubric says the final answer.']

SOLUTION = ('HIDDEN SOLUTION, C-0006 (administrators only)\n\nThe worked answer: income 12 x 14 x 6 = $1,008; distance 420 km = 12 litres = $24 of fuel; profit 1,008 - 24 - 140 = $844.\n\n'
  'Expected grades.csv:\nanswer,P1,P2,P3,P4,total\n' + '\n'.join('%d,%s,%d' % (i + 1, ','.join(str(x) for x in g), sum(g)) for i, g in enumerate(GOLD)) +
  '\n\nWhy:\n' + '\n'.join(WHY) +
  '\n\nAccept when at least 22 of the 24 point scores match and at least 5 of the 6 totals match. The most ambiguous rubric point is P4 '
  '(what counts as "working", and whether a contradiction in the last line loses it) or P3 (labelling); a good fix is concrete, for example '
  '"P3: the last stated number is the final answer".')

task(code='C-0006', domain='generalist-ai-training', kind='practice', level='advanced', minutes=90, hours=72,
  title='Grade six answers with a point rubric, exactly',
  summary='Apply a four-point rubric to six answers to a weekly-profit problem, point by point, the way a calibrated grader would, then name the rubric\'s weakest point and fix it.',
  instructions='''Six learners answered the problem below. Grade each answer against the rubric, point by point, exactly as written: do not reward what the rubric does not ask for, and do not take off points it does not allow.

1. Solve the problem yourself first and show the working in grades.md.
2. Write grades.csv with the header answer,P1,P2,P3,P4,total and one row per answer (each point 0 or 1).
3. In grades.md, justify every point you gave or withheld in one sentence, quoting the answer where it helps.
4. In grades.md, name the rubric point that two careful graders are most likely to score differently, and rewrite it so they would agree.''',
  context='THE PROBLEM\n' + PROBLEM + '\n\nTHE RUBRIC\n' + RUBRIC + '\n\n' + '\n\n'.join('ANSWER %d\n%s' % (i + 1, a) for i, a in enumerate(ANSWERS)),
  requirements=R('grades.md shows a correct worked solution to the problem',
    'grades.csv has the header and six rows, each point 0 or 1, and the totals add up',
    'At least 22 of the 24 point scores and at least 5 of the 6 totals agree with a calibrated grading of the rubric as written',
    'Every point given or withheld is justified in one sentence that ties it to the rubric',
    'grades.md names the most ambiguous rubric point and rewrites it so that two graders would agree'),
  examples='grades.csv format:\nanswer,P1,P2,P3,P4,total\n1,1,0,1,1,3',
  constraints='Markdown and CSV. Write it yourself.', deliverable='One zip with grades.csv and grades.md.', files=['grades.csv', 'grades.md'],
  rubric=C(('Point scores agree with the calibrated grading', 55), ('Justifications follow the rubric as written', 25), ('The rubric fix is concrete and would make graders agree', 20)),
  reviewer_notes='Gold totals 4, 1, 3, 1, 3, 2. Answers 5 and 6 test P3 (label, and last line versus working).',
  solution=SOLUTION, key_values=['4,1,3,1,3,2'], replaces='C-0003')
