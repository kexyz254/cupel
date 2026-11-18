# C-0003 (paid calibration): grade six answers with a point rubric, exactly (reference solution and task text).
from common import task, R, C, expect

PROBLEM = ('A boda-boda rider earns KES 120 per trip and makes 14 trips a day, 6 days a week. Each trip averages 5 km. The motorbike uses 1 litre of fuel per 35 km, '
           'and fuel costs KES 180 per litre. The rider also pays KES 1,400 a week on the motorbike loan. What is the rider\'s weekly profit? Show your working.')
rev = 120 * 14 * 6; km = 14 * 6 * 5; litres = km / 35; fuel = litres * 180; profit = rev - fuel - 1400
expect((rev, km, litres, fuel, profit) == (10080, 420, 12, 2160, 6520), 'the worked answer')

RUBRIC = '''P1 (1 point): the weekly income is KES 10,080, with its working.
P2 (1 point): the weekly fuel cost is KES 2,160, with the litres (or the cost per km or per trip) shown.
P3 (1 point): the final answer is exactly KES 6,520 and is labelled in shillings (KES or Ksh). No credit for a wrong final number, even if the method was right.
P4 (1 point): every step has working, and no two statements in the answer contradict each other.
Score each point 0 or 1 independently: an error in an earlier step does not cost a later point twice, but a wrong number never earns its own point.'''

ANSWERS = [
'''Income: 120 x 14 = 1,680 a day; x 6 days = KES 10,080.
Distance: 14 x 5 = 70 km a day; x 6 = 420 km. Fuel: 420 / 35 = 12 litres x 180 = KES 2,160.
Profit: 10,080 - 2,160 - 1,400 = KES 6,520 a week.''',
'''Daily income 120 x 14 = 1,680. Weekly: 1,680 x 7 = KES 11,760.
Weekly km: 70 x 7 = 490 km, which is 14 litres, so fuel is 14 x 180 = KES 2,520.
Profit = 11,760 - 2,520 - 1,400 = KES 7,840.''',
'''Income per week = 120 x 14 x 6 = KES 10,080.
Fuel: 420 km a week at 35 km per litre = 12 litres = KES 2,160.
Weekly profit = 10,080 - 2,160 = KES 7,920.''',
'''The rider makes KES 6,520 profit a week.''',
'''Income: 14 trips x 6 days x KES 120 = KES 10,080.
Fuel per trip: 5 km / 35 km per litre x 180 = KES 25.71; for 84 trips that is about KES 2,160.
Profit: 10,080 - 2,160 - 1,400 = 6,520 litres.''',
'''Income: 120 x 14 x 6 = 10,080.
Fuel: 420 km / 35 = 12 L, 12 x 180 = 2,160.
10,080 - 2,160 - 1,400 = 6,520.
Weekly profit: KES 6,250.''']
GOLD = [(1, 1, 1, 1), (0, 0, 0, 1), (1, 1, 0, 1), (0, 0, 1, 0), (1, 1, 0, 1), (1, 1, 0, 0)]
expect(len(ANSWERS) == len(GOLD) == 6, 'six answers')
TOTALS = [sum(g) for g in GOLD]
WHY = ['Answer 1: 4 (P1 1, P2 1, P3 1, P4 1). Every step right and shown.',
       'Answer 2: 1 (P1 0, P2 0, P3 0, P4 1). Uses 7 days, so income, fuel and profit are all wrong numbers; the working is complete and consistent, so P4 stands.',
       'Answer 3: 3 (P1 1, P2 1, P3 0, P4 1). Forgets the KES 1,400 loan: the final number is wrong; everything else right and shown.',
       'Answer 4: 1 (P1 0, P2 0, P3 1, P4 0). The final answer is right and labelled, but there is no working at all.',
       'Answer 5: 3 (P1 1, P2 1, P3 0, P4 1). The method and numbers are right, but the final answer is labelled "litres", not shillings, so P3 fails. "About KES 2,160" from 84 x 25.71 = 2,159.64 is acceptable rounding for P2.',
       'Answer 6: 2 (P1 1, P2 1, P3 0, P4 0). The working reaches 6,520 but the final line says KES 6,250: the final answer is wrong (P3) and contradicts the working (P4). Some graders give P3 here for "the working shows 6,520": the rubric says the final answer.']

SOLUTION = ('HIDDEN SOLUTION, C-0003 (administrators only)\n\nThe worked answer: income 120 x 14 x 6 = 10,080; distance 420 km = 12 litres = KES 2,160 of fuel; profit 10,080 - 2,160 - 1,400 = KES 6,520.\n\n'
  'Expected grades.csv:\nanswer,P1,P2,P3,P4,total\n' + '\n'.join('%d,%s,%d' % (i + 1, ','.join(str(x) for x in g), sum(g)) for i, g in enumerate(GOLD)) +
  '\n\nWhy:\n' + '\n'.join(WHY) +
  '\n\nAccept when at least 22 of the 24 point scores match and at least 5 of the 6 totals match. The most ambiguous rubric point is P4 '
  '(what counts as "working", and whether a contradiction in the last line loses it) or P3 (labelling); a good fix is concrete, for example '
  '"P3: the last stated number is the final answer".')

task(code='C-0003', domain='generalist-ai-training', kind='practice', level='advanced', minutes=90, hours=72,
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
  solution=SOLUTION, key_values=['4,1,3,1,3,2'])
