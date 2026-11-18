# S-0012: a small spreadsheet evaluator (reference solution and task text).
import re
from fractions import Fraction
from common import task, R, C, expect

class Err(Exception):
    def __init__(self, code): self.code = code

NUMBER = re.compile(r'^-?\d+(\.\d+)?$')
REF = re.compile(r'([A-Za-z]+)(\d+)')
FUNCS = {'SUM', 'MIN', 'MAX', 'AVERAGE', 'IF'}

def tokenize(s):
    toks = []; i = 0
    while i < len(s):
        ch = s[i]
        if ch.isspace(): i += 1; continue
        m = re.match(r'\d+(\.\d+)?', s[i:])
        if m: toks.append(('num', Fraction(m.group(0)))); i += len(m.group(0)); continue
        m = re.match(r'[A-Za-z]+\d*', s[i:])
        if m: toks.append(('name', m.group(0).upper())); i += len(m.group(0)); continue
        if ch in '+-*/^(),:': toks.append((ch, ch)); i += 1; continue
        raise Err('#ERROR!')
    return toks

# AST nodes: ('num', F) ('ref', name) ('range', a, b) ('neg', x) ('bin', op, a, b) ('call', NAME, args)
class Parser:
    def __init__(self, toks): self.t = toks; self.i = 0
    def peek(self): return self.t[self.i][0] if self.i < len(self.t) else None
    def take(self, k=None):
        if self.i >= len(self.t) or (k and self.t[self.i][0] != k): raise Err('#ERROR!')
        self.i += 1; return self.t[self.i - 1]
    def parse(self):
        e = self.add()
        if self.i != len(self.t): raise Err('#ERROR!')
        return e
    def add(self):
        e = self.mul()
        while self.peek() in ('+', '-'):
            op = self.take()[0]; e = ('bin', op, e, self.mul())
        return e
    def mul(self):
        e = self.pow()
        while self.peek() in ('*', '/'):
            op = self.take()[0]; e = ('bin', op, e, self.pow())
        return e
    def pow(self):   # left-associative, below unary minus: -2^2 = 4, 2^3^2 = 64
        e = self.unary()
        while self.peek() == '^':
            self.take(); e = ('bin', '^', e, self.unary())
        return e
    def unary(self):
        if self.peek() == '-': self.take(); return ('neg', self.unary())
        if self.peek() == '+': self.take(); return self.unary()
        return self.atom()
    def atom(self):
        k = self.peek()
        if k == 'num': return ('num', self.take()[1])
        if k == '(':
            self.take(); e = self.add(); self.take(')'); return e
        if k == 'name':
            name = self.take()[1]
            if self.peek() == '(':
                self.take(); args = []
                if self.peek() != ')':
                    args.append(self.arg())
                    while self.peek() == ',': self.take(); args.append(self.arg())
                self.take(')')
                return ('call', name, args)
            if not REF.fullmatch(name): raise Err('#ERROR!')
            return ('ref', name)
        raise Err('#ERROR!')
    def arg(self):
        if self.peek() == 'name' and self.i + 1 < len(self.t) and self.t[self.i + 1][0] == ':':
            a = self.take()[1]; self.take(':'); b = self.take('name')[1]
            if not REF.fullmatch(a) or not REF.fullmatch(b): raise Err('#ERROR!')
            return ('range', a, b)
        return self.add()

def split_ref(name):
    m = REF.fullmatch(name); return m.group(1), int(m.group(2))

def in_grid(name):
    col, row = split_ref(name)
    return len(col) == 1 and 1 <= row <= 99

class Sheet:
    def __init__(self, cells):
        self.raw = {k.upper(): v for k, v in cells.items()}; self.val = {}; self.busy = set()
    def cell(self, name):
        if not in_grid(name): raise Err('#REF!')
        if name in self.val:
            v = self.val[name]
            if isinstance(v, Err): raise v
            return v
        if name in self.busy: raise Err('#CYCLE!')
        self.busy.add(name)
        try:
            v = self.content(self.raw.get(name, ''))
        except Err as e:
            v = e
        self.busy.discard(name)
        self.val[name] = v
        if isinstance(v, Err): raise v
        return v
    def content(self, s):
        if s == '': return None
        if s.startswith('='):
            try:
                ast = Parser(tokenize(s[1:])).parse()
            except Err as e:
                raise e
            return self.ev(ast)
        if NUMBER.match(s): return Fraction(s)
        return s
    def number(self, ast):
        v = self.ev(ast)
        if v is None: return Fraction(0)
        if isinstance(v, str): raise Err('#VALUE!')
        return v
    def ev(self, a):
        k = a[0]
        if k == 'num': return a[1]
        if k == 'ref': return self.cell(a[1])
        if k == 'range': raise Err('#ERROR!')   # a range outside a function
        if k == 'neg': return -self.number(a[1])
        if k == 'bin':
            x = self.number(a[2]); y = self.number(a[3]); op = a[1]
            if op == '+': return x + y
            if op == '-': return x - y
            if op == '*': return x * y
            if op == '/':
                if y == 0: raise Err('#DIV/0!')
                return x / y
            if y.denominator != 1 or abs(y) > 1000: raise Err('#NUM!')
            if x == 0 and y < 0: raise Err('#DIV/0!')
            return x ** int(y)
        if k == 'call':
            name, args = a[1], a[2]
            if name not in FUNCS: raise Err('#NAME?')
            if name == 'IF':
                if len(args) != 3 or any(x[0] == 'range' for x in args): raise Err('#ERROR!')
                c = self.number(args[0])
                return self.ev(args[1] if c != 0 else args[2])
            nums = []
            for x in args:
                if x[0] == 'range':
                    (c1, r1), (c2, r2) = split_ref(x[1]), split_ref(x[2])
                    if len(c1) != 1 or len(c2) != 1 or not (1 <= r1 <= 99 and 1 <= r2 <= 99): raise Err('#REF!')
                    for r in range(min(r1, r2), max(r1, r2) + 1):
                        for c in range(min(ord(c1), ord(c2)), max(ord(c1), ord(c2)) + 1):
                            v = self.cell(chr(c) + str(r))
                            if isinstance(v, Fraction): nums.append(v)
                else:
                    nums.append(self.number(x))
            if name == 'SUM': return sum(nums, Fraction(0))
            if name == 'MIN': return min(nums) if nums else Fraction(0)
            if name == 'MAX': return max(nums) if nums else Fraction(0)
            if not nums: raise Err('#DIV/0!')
            return sum(nums, Fraction(0)) / len(nums)
        raise Err('#ERROR!')

def show(v):
    if isinstance(v, Err): return v.code
    if v is None: return ''
    if isinstance(v, str): return v
    q = v * 10 ** 10
    n = (abs(q.numerator) * 2 + q.denominator) // (2 * q.denominator)   # half away from zero
    sign = '-' if v < 0 and n != 0 else ''
    s = str(n).rjust(11, '0'); ip, fp = s[:-10], s[-10:].rstrip('0')
    return sign + ip + ('.' + fp if fp else '')

def evaluate(cells):
    sh = Sheet(cells); out = {}
    for name in cells:
        try:
            out[name] = show(sh.cell(name.upper()))
        except Err as e:
            out[name] = e.code
    return out

SHEET = [('A1', '10'), ('A2', '3'), ('A3', '=A1/A2'), ('A4', '=-2^2'), ('A5', '=2^3^2'), ('A6', '=A1-A2-A3'),
         ('B1', 'hello'), ('B2', '=B1+1'), ('B3', '=SUM(A1:B2)'), ('B4', '=SUM(A1:A3, 0.5)'), ('B5', '=IF(0, 1/0, MAX(A1:A6))'), ('B6', '=IF(A2-3, 1, 1/0)'),
         ('C1', '=C2+1'), ('C2', '=C1*2'), ('C3', '=IF(1, 7, C1)'), ('C4', '=C3+C1'), ('C5', '=C4+1/0'), ('C6', '=1/0+C4'),
         ('D1', '=AVERAGE(D2:D4)'), ('D2', 'n/a'), ('D4', '-0.5'), ('D5', '=MIN(D2:D3)'), ('D6', '=A100+1'),
         ('E1', '=(1+2)*3-4/8'), ('E2', '=10^15+0.3-10^15'), ('E3', '=2^-2'), ('E4', '=2^0.5'), ('E5', '=0^-1'), ('E6', '=sum(a1, 5)'),
         ('F1', '=FOO(1)'), ('F2', '=1+'), ('F3', '=F2'), ('F4', '=(1+2'), ('F5', '=-A3+A6'), ('F6', '=IF(F1, 1, 2)'),
         ('G1', '=G2'), ('G2', '=IF(0, G1, 5)'), ('G3', '=IF(1, G3, 0)'), ('G4', '=-(-(-3))'), ('G5', '=1-2-3'), ('G6', '=5-8/2^2*3')]
RES = evaluate(dict(SHEET))
WANT = {'A1': '10', 'A2': '3', 'A3': '3.3333333333', 'A4': '4', 'A5': '64', 'A6': '3.6666666667', 'B1': 'hello', 'B2': '#VALUE!', 'B3': '#VALUE!',
        'B4': '16.8333333333', 'B5': '64', 'B6': '#DIV/0!', 'C1': '#CYCLE!', 'C2': '#CYCLE!', 'C3': '7', 'C4': '#CYCLE!', 'C5': '#CYCLE!', 'C6': '#DIV/0!',
        'D1': '-0.5', 'D2': 'n/a', 'D4': '-0.5', 'D5': '0', 'D6': '#REF!', 'E1': '8.5', 'E2': '0.3', 'E3': '0.25', 'E4': '#NUM!', 'E5': '#DIV/0!', 'E6': '15',
        'F1': '#NAME?', 'F2': '#ERROR!', 'F3': '#ERROR!', 'F4': '#ERROR!', 'F5': '0.3333333333', 'F6': '#NAME?',
        'G1': '5', 'G2': '5', 'G3': '#CYCLE!', 'G4': '-3', 'G5': '-4', 'G6': '-1'}
expect(RES == WANT, 'hand-checked sheet: ' + repr({k: (RES[k], WANT.get(k)) for k in RES if RES[k] != WANT.get(k)}))
# the answer does not depend on the order the cells are evaluated in
expect(evaluate(dict(reversed(SHEET))) == RES, 'order independence')
ANS = ['%s=%s' % (k, RES[k]) for k, _ in SHEET]
EXAMPLES = {'A1': '4', 'A2': '=A1*2+1', 'A3': '=SUM(A1:A2)/4', 'A4': '=1/3', 'A5': '=A5+1', 'A6': '=B9'}
EX = evaluate(EXAMPLES)
expect(EX == {'A1': '4', 'A2': '9', 'A3': '3.25', 'A4': '0.3333333333', 'A5': '#CYCLE!', 'A6': ''}, 'examples ' + repr(EX))
HIDDEN = {'A1': '=2*-3', 'A2': '=-3^2-1', 'A3': '=MAX(A1, -10)', 'A4': '=SUM(Z99:Y98)', 'A5': '=AVERAGE(A1:A2, 4)', 'A6': '=2/3', 'A7': '=-2/3', 'A8': '=IF(1,2)', 'A9': '=A1:A2',
          'B1': '=0.00000000005', 'B2': '=-0.00000000004', 'B3': '=12.50', 'B4': '007', 'B5': '=B4+1', 'B6': '1e3', 'B7': '=B6*2'}
HID = evaluate(HIDDEN)
expect(HID['B1'] == '0.0000000001' and HID['B2'] == '0' and HID['A2'] == '8' and HID['A4'] == '0' and HID['B7'] == '#VALUE!', 'hidden ' + repr(HID))

SOLUTION = ('HIDDEN SOLUTION, S-0012 (administrators only)\n\nExpected answers.txt (41 lines, in this order):\n' + '\n'.join(ANS) +
  '\n\nThe traps, and the cells that catch them:\n'
  '- Unary minus binds tighter than ^ and ^ is left-associative: A4 = 4, A5 = 64, E3 = 0.25, G6 = -1. Python-style precedence gives -4, 512.\n'
  '- Exact arithmetic: E2 = 0.3 (floats give 0.25); A3, A6, F5 show 10-place half-up rounding.\n'
  '- Text: B2 is #VALUE! (direct use in arithmetic) but text inside a SUM range is ignored, so B3 fails only because B2 is an error.\n'
  '- IF evaluates only the branch it needs: B5 = 64 despite 1/0, C3 = 7 despite C1 being on a cycle, G1 = G2 = 5 (no cycle), but G3 is a cycle.\n'
  '- Errors: the left operand\'s error wins, so C5 = #CYCLE! and C6 = #DIV/0!. F6 takes #NAME? from its condition. F3 = #ERROR! from F2.\n'
  '- AVERAGE over a range with only text and empty cells besides -0.5 is -0.5; MIN of no numbers is 0; D6 references a row outside the grid: #REF!.\n'
  '- Case-insensitive names: E6 = 15.\n\nHidden cases (cell: formula -> expected):\n' +
  '\n'.join('%s: %s -> %s' % (k, HIDDEN[k], HID[k]) for k in HIDDEN) +
  '\n\nA strong answer: a real tokenizer and a recursive-descent parser with one function per precedence level, Fraction or Decimal arithmetic, '
  'memoised evaluation with an in-progress set for cycles, lazy IF, and tests per rule.')

RULES = '''Write sheet.py with evaluate(cells), where cells is a dict such as {"A1": "10", "A2": "=A1*2"}, and which returns a dict with the displayed value of every cell given, as text.

CELLS. Names are one column letter A to Z and a row 1 to 99 (the grid is A1:Z99). A cell that is not in the dict is empty. A cell's content is:
- a formula if it starts with "=";
- a number if it matches -?digits(.digits)? exactly (so "007" is the number 7, while "1e3" and " 5" are text);
- empty if it is "";
- text otherwise.

FORMULAS. Numbers (digits with an optional decimal part), cell references, parentheses, the operators + - * / ^, unary minus and unary plus, and the functions SUM, MIN, MAX, AVERAGE and IF. Function names and cell references are not case-sensitive. Ranges such as A1:B3 (any two corners) are allowed only as arguments of SUM, MIN, MAX and AVERAGE.
Precedence, highest first: unary minus and plus; then ^, which is LEFT-associative; then * and /, left-associative; then + and -, left-associative. So -2^2 = 4, 2^3^2 = 64 and 2^-2 = 0.25.

VALUES. Arithmetic is exact (no floating point). An empty cell counts as 0. Text used in arithmetic gives #VALUE!. Division by zero gives #DIV/0!. In a^b, b must be a whole number with |b| <= 1000, otherwise #NUM!; 0 to a negative power is #DIV/0!.
SUM, MIN and MAX of no numbers are 0; AVERAGE of no numbers is #DIV/0!. Inside a range, text and empty cells are skipped; outside ranges each argument is a value like any other (text gives #VALUE!).
IF(c, a, b) takes exactly three arguments; it returns a when c is not 0 and b when c is 0, and it evaluates ONLY that branch.

ERRORS. A reference outside the grid (a column of two letters, row 0 or row 100 and above) is #REF!. An unknown function is #NAME?. A formula that does not parse is #ERROR!. A cell whose value depends on itself through the branches actually evaluated is #CYCLE!.
Errors spread: a cell that needs an error value gets that error. When an operation or function meets more than one error, the one met first wins, reading arguments and operands left to right and ranges row by row, left to right within a row.

DISPLAY. A number is rounded half away from zero to at most 10 decimal places and written without trailing zeros or a trailing point ("-0" is shown as "0"); text is shown as it is; an empty cell as ""; an error as its code.

Then evaluate the challenge sheet below and write answers.txt with one line per cell, in the order listed, as NAME=VALUE (for example A1=10). Add test_sheet.py (pytest) and README.md.'''

task(code='S-0012', domain='software-engineering', kind='starter', level='expert', minutes=240, hours=168,
  title='Evaluate a spreadsheet: precedence, exact arithmetic, lazy IF, cycles and errors',
  summary='Build a small spreadsheet engine with a real parser, exact arithmetic, spreadsheet operator precedence, lazy IF, cycle detection and error propagation, then evaluate a 41-cell challenge sheet.',
  instructions=RULES,
  context='Spreadsheets run budgets and payroll. An engine that follows programming-language precedence, uses floating point, or evaluates both branches of IF gives wrong numbers that look right. The challenge sheet is built to expose each of those mistakes.\n\nChallenge sheet (answers.txt in this order):\n' +
    '\n'.join('%s: %s' % (k, v) for k, v in SHEET),
  requirements=R('sheet.py defines evaluate(cells) that returns the displayed value of every given cell as text',
    'Cell contents are classified exactly as the task says (formula, number, empty, text)',
    'The parser follows the precedence rules: unary minus above ^, ^ left-associative, then * and /, then + and -; ranges only inside SUM, MIN, MAX and AVERAGE',
    'Arithmetic is exact and numbers are displayed rounded half away from zero to at most 10 places with no trailing zeros',
    'IF evaluates only the branch it returns; functions treat text and empty cells in ranges as the task says',
    'Errors (#REF!, #NAME?, #ERROR!, #VALUE!, #DIV/0!, #NUM!, #CYCLE!) arise and spread exactly as the task says, with the first error met winning',
    'answers.txt has one line per challenge cell, in order, as NAME=VALUE, and every line is correct',
    'test_sheet.py (pytest) tests each rule, passes, and README.md says how to run it'),
  examples='Input: ' + repr(EXAMPLES) + '\nOutput: ' + repr(EX),
  constraints='Python 3.10 or later, standard library only (pytest for the tests). Do not call eval() or exec() on formulas.',
  deliverable='One zip (or the answer boxes) with sheet.py, test_sheet.py, answers.txt and README.md.', files=['sheet.py', 'test_sheet.py', 'answers.txt', 'README.md'],
  rubric=C(('Every challenge cell is correct', 45), ('Parser, arithmetic and evaluation follow the rules exactly', 25), ('Tests cover each rule', 20), ('README and clear code', 10)),
  reviewer_notes='41 cells, each built around one rule. The hidden solution lists every value and the rule each cell tests.',
  solution=SOLUTION, key_values=[a for a in ANS if len(a.split('=', 1)[1]) >= 3])
