# S-0014: an A/B test with a broken split and Simpson's paradox (reference solution and task text).
from math import sqrt, erfc
from fractions import Fraction as F
from decimal import Decimal, ROUND_HALF_UP
from common import task, R, C, expect

DATA = {('mobile', 'A'): (8000, 320), ('mobile', 'B'): (9600, 408), ('desktop', 'A'): (4000, 480), ('desktop', 'B'): (2400, 300)}
def tot(arm): return tuple(sum(DATA[(s, arm)][i] for s in ('mobile', 'desktop')) for i in (0, 1))
nA, cA = tot('A'); nB, cB = tot('B')
def fx(x, places):
    q = Decimal(1).scaleb(-places)
    v = (Decimal(x.numerator) / Decimal(x.denominator)) if isinstance(x, F) else Decimal(repr(x))
    return str(v.quantize(q, ROUND_HALF_UP))
pA = F(cA, nA); pB = F(cB, nB)
pool = F(cA + cB, nA + nB)
se = sqrt(float(pool * (1 - pool) * (F(1, nA) + F(1, nB))))
z = float(pB - pA) / se
p_z = erfc(abs(z) / sqrt(2))
def srm(a, b):
    e = F(a + b, 2); x2 = (a - e) ** 2 / e + (b - e) ** 2 / e
    return x2, erfc(sqrt(float(x2) / 2))
x2_all, p_all = srm(nA, nB)
x2_mob, p_mob = srm(DATA[('mobile', 'A')][0], DATA[('mobile', 'B')][0])
x2_desk, p_desk = srm(DATA[('desktop', 'A')][0], DATA[('desktop', 'B')][0])
def rate(s, a): n, c = DATA[(s, a)]; return F(c, n)
d_mob = (rate('mobile', 'B') - rate('mobile', 'A')) * 100
d_desk = (rate('desktop', 'B') - rate('desktop', 'A')) * 100
share_mob = F(DATA[('mobile', 'A')][0] + DATA[('mobile', 'B')][0], nA + nB)
w = d_mob * share_mob + d_desk * (1 - share_mob)
ANS = ['conv_A_pct=' + fx(pA * 100, 4), 'conv_B_pct=' + fx(pB * 100, 4), 'diff_overall_pp=' + fx((pB - pA) * 100, 4),
       'z_overall=' + fx(z, 3), 'p_overall=' + format(p_z, '.2e'), 'diff_mobile_pp=' + fx(d_mob, 4), 'diff_desktop_pp=' + fx(d_desk, 4),
       'srm_overall_chi2=' + fx(x2_all, 2), 'srm_overall_p=' + format(p_all, '.2e'), 'srm_mobile_chi2=' + fx(x2_mob, 2), 'srm_mobile_p=' + format(p_mob, '.2e'),
       'srm_desktop_chi2=' + fx(x2_desk, 2), 'srm_desktop_p=' + format(p_desk, '.2e'), 'weighted_diff_pp=' + fx(w, 4), 'decision=rerun']
expect(ANS[:4] == ['conv_A_pct=6.6667', 'conv_B_pct=5.9000', 'diff_overall_pp=-0.7667', 'z_overall=-2.447'], 'overall ' + repr(ANS[:4]))
expect(ANS[5:8] == ['diff_mobile_pp=0.2500', 'diff_desktop_pp=0.5000', 'srm_overall_chi2=0.00'] and ANS[-2] == 'weighted_diff_pp=0.3167', 'segments ' + repr(ANS))
expect(abs(p_z - 0.0144) < 0.0002 and p_all == 1.0 and p_mob < 1e-30 and p_desk < 1e-80, 'p values')

TABLE = '''segment,variant,users,conversions
mobile,A,8000,320
mobile,B,9600,408
desktop,A,4000,480
desktop,B,2400,300'''

SOLUTION = ('HIDDEN SOLUTION, S-0014 (administrators only)\n\nExpected answers.txt:\n' + '\n'.join(ANS) +
  '\n\nWorking:\n- Overall: A 800/12000, B 708/12000. Pooled p = 1508/24000 = 0.0628333; SE = sqrt(p(1-p)(1/12000+1/12000)) = %.7f; z = -0.0076667 / SE = %.4f; two-sided p = erfc(|z|/sqrt 2) = %.4g.\n'
  '- Segments: mobile 4.00%% vs 4.25%% (+0.25 pp), desktop 12.00%% vs 12.50%% (+0.50 pp): B is better in BOTH segments yet worse overall (Simpson\'s paradox), because B received far more of the low-converting mobile traffic.\n'
  '- Sample ratio: overall 12000 vs 12000 looks perfect (chi-square 0), but within segments the 50/50 design is badly broken: mobile chi-square %.2f, desktop %.2f, p-values far below 0.001. A correct randomiser splits each segment about evenly too, so assignment (or tracking of desktop B users) is broken.\n'
  '- Segment-weighted difference (weights 17600/24000 and 6400/24000): +%.4f pp.\n'
  '- Decision: rerun. The overall z-test says B is significantly worse (p about 0.014), but that comparison is confounded and the split is broken; even the per-segment wins cannot be trusted while the assignment is broken. Find why desktop B is short (likely 1,600 desktop users lost or mis-bucketed) and mobile B is long, fix it, and rerun. Shipping B or keeping A on this data is wrong.\n\n'
  'What a strong report.md says: the headline result reverses within segments; the reason is the different segment mix by arm; the within-segment SRM proves the randomisation or logging is broken; overall SRM of 0 hid it; no decision should be made; next steps are to audit assignment and logging, then rerun with an SRM check per segment.\n'
  'Common wrong answers: "ship A, B is significantly worse" (falls for the pooled test); "ship B, it wins in every segment" (ignores the broken split); a chi-square on conversions instead of users for SRM; p-values printed as 0.\n'
  % (se, z, p_z, x2_mob, x2_desk, w))

task(code='S-0014', domain='data-science', kind='starter', level='advanced', minutes=150, hours=168,
  title='Judge an A/B test that lies: Simpson\'s paradox and a broken split',
  summary='Compute the headline test, the per-segment effects, sample-ratio checks and a weighted effect for a checkout experiment, then decide whether to ship, keep or rerun, and explain why.',
  instructions='''A checkout experiment ran for two weeks with a designed 50/50 split between variant A (current button) and variant B (new button). The results are in the table in the context.

Compute the following and write answers.txt with exactly these fifteen lines (fill in the values; percentages and percentage points to 4 decimals, z to 3 decimals, chi-square to 2 decimals, every p-value written as Python's format(p, ".2e"), rounding half up):
conv_A_pct=      (A's overall conversion rate, in percent)
conv_B_pct=
diff_overall_pp= (B minus A, percentage points)
z_overall=       (pooled two-proportion z statistic for B minus A)
p_overall=       (two-sided p-value of that z)
diff_mobile_pp=  (B minus A within mobile)
diff_desktop_pp= (B minus A within desktop)
srm_overall_chi2= (chi-square goodness-of-fit of users per arm against 50/50, one degree of freedom)
srm_overall_p=
srm_mobile_chi2= (the same test within mobile only)
srm_mobile_p=
srm_desktop_chi2=
srm_desktop_p=
weighted_diff_pp= (the segment differences weighted by each segment's share of all users in the test)
decision=        (one of ship_B, keep_A, rerun)

Then write report.md for the product manager, at most 300 words: what the headline number says, what the segments say, why they disagree, what the sample-ratio checks show and what that means, your decision and the next steps. Put the code you used in analysis.py.''',
  context='The product manager has already seen the dashboard, which shows only the overall rates, and wants to remove variant B. The data team must say whether that conclusion holds.\n\nresults.csv:\n' + TABLE + '\n\nUse the normal approximation for z (pooled standard error) and the chi-square distribution with one degree of freedom for the sample-ratio checks.',
  requirements=R('answers.txt has exactly the fifteen lines in the given order and format',
    'The overall rates, the difference, the pooled z and its two-sided p-value are correct',
    'The per-segment differences and the segment-weighted difference are correct',
    'The three sample-ratio checks (overall, mobile, desktop) are computed on users per arm and are correct',
    'The decision is right and follows from the evidence',
    'report.md (at most 300 words) explains the disagreement between overall and segment results, what the sample-ratio checks mean, the decision and concrete next steps, in plain words for a product manager',
    'analysis.py contains the code that produced the numbers'),
  examples='A different, small table: A 1000 users 100 conversions, B 1000 users 120 conversions gives conv_A_pct=10.0000, conv_B_pct=12.0000, diff_overall_pp=2.0000, z_overall=1.429, p_overall=1.53e-01, srm_overall_chi2=0.00, srm_overall_p=1.00e+00.',
  constraints='Python 3.10 or later (scipy allowed but not needed: math.erfc gives both p-values).',
  deliverable='One zip (or the answer boxes) with answers.txt, report.md and analysis.py.', files=['answers.txt', 'report.md', 'analysis.py'],
  rubric=C(('Every line of answers.txt is correct', 45), ('The decision is right and justified by the sample-ratio and segment evidence', 25), ('report.md is accurate, plain and actionable', 20), ('analysis.py reproduces the numbers', 10)),
  reviewer_notes='Simpson\'s paradox plus a within-segment sample-ratio mismatch hidden by a perfect overall split. The right decision is rerun.',
  solution=SOLUTION, key_values=[a.split('=', 1)[1] for a in ANS if a.split('=', 1)[1] not in ('0.00',) and len(a.split('=', 1)[1]) >= 4] + ['rerun'])

# the example in the task text must be right
_n = 1000; _pa = F(100, _n); _pb = F(120, _n); _pool = F(220, 2000)
_z = float(_pb - _pa) / sqrt(float(_pool * (1 - _pool) * F(2, _n)))
expect(fx(_z, 3) == '1.429' and format(erfc(abs(_z) / sqrt(2)), '.2e') == '1.53e-01', 'example z %s p %s' % (fx(_z, 3), format(erfc(abs(_z) / sqrt(2)), '.2e')))
