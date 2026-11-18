# C-0001 (paid calibration): find and fix every bug in a token-bucket rate limiter (reference solution and task text).
from fractions import Fraction as F
from common import task, R, C, expect

BUGGY = '''class TokenBucket:
    """Allows up to `capacity` requests at once, refilled at `rate` tokens per second."""

    def __init__(self, rate, capacity):
        self.rate = rate
        self.capacity = capacity
        self.tokens = capacity
        self.last = 0

    def allow(self, now, cost=1):
        elapsed = now - self.last
        self.tokens = self.tokens + elapsed * self.rate
        self.last = now
        if self.tokens > cost:
            self.tokens -= cost
            return True
        return False'''

class Bucket:   # the reference: every rule in the specification
    def __init__(self, rate, capacity):
        if isinstance(capacity, bool) or not isinstance(capacity, int) or capacity < 1: raise ValueError('capacity')
        self.rate = F(str(rate)); self.cap = F(capacity)
        if self.rate <= 0: raise ValueError('rate')
        self.tokens = self.cap; self.last = None
    def allow(self, now, cost=1):
        if isinstance(cost, bool) or not isinstance(cost, int) or cost < 1: raise ValueError('cost')
        now = F(str(now))
        if self.last is None: self.last = now
        if now > self.last:
            self.tokens = min(self.cap, self.tokens + (now - self.last) * self.rate); self.last = now
        if self.tokens >= cost:
            self.tokens -= cost; return True
        return False

class Buggy:    # the code as given, with a switch per bug, to prove each one changes the trace
    def __init__(self, rate, capacity, fix=()):
        self.fix = set(fix); self.rate = F(str(rate)) if 'exact' in self.fix else rate; self.capacity = capacity
        self.tokens = capacity if 'exact' not in self.fix else F(capacity); self.last = None if 'start' in self.fix else 0
    def allow(self, now, cost=1):
        n = F(str(now)) if 'exact' in self.fix else now
        if self.last is None: self.last = n
        elapsed = n - self.last
        if 'clock' in self.fix and elapsed < 0: elapsed = 0
        t = self.tokens + elapsed * self.rate
        if 'cap' in self.fix: t = min(t, self.capacity)
        self.tokens = t
        if not ('clock' in self.fix and n < self.last): self.last = n
        if (self.tokens >= cost) if 'ge' in self.fix else (self.tokens > cost):
            self.tokens -= cost; return True
        return False

TRACE = [(100, 1), (100, 1), (100, 1)] + [(100 + i, 1) for i in range(1, 11)] + [(105, 1), (115, 1), (120, 1), (200, 5), (200, 2), (230, 2), (230, 1), (231, 1), (240, 1), (300, 1), (280, 1), (300, 1)]
def run(b): return ''.join('T' if b.allow(t, c) else 'F' for t, c in TRACE)
ANS = run(Bucket(0.1, 2))
ALL = ('cap', 'ge', 'clock', 'exact', 'start')
expect(run(Buggy(0.1, 2, ALL)) == ANS, 'all fixes reproduce the reference')
for f in ('cap', 'ge', 'clock', 'exact'):
    expect(run(Buggy(0.1, 2, [x for x in ALL if x != f])) != ANS, 'leaving bug %s in must change the trace' % f)
expect(run(Buggy(0.1, 2, [x for x in ALL if x != 'start'])) == ANS, 'the start bug is latent once the cap is fixed')
for bad in [lambda: Bucket(0.1, 2).allow(1, 0), lambda: Bucket(0.1, 2).allow(1, True), lambda: Bucket(0, 2), lambda: Bucket(0.1, 0), lambda: Bucket(0.1, 2).allow(1, 1.5)]:
    try: bad(); expect(False, 'accepted a bad argument')
    except ValueError: pass

SPEC = '''- The bucket starts full (capacity tokens) at the moment of the first call to allow, whatever that time is.
- Between calls it refills at rate tokens per second, never above capacity.
- allow(now, cost) takes cost tokens and returns True if at least cost tokens are available (exactly cost is enough); otherwise it returns False and takes nothing.
- If now is earlier than the latest time seen (the clock went backwards), no tokens are added and the latest time stays where it was.
- Arithmetic is exact: a rate of 0.1 for 10 seconds adds exactly 1 token (use fractions, Decimal or integer units, not floats).
- cost must be a whole number of at least 1, capacity a whole number of at least 1, and rate greater than 0; anything else raises ValueError.'''

SOLUTION = ('HIDDEN SOLUTION, C-0001 (administrators only)\n\nExpected answers.txt (one line, one letter per call):\n' + ANS +
  '\n\nThe bugs, and the calls in the trace that each one changes:\n'
  '1. No cap at capacity (call 20: after 30 idle seconds the bucket holds 2, not 3, so the second request at t = 230 is refused).\n'
  '2. ">" instead of ">=" (call 2: exactly 1 token left must allow a cost of 1).\n'
  '3. The clock going backwards adds negative tokens and moves last back (call 24: at t = 280 after t = 300 the bucket still holds 1 token; the bug removes 2 and refuses it).\n'
  '4. Float accumulation: 0.1 added ten times is 0.9999999999999999, so call 13 at t = 110 is refused (it must be allowed).\n'
  '5. Latent: last = 0 at construction, so the first call refills from t = 0 instead of starting full at the first call. Once the cap is fixed it changes nothing in this trace; credit it as found, do not require it.\n'
  'Plus missing validation: cost 0, True, 1.5; capacity 0; rate 0 must raise ValueError (cost 0 otherwise always returns True).\n\n'
  'Leaving any one of bugs 1 to 4 in changes the expected trace (checked by the generator).\n\n'
  'A strong BUGS.md names each bug, the input that shows it, and the fix; the regression tests each fail on the original code and pass on the fix.')

task(code='C-0001', domain='software-engineering', kind='practice', level='advanced', minutes=180, hours=96,
  title='Find and fix every bug in a rate limiter',
  summary='A token-bucket rate limiter used in production has several bugs, some only visible after hours of traffic. Find them all, fix them, prove each with a failing test, and replay a request trace.',
  instructions='''The rate limiter below protects a payments API. Read the specification, then:

1. Write BUGS.md: every way the code breaks the specification, each with a short input that shows it and the fix.
2. Write limiter.py with a corrected TokenBucket(rate, capacity) and allow(now, cost=1) that meets the specification exactly.
3. Write test_limiter.py (pytest) with at least one regression test per bug; each must fail on the original code and pass on yours.
4. Replay the trace in the context on TokenBucket(rate=0.1, capacity=2) with your fixed code and write answers.txt: one line, one letter per call in order, T for allowed and F for refused.

SPECIFICATION
''' + SPEC + '''

THE CODE
''' + BUGGY,
  context='Trace (now, cost), in order; the numbers are seconds:\n' + '\n'.join('%d. %s, %d' % (i + 1, t, c) for i, (t, c) in enumerate(TRACE)),
  requirements=R('BUGS.md names every bug in the code against the specification, each with an input that shows it and the fix',
    'limiter.py meets every point of the specification, including the start time, the cap, exactly-enough tokens, a clock going backwards, exact arithmetic and validation',
    'test_limiter.py has a regression test per bug that fails on the original code and passes on the fix',
    'answers.txt is one line with one T or F per call of the trace, and it is correct',
    'README.md says how to run the tests'),
  examples='TokenBucket(1, 2): allow(10) True, allow(10) True, allow(10) False, allow(11) True.',
  constraints='Python 3.10 or later, standard library only (pytest for the tests).',
  deliverable='One zip with BUGS.md, limiter.py, test_limiter.py, answers.txt and README.md.', files=['BUGS.md', 'limiter.py', 'test_limiter.py', 'answers.txt', 'README.md'],
  rubric=C(('Every bug found and explained', 30), ('The fixed code meets the specification exactly', 25), ('The trace is correct', 25), ('Regression tests per bug', 20)),
  reviewer_notes='Four behavioural bugs, one latent one and missing validation; each behavioural bug alone flips at least one letter of the trace.',
  solution=SOLUTION, key_values=[ANS])
