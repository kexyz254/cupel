# S-0015: classifier metrics with exact tie, bin and clipping rules (reference solution and task text).
from fractions import Fraction as F
from decimal import Decimal, ROUND_HALF_UP
from math import log
from common import task, R, C, expect

ROWS = [('0.95', 1), ('0.9', 1), ('0.9', 0), ('0.85', 1), ('0.8', 1), ('0.8', 0), ('0.8', 1), ('0.75', 0), ('0.7', 1), ('0.7', 0),
        ('0.65', 1), ('0.6', 0), ('0.6', 1), ('0.6', 0), ('0.55', 0), ('0.5', 1), ('0.5', 0), ('0.45', 0), ('0.4', 1), ('0.4', 0),
        ('0.4', 0), ('0.35', 0), ('0.3', 1), ('0.3', 0), ('0.25', 0), ('0.2', 0), ('0.2', 1), ('0.2', 0), ('0.15', 0), ('0.1', 0),
        ('0.1', 1), ('0.05', 0), ('0.05', 0), ('0', 0), ('0', 1), ('1', 1), ('1', 0), ('0.99', 1), ('0.01', 0), ('0.33', 1)]
P = [F(p) for p, _ in ROWS]; Y = [y for _, y in ROWS]; N = len(ROWS)
CSV = 'id,p,y\n' + '\n'.join('%d,%s,%d' % (i + 1, p, y) for i, (p, y) in enumerate(ROWS))

def fx(x, places):
    v = Decimal(x.numerator) / Decimal(x.denominator) if isinstance(x, F) else Decimal(repr(x))
    return str(v.quantize(Decimal(1).scaleb(-places), ROUND_HALF_UP))

npos = sum(Y); nneg = N - npos
brier = sum((p - y) ** 2 for p, y in zip(P, Y)) / N
EPS = 1e-15
def clip(p): return min(max(float(p), EPS), 1 - EPS)
logloss = -sum(log(clip(p)) if y else log(1 - clip(p)) for p, y in zip(P, Y)) / N
# AUC: the share of (positive, negative) pairs ranked correctly, ties count one half
auc = sum((F(1) if pp > pn else F(1, 2) if pp == pn else F(0)) for pp, yp in zip(P, Y) if yp for pn, yn in zip(P, Y) if not yn) / (npos * nneg)
# ECE: five equal-width bins [0,0.2) [0.2,0.4) [0.4,0.6) [0.6,0.8) [0.8,1.0], the last one closed
def bin_of(p): return min(int(p * 5), 4)
bins = [[] for _ in range(5)]
for p, y in zip(P, Y): bins[bin_of(p)].append((p, y))
ece = sum(F(len(b), N) * abs(sum(p for p, _ in b) / len(b) - F(sum(y for _, y in b), len(b))) for b in bins if b)
# threshold: positive when p >= t; candidates are the distinct p values and 1.01; cost = FP + 4 FN; ties -> higher t
def at(t):
    fp = sum(1 for p, y in zip(P, Y) if p >= t and not y); fn = sum(1 for p, y in zip(P, Y) if p < t and y)
    tp = sum(1 for p, y in zip(P, Y) if p >= t and y)
    return fp, fn, tp
cands = sorted(set(P) | {F('1.01')})
best = min(cands, key=lambda t: (at(t)[0] + 4 * at(t)[1], -t))
bfp, bfn, _ = at(best)
fp5, fn5, tp5 = at(F('0.5'))
prec5 = F(tp5, tp5 + fp5); rec5 = F(tp5, npos)
ANS = ['n_pos=%d' % npos, 'n_neg=%d' % nneg, 'brier=' + fx(brier, 6), 'log_loss=' + fx(logloss, 6), 'auc=' + fx(auc, 6),
       'bin_counts=' + ','.join(str(len(b)) for b in bins), 'ece=' + fx(ece, 6),
       'best_threshold=' + format(float(best), 'g'), 'best_fp=%d' % bfp, 'best_fn=%d' % bfn, 'best_cost=%d' % (bfp + 4 * bfn),
       'precision_at_0.5=' + fx(prec5, 4), 'recall_at_0.5=' + fx(rec5, 4)]
# float binning would put 0.6 and others in the same bins here, but int(p*5) on floats is fragile: check exact bins against float bins
float_bins = [min(int(float(p) * 5), 4) for p in P]
expect([bin_of(p) for p in P] == float_bins, 'the exact and float bins agree for this data')
expect(npos == 17 and nneg == 23, 'counts %d %d' % (npos, nneg))
expect(logloss > 1.5, 'clipping dominates the log loss: %f' % logloss)

SOLUTION = ('HIDDEN SOLUTION, S-0015 (administrators only)\n\nExpected answers.txt:\n' + '\n'.join(ANS) +
  '\n\nWorking:\n- Brier = mean of (p - y)^2 over 40 rows = %s exactly.\n- Log loss uses p clipped to [1e-15, 1 - 1e-15]: rows 35 (p=0, y=1) and 37 (p=1, y=0) each add about 34.54, which dominates; without clipping it is infinite or an error.\n'
  '- AUC counts all %d positive-negative pairs; tied scores count one half (several ties: 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0, 1). AUC = %s.\n'
  '- Bins: p = 0.2, 0.4, 0.6 and 0.8 fall in the bin that STARTS at them; p = 1 is in the last bin. Counts %s. ECE = sum over bins of (n_b/N) x |mean p - mean y| = %s.\n'
  '- Threshold: candidates are the distinct p values and 1.01 (predict nothing positive); cost FP + 4 FN; best t = %s with FP %d, FN %d, cost %d (t = 0, flagging everything, also costs 23: the tie rule picks the higher threshold, 0.1).\n'
  '- At t = 0.5 (p >= 0.5 is positive): TP %d, FP %d, so precision %s and recall %s.\n\n'
  'Common wrong answers: no clipping (log loss inf or nan); AUC with ties counted as 0 or 1; p = 0.2 put in the first bin; threshold rule p > t instead of p >= t; '
  'ties in cost broken toward the lower threshold; p = 1.0 dropped from the last bin.\n'
  % (fx(brier, 6), npos * nneg, fx(auc, 6), ','.join(str(len(b)) for b in bins), fx(ece, 6), format(float(best), 'g'), bfp, bfn, bfp + 4 * bfn, tp5, fp5, fx(prec5, 4), fx(rec5, 4)))

task(code='S-0015', domain='data-science', kind='starter', level='advanced', minutes=150, hours=168,
  title='Score a classifier exactly: Brier, log loss, AUC with ties, calibration and a cost threshold',
  summary='From 40 predictions, compute Brier score, clipped log loss, tie-aware AUC, five-bin calibration error and the cost-minimising threshold, under exact rules for ties, bin edges and clipping.',
  instructions='''predictions.csv (in the context) holds 40 rows: a predicted probability p and the true label y (1 = fraud, 0 = not fraud). Compute, under these exact rules:

- brier: the mean of (p - y)^2.
- log_loss: the mean of -[y ln(p) + (1 - y) ln(1 - p)], natural log, with p first clipped to [1e-15, 1 - 1e-15].
- auc: the share of (positive, negative) pairs in which the positive has the higher p; a tie counts one half.
- ece: five equal-width bins [0, 0.2), [0.2, 0.4), [0.4, 0.6), [0.6, 0.8) and [0.8, 1.0] (the last one includes 1.0); ece is the sum over non-empty bins of (rows in bin / 40) x |mean p in bin - share of y = 1 in bin|.
- the threshold: predict fraud when p >= t. Try every distinct p in the data and also t = 1.01 (predict no fraud at all). The cost is (false positives) + 4 x (false negatives). Pick the t with the lowest cost; if several tie, pick the highest t.
- precision and recall when t = 0.5.

Write answers.txt with exactly these thirteen lines (values rounded half up: brier, log_loss, auc, ece to 6 decimals; precision and recall to 4; best_threshold as the plain number, for example 0.35):
n_pos=
n_neg=
brier=
log_loss=
auc=
bin_counts=   (five counts, comma-separated, in bin order)
ece=
best_threshold=
best_fp=
best_fn=
best_cost=
precision_at_0.5=
recall_at_0.5=

Put your code in metrics.py, and write notes.md (at most 150 words): which two rows dominate the log loss and why clipping matters, and what the threshold choice means for the fraud team.''',
  context='A fraud team compares models on these metrics every week, and small rule differences (how ties count, which bin 0.2 falls in, whether p = 1 is clipped) change the ranking. Graders compare every value exactly.\n\npredictions.csv:\n' + CSV,
  requirements=R('answers.txt has exactly the thirteen lines in the given order and format',
    'brier and log_loss are correct, with clipping applied as specified',
    'auc is correct, with ties counted as one half',
    'bin_counts and ece are correct, with the bin edges exactly as specified',
    'The best threshold, its false positives, false negatives and cost are correct, using p >= t, the given candidates and the tie rule',
    'precision_at_0.5 and recall_at_0.5 are correct',
    'metrics.py computes every value; notes.md (at most 150 words) names the two rows that dominate the log loss and explains the threshold for the fraud team'),
  examples='Five rows p,y: 0.9,1 / 0.6,0 / 0.6,1 / 0.2,0 / 0,0 give brier=0.114000, auc=0.916667 (five pairs right and one tie at 0.6, out of six), bin_counts=1,1,0,2,1.',
  constraints='Python 3.10 or later; numpy or scikit-learn allowed, but check that their defaults match these rules (several do not).',
  deliverable='One zip (or the answer boxes) with answers.txt, metrics.py and notes.md.', files=['answers.txt', 'metrics.py', 'notes.md'],
  rubric=C(('Every line of answers.txt is correct', 55), ('The rules for ties, bins, clipping and thresholds are applied exactly in metrics.py', 25), ('notes.md is right and useful', 20)),
  reviewer_notes='Every value is exact under the stated rules; library defaults (unclipped log loss, sklearn calibration bins, threshold p > t) give wrong answers.',
  solution=SOLUTION, key_values=[a.split('=', 1)[1] for a in ANS if len(a.split('=', 1)[1]) >= 4])

# the example in the task text
_ex = [(F('0.9'), 1), (F('0.6'), 0), (F('0.6'), 1), (F('0.2'), 0), (F(0), 0)]
_b = sum((p - y) ** 2 for p, y in _ex) / 5
_pos = [p for p, y in _ex if y]; _neg = [p for p, y in _ex if not y]
_auc = sum((F(1) if a > b else F(1, 2) if a == b else F(0)) for a in _pos for b in _neg) / (len(_pos) * len(_neg))
_bins = [0] * 5
for p, _ in _ex: _bins[min(int(p * 5), 4)] += 1
expect(fx(_b, 6) == '0.114000' and fx(_auc, 6) == '0.916667' and _bins == [1, 1, 0, 2, 1], 'example %s %s %s' % (fx(_b, 6), fx(_auc, 6), _bins))
