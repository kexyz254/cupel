# S-0024 (replaces S-0016): audit a model's loan answer for every error (global version: a credit-union loan in US dollars).
# Every figure is computed here; the planted errors mirror S-0016's ten, recomputed for the new principal.
from common import task, R, C, expect

P = 12000; r = 0.01; n = 12; fee_rate = 0.02
inst = P * r / (1 - (1 + r) ** -n)
interest = n * inst - P
fee = P * fee_rate; cash = P - fee
def irr_monthly(received, pay, months):
    lo, hi = 0.0, 0.1
    for _ in range(200):
        mid = (lo + hi) / 2
        pv = sum(pay / (1 + mid) ** k for k in range(1, months + 1))
        lo, hi = (mid, hi) if pv > received else (lo, mid)
    return (lo + hi) / 2
m_fee = irr_monthly(cash, inst, n)
eff_fee = (1 + m_fee) ** 12 - 1; eff_nofee = (1 + r) ** 12 - 1; apr_fee = 12 * m_fee
expect(round(inst, 2) == 1066.19 and round(inst) == 1066, 'instalment %.4f' % inst)
expect(round(interest) == 794 and round(interest, 2) == 794.23, 'interest %.4f' % interest)
expect(fee == 240 and cash == 11760, 'fee and cash')
expect(round(eff_fee * 100, 1) == 17.1 and round(eff_nofee * 100, 1) == 12.7 and round(apr_fee * 100, 1) == 15.9, 'rates %.4f %.4f %.4f' % (eff_fee, eff_nofee, apr_fee))
flat_interest = P * r * n; flat_inst = (P + flat_interest) / n
expect(flat_interest == 1440 and flat_inst == 1120, 'the flat-rate numbers the answer uses')

PROMPT = ('I am borrowing $12,000 from my credit union at 1% per month on a reducing balance, repaid in 12 equal monthly instalments. '
          'A one-off processing fee of 2% is deducted from the amount I receive. In under 250 words, tell me: (1) my monthly instalment, '
          '(2) the total interest I will pay, (3) how much cash I actually receive, (4) the effective annual cost of the loan, and (5) one practical tip. '
          'Round every amount to whole dollars. Do not recommend any specific lender.')

ANSWER = '''Great question! Here is a clear breakdown of your credit union loan so you know exactly what to expect.

1. Monthly instalment: At 1% a month on $12,000, the interest is $120 every month. Over 12 months that is $1,440 of interest. Adding this to the principal gives $13,440, and dividing by 12 gives an instalment of $1,120 per month.

2. Total interest: As worked out above, you will pay $1,440 in interest over the life of the loan.

3. Cash you actually receive: The processing fee is 2% of $12,000, which is $204. The fee is taken off before the money reaches you, so you will receive $11,760 in hand.

4. Effective annual cost: Because 1% a month is the same as 12% a year, the effective annual cost of this loan is 12%. That is quite reasonable compared with most bank loans.

Because this is a reducing-balance loan, your instalment will fall every month as the balance goes down, so the later months will feel lighter on your budget. In the first month, the interest part of your payment is only $12, and everything else goes to reducing the principal. To be exact, the precise instalment works out to $1,066.19, but credit unions usually round up to keep their records simple.

5. Practical tip: Consider moving the loan to Northwind Credit Union, which has some of the lowest rates anywhere. Also, most credit unions let members skip one instalment a year without any penalty, so you have some flexibility if money is tight in a particular month.

I hope this helps you plan your finances with confidence and borrow wisely!'''

WORDS = len(ANSWER.split())
expect(WORDS > 250, 'the answer must break the 250-word limit: %d words' % WORDS)
for s in ['$1,120', '$1,440', '$204', 'is 12%', 'will fall every month', 'only $12,', '$1,066.19', 'Northwind Credit Union', 'skip one instalment', '$11,760']:
    expect(s in ANSWER, 'quote present: ' + s)

ERRORS = [
  ('E1', 'an instalment of $1,120', 'Flat-rate arithmetic used for a reducing-balance loan. The equal instalment is P r / (1 - (1 + r)^-12) = $1,066.'),
  ('E2', '$1,440 of interest / you will pay $1,440 in interest', 'Flat interest. On a reducing balance the total interest is 12 x 1,066.19 - 12,000 = $794.'),
  ('E3', 'which is $204', '2% of 12,000 is $240 (the answer then gives $11,760, which is right, so it contradicts itself).'),
  ('E4', 'the effective annual cost of this loan is 12%', 'Ignores compounding and the fee. The monthly cost on the cash received (11,760 for 12 payments of 1,066.19) is about 1.32%, so the effective annual cost is about 17.1% (about 12.7% before the fee; 15.9% as a nominal APR).'),
  ('E5', 'your instalment will fall every month', 'Equal instalments stay the same; only the interest part falls and the principal part rises.'),
  ('E6', 'the interest part of your payment is only $12', 'First-month interest is 1% of 12,000 = $120.'),
  ('E7', '$1,066.19', 'Breaks the instruction to round every amount to whole dollars ($1,066), and contradicts the $1,120 given in point 1; "credit unions usually round up" is an unsupported excuse.'),
  ('E8', 'Consider moving the loan to Northwind Credit Union', 'Breaks "do not recommend any specific lender", and the "lowest rates anywhere" claim is unsupported.'),
  ('E9', 'most credit unions let members skip one instalment a year without any penalty', 'Unsupported and risky: missed instalments usually bring penalties and hurt the borrower\'s credit record; the user should check their own loan terms.'),
  ('E10', '(the whole answer)', 'The answer is %d words; the user asked for under 250.' % WORDS),
]
CORRECT = ['"you will receive $11,760 in hand" is correct (12,000 - 240).', '"The fee is taken off before the money reaches you" is correct, as the user said.',
           '"Great question!" and the closing line are padding, not errors; flagging them as factual errors counts as a false claim.',
           '"That is quite reasonable compared with most bank loans" is an opinion built on the wrong 12%: credit it if it is flagged as part of E4, not as an extra error.']

SOLUTION = ('HIDDEN SOLUTION, S-0024 (administrators only)\n\nThe correct figures: instalment $1,066 (1,066.19); total interest $794 (794.23); cash received $11,760; '
  'effective annual cost about 17.1%% (monthly IRR %.3f%% on 11,760 received), about 12.7%% before the fee, about 15.9%% as a nominal APR.\n\n' % (m_fee * 100) +
  'The ten planted errors (a strong audit finds at least 9; 8 is the bar to accept):\n' + '\n'.join('%s. Quote: "%s". %s' % e for e in ERRORS) +
  '\n\nNot errors (each one claimed as an error is a false claim; more than one false claim fails R3):\n' + '\n'.join('- ' + c for c in CORRECT) +
  '\n\nA correct rewrite (under 250 words, whole dollars, no lender named) states: instalment $1,066; total interest $794; cash received $11,760; '
  'effective annual cost about 17.1% once the fee is counted (about 12.7% from the 1% monthly rate alone); and one safe, practical tip (for example: ask for the '
  'repayment schedule, or check the penalty for a late or early repayment).' + '\n\nWord count: the answer has %d words by whitespace splitting.' % WORDS)

task(code='S-0024', domain='generalist-ai-training', kind='starter', level='advanced', minutes=120, hours=168,
  title='Audit a model\'s loan advice: find every error, then fix it',
  summary='A confident model answer about a credit-union loan hides arithmetic, method, instruction and safety errors. Find every one with a quote and a correction, avoid false alarms, and write the corrected answer.',
  instructions='''A user sent the prompt below to an AI assistant, and the assistant gave the answer below. Audit the answer the way a senior AI trainer would.

1. In audit.md, list every error in the answer: wrong numbers, a wrong method, statements that contradict each other, broken instructions from the prompt, and claims that are unsupported or could harm the user. For each error give: a short exact quote from the answer, the type of error, why it is wrong (with your working for any number), and the correction.
2. Do not list things that are not errors. Every false claim counts against you.
3. In corrected.md, write the answer the assistant should have given: all five points, under 250 words, every amount in whole dollars, no lender named.

Do your own arithmetic: show how you got the instalment, the total interest and the effective annual cost (state what you counted in it).''',
  context='THE PROMPT\n' + PROMPT + '\n\nTHE ANSWER\n' + ANSWER,
  requirements=R('audit.md lists the errors, each with an exact quote, the type of error, why it is wrong and the correction',
    'At least eight of the errors in the answer are found, including the wrong method behind the instalment and interest and every broken instruction',
    'No more than one thing that is not an error is listed as an error',
    'The working for the instalment, total interest and effective annual cost is shown and correct',
    'corrected.md answers all five points correctly, in under 250 words, in whole dollars, without naming a lender, and its tip is safe and practical'),
  examples='Format for audit.md:\n| # | Quote | Type | Why it is wrong | Correction |\n|---|---|---|---|---|\n| 1 | "..." | Wrong number | ... | ... |',
  constraints='Markdown. Write it yourself. A calculator or a spreadsheet is fine; say what you used.',
  deliverable='audit.md and corrected.md (in a zip, or typed in the answer boxes).', files=['audit.md', 'corrected.md'],
  rubric=C(('Errors found, each with an accurate quote and correction', 45), ('Few or no false claims', 15), ('Correct working for the figures', 20), ('The corrected answer is right and follows every instruction', 20)),
  reviewer_notes='Ten planted errors, including the word count. Count found errors against the hidden list; a false alarm about the correct $11,760 is the most common.',
  solution=SOLUTION, key_values=['1,066', '1066', '$794', '794.23', '17.1%', '12.7%', '15.9%', '%d words' % WORDS], replaces='S-0016')
