# S-0011: version range resolver (reference solution and task text).
import re
from common import task, R, C, expect

NUM = r'0|[1-9]\d*'
IDENT = r'(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)'
VER = re.compile(r'^(%s)\.(%s)\.(%s)(?:-(%s(?:\.%s)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$' % (NUM, NUM, NUM, IDENT, IDENT))

def parse_version(s):
    m = VER.match(s)
    if not m:
        return None
    pre = tuple(int(x) if x.isdigit() else x for x in m.group(4).split('.')) if m.group(4) else ()
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), pre)

def cmp_pre(a, b):
    if a == b: return 0
    if not a: return 1          # a release ranks above any prerelease of it
    if not b: return -1
    for x, y in zip(a, b):
        if x == y: continue
        if isinstance(x, int) and isinstance(y, int): return -1 if x < y else 1
        if isinstance(x, int): return -1     # numeric identifiers rank below alphanumeric ones
        if isinstance(y, int): return 1
        return -1 if x < y else 1            # ASCII order
    return -1 if len(a) < len(b) else 1

def cmp(a, b):
    if a[:3] != b[:3]: return -1 if a[:3] < b[:3] else 1
    return cmp_pre(a[3], b[3])

# a comparator: (op, version) with op in >= > <= < =
PART = re.compile(r'^(?:([<>]=?|=)\s*)?v?(\*|[xX]|%s)(?:\.(\*|[xX]|%s))?(?:\.(\*|[xX]|%s))?(?:-(%s(?:\.%s)*))?(?:\+[0-9A-Za-z.-]+)?$' % (NUM, NUM, NUM, IDENT, IDENT))
WILD = ('*', 'x', 'X')

def partial(text):
    m = PART.match(text)
    if not m: raise ValueError('bad comparator: ' + text)
    op, a, b, c, pre = m.groups()
    parts = [a, b, c]
    n = 0
    for p in parts:
        if p is None or p in WILD: break
        n += 1
    if any(p is not None and p not in WILD for p in parts[n:]): raise ValueError('a number after a wildcard: ' + text)
    if pre and n < 3: raise ValueError('a prerelease needs a full version: ' + text)
    nums = [int(p) for p in parts[:n]]
    pre_t = tuple(int(x) if x.isdigit() else x for x in pre.split('.')) if pre else ()
    return op or '', nums, pre_t

def V(maj, mi, pa, pre=()): return (maj, mi, pa, pre)
ZERO = (0,)   # the lowest prerelease: <X.Y.Z-0 excludes every prerelease of X.Y.Z

def bump(nums):
    if len(nums) == 1: return V(nums[0] + 1, 0, 0, ZERO)
    return V(nums[0], nums[1] + 1, 0, ZERO)

def desugar_simple(op, nums, pre):
    """op and a partial version -> list of (op, version) comparators."""
    n = len(nums)
    if n == 0:
        return [('>=', V(0, 0, 0))] if op in ('', '=', '>=', '<=') else ([('<', V(0, 0, 0, ZERO))] if op == '<' else [('<', V(0, 0, 0, ZERO))])
    if n == 3:
        v = V(nums[0], nums[1], nums[2], pre)
        return [('=' if op in ('', '=') else op, v)]
    lo = V(nums[0], nums[1] if n > 1 else 0, 0)
    hi = bump(nums)
    if op in ('', '='): return [('>=', lo), ('<', hi)]
    if op == '>=': return [('>=', lo)]
    if op == '>': return [('>=', V(hi[0], hi[1], hi[2]))]
    if op == '<': return [('<', V(lo[0], lo[1], lo[2], ZERO))]
    if op == '<=': return [('<', hi)]
    raise ValueError(op)

def tilde(nums, pre):
    n = len(nums)
    if n == 0: return [('>=', V(0, 0, 0))]
    lo = V(nums[0], nums[1] if n > 1 else 0, nums[2] if n > 2 else 0, pre)
    hi = bump(nums[:2]) if n >= 2 else bump(nums[:1])
    return [('>=', lo), ('<', hi)]

def caret(nums, pre):
    n = len(nums)
    if n == 0: return [('>=', V(0, 0, 0))]
    M = nums[0]; m = nums[1] if n > 1 else 0; p = nums[2] if n > 2 else 0
    lo = V(M, m, p, pre)
    if M > 0 or n == 1: hi = V(M + 1, 0, 0, ZERO)
    elif m > 0 or n == 2: hi = V(0, m + 1, 0, ZERO)
    else: hi = V(0, 0, p + 1, ZERO)
    return [('>=', lo), ('<', hi)]

def hyphen(a, b):
    _, an, ap = partial(a); _, bn, bp = partial(b)
    lo = V(an[0] if an else 0, an[1] if len(an) > 1 else 0, an[2] if len(an) > 2 else 0, ap)
    if len(bn) == 3: hi = [('<=', V(bn[0], bn[1], bn[2], bp))]
    elif not bn: hi = []
    else: hi = [('<', bump(bn))]
    return [('>=', lo)] + hi

def parse_range(text):
    if not isinstance(text, str) or not text.strip(): raise ValueError('empty range')
    sets = []
    for raw in text.split('||'):
        s = raw.strip()
        if not s: raise ValueError('empty set in range')
        comps = []; written = []   # written: versions named in the range itself, for the prerelease rule
        hm = re.match(r'^(\S+)\s+-\s+(\S+)$', s)
        if hm:
            for side in hm.groups():
                o, ns, pr = partial(side)
                if o: raise ValueError('no operator inside a hyphen range')
                if pr: written.append(V(ns[0], ns[1], ns[2], pr))
            comps = hyphen(*hm.groups())
        else:
            toks = re.findall(r'[<>]=?\s*\S+|=\s*\S+|\S+', s)
            if any(t in ('-',) for t in toks): raise ValueError('bad hyphen range')
            for tok in toks:
                if tok[0] in '~^':
                    o, ns, pr = partial(tok[1:])
                    if o: raise ValueError('bad comparator: ' + tok)
                    comps += tilde(ns, pr) if tok[0] == '~' else caret(ns, pr)
                else:
                    o, ns, pr = partial(tok)
                    comps += desugar_simple(o, ns, pr)
                if pr: written.append(V(ns[0], ns[1], ns[2], pr))
        sets.append((comps, written))
    return sets

def holds(v, op, w):
    c = cmp(v, w)
    return {'=': c == 0, '>=': c >= 0, '>': c > 0, '<=': c <= 0, '<': c < 0}[op]

def satisfies(v, sets):
    for comps, written in sets:
        if not all(holds(v, op, w) for op, w in comps): continue
        if v[3] and not any(w[:3] == v[:3] for w in written): continue
        return True
    return False

def max_satisfying(versions, rng):
    sets = parse_range(rng)
    best = None; best_v = None
    for s in versions:
        v = parse_version(s) if isinstance(s, str) else None
        if v is None or not satisfies(v, sets): continue
        if best_v is None or cmp(v, best_v) > 0:
            best, best_v = s, v
    return best

VERSIONS = ['0.0.3', '0.0.4', '0.1.0', '0.2.9', '0.3.0-alpha', '0.3.0', '1.0.0-rc.1', '1.0.0', '1.2.2', '1.2.3-alpha.1', '1.2.3-alpha.10', '1.2.3-alpha.2',
            '1.2.3-beta', '1.2.3', '1.2.4-rc.1', '1.2.9+build.7', '1.2.9', '1.3.0-0', '1.10.0', '2.0.0-alpha', '2.0.0', '2.4.1', '3.0.0-beta.1',
            '01.2.3', '1.2', '1.2.3-01', '1.2.3-alpha..1']
RANGES = ['^1.2.3', '~1.2.3', '^0.2.3', '^0.0.3', '>=1.2.3-alpha.2 <1.2.3', '1.2.3-alpha.1 - 1.2.3-alpha.9', '<2.0.0', '1.2.x || >=2.4.0 <3',
          '<=1.0 >0.2', '^0', '~2.0.0-alpha', '>=2.0.0-beta <3.0.0-beta.2']
ANS = [max_satisfying(VERSIONS, r) or 'none' for r in RANGES]
expect(ANS == ['1.10.0', '1.2.9+build.7', '0.2.9', '0.0.3', '1.2.3-beta', '1.2.3-alpha.2', '1.10.0', '2.4.1', '1.0.0', '0.3.0', '2.0.0', '3.0.0-beta.1'], 'hand-checked: ' + repr(ANS))
expect([parse_version(x) for x in ['01.2.3', '1.2', '1.2.3-01', '1.2.3-alpha..1']] == [None] * 4, 'invalid versions are skipped')
# precedence chain from SemVer 2.0.0 section 11
chain = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0']
expect(all(cmp(parse_version(a), parse_version(b)) < 0 for a, b in zip(chain, chain[1:])), 'semver precedence chain')
EXAMPLES = [(['1.0.0', '1.4.2', '2.0.0'], '^1.0.0'), (['1.2.0', '1.2.5', '1.3.0'], '~1.2.0'), (['0.4.0', '0.4.7', '0.5.0'], '^0.4.1'),
            (['2.0.0-rc.1', '1.9.9'], '>=1.0.0'), (['2.0.0-rc.1', '2.0.0-rc.2'], '>=2.0.0-rc.1'), (['1.0.0', '1.1.0'], '>=3.0.0')]
EX = [max_satisfying(v, r) for v, r in EXAMPLES]
expect(EX == ['1.4.2', '1.2.5', '0.4.7', '1.9.9', '2.0.0-rc.2', None], 'examples ' + repr(EX))
HIDDEN = [('*', VERSIONS), ('1.2.3-alpha - 1.2.3', VERSIONS), ('>1.2.9', VERSIONS), ('=1.2.9', VERSIONS), ('<1.2.3-alpha.2', ['1.2.3-alpha.1', '1.2.2', '1.2.3-alpha.10']),
          ('^1.2.3-beta', ['1.2.3-beta.1', '1.2.4-alpha', '1.9.0']), ('1.x || 0.0.3', ['0.0.3', '0.9.0']), ('>=1.2.3 <1.2.3', VERSIONS)]
HID = [(r, max_satisfying(v, r)) for r, v in HIDDEN]
for bad in ['', '^1.2.3 ||', '>=', '1.2.3 -', '~>1.2', '1.x.3', '1.2.3-beta - ', '^1.2.3-01']:
    try:
        max_satisfying(VERSIONS, bad); expect(False, 'accepted range ' + repr(bad))
    except ValueError:
        pass

SOLUTION = ('HIDDEN SOLUTION, S-0011 (administrators only)\n\nExpected answers.txt, one line per range, in order:\n' +
  '\n'.join('%-34s -> %s' % (r, a) for r, a in zip(RANGES, ANS)) + '\n(answers.txt holds only the right-hand values, one per line)\n\n'
  'Why the hard ones are what they are:\n'
  '- ^1.2.3 and <2.0.0: 1.10.0 beats 1.2.9 numerically; comparing as strings gives 1.2.9 (wrong).\n'
  '- ~1.2.3: 1.2.9+build.7 and 1.2.9 have equal precedence (build metadata is ignored) and the earlier one in the list wins.\n'
  '- >=1.2.3-alpha.2 <1.2.3: prereleases of 1.2.3 are allowed because a comparator names 1.2.3-alpha.2; beta ranks above alpha.10; 1.2.4-rc.1 is excluded.\n'
  '- 1.2.3-alpha.1 - 1.2.3-alpha.9: alpha.10 is above alpha.9 (numeric identifiers compare as numbers), so the answer is alpha.2.\n'
  '- <2.0.0: 2.0.0-alpha is below 2.0.0 but excluded, because no comparator names a prerelease of 2.0.0.\n'
  '- <=1.0 >0.2: means <1.1.0-0 and >=0.3.0; 1.0.0-rc.1 excluded by the prerelease rule.\n'
  '- ^0: >=0.0.0 <1.0.0-0, so 0.3.0 (0.3.0-alpha excluded).\n'
  '- >=2.0.0-beta <3.0.0-beta.2: the second comparator names 3.0.0-beta.2, so 3.0.0-beta.1 is allowed and is the highest.\n'
  '- The four invalid strings (01.2.3, 1.2, 1.2.3-01, 1.2.3-alpha..1) are skipped, never returned and never an error.\n\n'
  'Hidden cases (range -> expected):\n' + '\n'.join('%s -> %s' % (r, a) for r, a in HID) +
  '\nValueError for: "", "^1.2.3 ||", ">=", "1.2.3 -", "~>1.2", "1.x.3", "1.2.3-beta - ", "^1.2.3-01".\n\n'
  'A strong answer parses versions with a strict regex, keeps prerelease identifiers as ints or strings, desugars every shorthand into '
  '>=/</<= comparators with -0 upper bounds, applies the prerelease rule per set, and has tests for each table row in the task.')

task(code='S-0011', domain='software-engineering', kind='starter', level='expert', minutes=240, hours=168,
  title='Resolve version ranges exactly: carets, tildes, hyphens and prereleases',
  summary='Implement max_satisfying(versions, range) for a precisely specified version-range language with SemVer precedence, shorthand ranges and the prerelease rule, then resolve twelve challenge ranges.',
  instructions='''Write resolver.py with max_satisfying(versions, range_text). It returns the highest version string in the list that satisfies the range, or None when none does.

VERSIONS. A valid version is MAJOR.MINOR.PATCH, numbers without leading zeros, with an optional -PRERELEASE (dot-separated identifiers of [0-9A-Za-z-], none empty, numeric identifiers without leading zeros) and an optional +BUILD. Invalid strings in the list are skipped (never returned, never an error).
Precedence is SemVer 2.0.0: compare MAJOR, MINOR, PATCH numerically; a version with a prerelease ranks below the same version without one; prerelease identifiers compare left to right, numeric ones as numbers, alphanumeric ones in ASCII order, numeric below alphanumeric, and a longer list ranks higher when all earlier identifiers are equal. BUILD is ignored. If two strings have equal precedence, return the one that comes first in the list.

RANGES. A range is one or more sets joined by "||" (the version must satisfy at least one set). A set is one or more comparators separated by spaces (all must hold), or a hyphen range "A - B" (spaces around the hyphen are required).
Comparators: >=V, >V, <=V, <V, =V or plain V. V may be partial (1, 1.2) or use x, X or * for the missing parts, and partials mean:
  1.2.x, 1.2, =1.2   -> >=1.2.0 <1.3.0-0
  1.x, 1             -> >=1.0.0 <2.0.0-0
  * (or x)           -> >=0.0.0
  >1.2  -> >=1.3.0      >=1.2 -> >=1.2.0      <1.2 -> <1.2.0-0      <=1.2 -> <1.3.0-0
Tilde: ~1.2.3 -> >=1.2.3 <1.3.0-0; ~1.2 -> >=1.2.0 <1.3.0-0; ~1 -> >=1.0.0 <2.0.0-0; ~1.2.3-beta.2 -> >=1.2.3-beta.2 <1.3.0-0.
Caret (do not change the left-most non-zero part): ^1.2.3 -> >=1.2.3 <2.0.0-0; ^0.2.3 -> >=0.2.3 <0.3.0-0; ^0.0.3 -> >=0.0.3 <0.0.4-0; ^1.2 -> >=1.2.0 <2.0.0-0; ^0.0 -> >=0.0.0 <0.1.0-0; ^0 -> >=0.0.0 <1.0.0-0.
Hyphen: "A - B" -> >=A (missing parts of A are 0) and <=B when B is a full version; when B is partial, <B-bumped-0 (1.2.3 - 2.3 -> >=1.2.3 <2.4.0-0; 1.2.3 - 2 -> >=1.2.3 <3.0.0-0).
X-0 is the lowest possible prerelease of X, so <2.0.0-0 excludes 2.0.0-alpha.

THE PRERELEASE RULE. A version with a prerelease satisfies a set only if it satisfies every comparator of the set AND at least one version written in that set (before any shorthand is expanded) has a prerelease and the same MAJOR.MINOR.PATCH. So >=1.2.3-rc.1 admits 1.2.3-rc.2 but not 1.2.4-rc.1, and <2.0.0 admits no prerelease at all.

A range that does not follow this grammar (empty, an empty set around ||, an operator with no version, a number after a wildcard such as 1.x.3, a malformed hyphen range, an invalid prerelease) raises ValueError.

Then resolve the twelve challenge ranges against the challenge list and write answers.txt: twelve lines, each the returned version string exactly as it appears in the list, or none. Add test_resolver.py (pytest) and README.md.''',
  context='''A package registry resolves dependency ranges every time someone installs a project. If the resolver picks 1.2.9 instead of 1.10.0, or lets a prerelease in, builds break quietly. This task is graded on exact results.

Challenge list (use exactly this, in this order):
''' + ', '.join(VERSIONS) + '''

Challenge ranges (answers.txt, in this order):
''' + '\n'.join('%d. %s' % (i + 1, r) for i, r in enumerate(RANGES)),
  requirements=R('resolver.py defines max_satisfying(versions, range_text) returning the highest satisfying version string from the list, or None',
    'Version parsing follows the task exactly: invalid strings (leading zeros, missing parts, empty or leading-zero numeric prerelease identifiers) are skipped',
    'Precedence follows SemVer 2.0.0, including numeric versus alphanumeric prerelease identifiers and ignoring build metadata; ties go to the first string in the list',
    'Partials, x-ranges, tilde, caret (including the 0.x and 0.0.x cases) and hyphen ranges expand exactly as the table says',
    'The prerelease rule is applied per set, using the versions written in that set',
    'Malformed ranges raise ValueError',
    'answers.txt has exactly twelve lines, one per challenge range in order, and every one is correct',
    'test_resolver.py (pytest) tests every row of the expansion table, the prerelease rule, ties and the errors, and passes; README.md says how to run it'),
  examples='\n'.join('max_satisfying(%r, %r) == %r' % (v, r, e) for (v, r), e in zip(EXAMPLES, EX)),
  constraints='Python 3.10 or later, standard library only (pytest for the tests). Do not use a semver package.',
  deliverable='One zip (or the answer boxes) with resolver.py, test_resolver.py, answers.txt and README.md.', files=['resolver.py', 'test_resolver.py', 'answers.txt', 'README.md'],
  rubric=C(('Every challenge answer is correct', 45), ('Parsing, precedence and range expansion follow the specification exactly', 25), ('Tests cover the table, the prerelease rule and errors', 20), ('README and clear code', 10)),
  reviewer_notes='Answers depend on numeric comparison (1.10.0 above 1.2.9), equal-precedence ties, and the prerelease rule; the hidden solution explains each.',
  solution=SOLUTION, key_values=[a for a in ANS if a not in ('none',)])
