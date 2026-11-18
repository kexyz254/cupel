# C-0004 (paid calibration): natural sort with Unicode normalisation and exact tie rules (reference solution and task text).
import re, unicodedata
from functools import cmp_to_key
from common import task, R, C, expect

def norm(s):
    return re.sub(r'\s+', ' ', unicodedata.normalize('NFKC', s)).strip()
def chunks(s):
    return [(0, int(m), len(m)) if m.isdigit() and m.isascii() else (1, m.casefold()) for m in re.findall(r'[0-9]+|[^0-9]+', norm(s))]
def cmp_chunk(a, b):
    if a[0] != b[0]: return -1 if a[0] < b[0] else 1         # a number before text
    if a[0] == 0:
        if a[1] != b[1]: return -1 if a[1] < b[1] else 1     # by value
        if a[2] != b[2]: return -1 if a[2] < b[2] else 1     # fewer digits (leading zeros) first
        return 0
    return (a[1] > b[1]) - (a[1] < b[1])                     # casefolded text by code point
def compare(x, y):
    a, b = chunks(x), chunks(y)
    for p, q in zip(a, b):
        c = cmp_chunk(p, q)
        if c: return c
    if len(a) != len(b): return -1 if len(a) < len(b) else 1
    nx, ny = unicodedata.normalize('NFC', x), unicodedata.normalize('NFC', y)
    return (nx > ny) - (nx < ny)                             # equal so far: the NFC original by code point; then input order (stable sort)
def natural_sort(items):
    return sorted(items, key=cmp_to_key(compare))

ITEMS = ['file10.txt', 'file9.txt', 'file09.txt', 'File9.txt', 'file9.TXT', 'file 9.txt', 'file１０.txt', 'file2.txt', 'file2a.txt', 'file2.10.txt',
         'file2.9.txt', 'file', 'file0', 'file00', '10file', 'ﬁle3.txt', 'Ｆile4.txt', 'file\t5.txt', 'éclair', 'eclair', 'Éclair', 'éclair',
         'file  9.txt', 'File 9.txt']
expect(len(set(ITEMS)) == len(ITEMS), 'the challenge strings are all different')
order = natural_sort(ITEMS)
POS = [ITEMS.index(x) + 1 for x in order]   # 1-based input positions
ANS = ','.join(str(p) for p in POS)
# stability: two inputs equal under every rule keep their order
expect(len(set(POS)) == len(ITEMS), 'every item once')
def show(s): return s.encode('unicode_escape').decode('ascii')

SOLUTION_LINES = ['%2d. %s' % (p, show(ITEMS[p - 1])) for p in POS]
SOLUTION = ('HIDDEN SOLUTION, C-0004 (administrators only)\n\nExpected answers.txt (one line):\n' + ANS + '\n\nThe sorted order (input position, then the string with escapes):\n' + '\n'.join(SOLUTION_LINES) +
  '\n\nThe traps: numbers before text (10file first, "file" before "file0"); value then fewer digits (file0 before file00, file9 before file09); '
  'NFKC turns the fullwidth digits into 10, the fi ligature into "fi" and the fullwidth F into F; the tab and the double space collapse to one space; '
  'case-insensitive comparison, with ties broken by the NFC original by code point (File9.txt before file9.TXT before file9.txt); '
  'e + combining acute and the precomposed é are equal even in NFC, so they keep their input order; "eclair" sorts before "éclair" because é (U+00E9) is above e; '
  '"file2.9.txt" before "file2.10.txt" (the second number compares by value).')

task(code='C-0004', domain='software-engineering', kind='practice', level='expert', minutes=150, hours=96,
  title='Natural sort with Unicode: numbers, cases, ligatures and stable ties',
  summary='Implement a natural sort that orders numbers by value, ignores case, normalises Unicode and whitespace, and breaks every tie by a fixed rule; then sort a 24-item challenge list.',
  instructions='''Write natsort.py with natural_sort(items) that returns a new list sorted by these rules, in this order:

1. Normalise each string for comparison: Unicode NFKC, then every run of whitespace becomes one space, then strip both ends.
2. Split the normalised string into chunks: maximal runs of the ASCII digits 0 to 9, and maximal runs of everything else.
3. Compare two strings chunk by chunk from the left:
   - two digit chunks: by their integer value; if equal, the chunk with fewer digits comes first (so 9 before 09, 0 before 00);
   - two text chunks: by str.casefold(), then by code point;
   - a digit chunk comes before a text chunk;
   - if every chunk is equal and one string has fewer chunks, it comes first.
4. If two strings are still equal, order them by the NFC form of the ORIGINAL string, by code point.
5. If they are still equal, keep their input order.

Then sort the challenge list (in the context, given with Python escapes so every character is visible) and write answers.txt: ONE line with the 1-based input positions of the items in sorted order, comma-separated, no spaces. Add test_natsort.py (pytest), one test per rule, and README.md.''',
  context='A document system lists file names for millions of users in many languages. A sort that puts file10 before file9, or splits "File" and "file" far apart, or orders differently on another machine, generates support tickets.\n\nChallenge list (position: string, Python escapes):\n' +
    '\n'.join('%d: %s' % (i + 1, show(s)) for i, s in enumerate(ITEMS)),
  requirements=R('natsort.py defines natural_sort(items) that returns a new sorted list and leaves the input unchanged',
    'Strings are normalised with NFKC and whitespace is collapsed and stripped before comparing',
    'Digit chunks compare by value and then by fewer digits; text chunks by casefold then code point; a digit chunk before a text chunk; fewer chunks first',
    'Ties are broken by the NFC original by code point, then by input order (a stable sort)',
    'answers.txt is one line of 24 positions in the given format, and it is correct',
    'test_natsort.py has a test per rule and passes; README.md says how to run it'),
  examples="natural_sort(['a10', 'a9', 'A9', 'a09', 'a']) == ['a', 'A9', 'a9', 'a09', 'a10']",
  constraints='Python 3.10 or later, standard library only (pytest for the tests). Do not use a natural-sort package.',
  deliverable='One zip with natsort.py, test_natsort.py, answers.txt and README.md.', files=['natsort.py', 'test_natsort.py', 'answers.txt', 'README.md'],
  rubric=C(('answers.txt is correct', 45), ('Every rule is implemented exactly', 30), ('Tests per rule', 15), ('README and clear code', 10)),
  reviewer_notes='Unicode traps (fullwidth digits, the fi ligature, combining accents) and tie rules decide the answer; the hidden solution lists the full order.',
  solution=SOLUTION, key_values=[ANS])

expect(natural_sort(['a10', 'a9', 'A9', 'a09', 'a']) == ['a', 'A9', 'a9', 'a09', 'a10'], 'example')
