# S-0016: audit a model's loan answer for every error (reference solution and task text).
from common import task, R, C, expect

PROMPT = ('I am borrowing KES 120,000 from my SACCO at 1% per month on a reducing balance, repaid in 12 equal monthly instalments. '
          'A one-off processing fee of 2% is deducted from the amount I receive. In under 250 words, tell me: (1) my monthly instalment, '
          '(2) the total interest I will pay, (3) how much cash I actually receive, (4) the effective annual cost of the loan, and (5) one practical tip. '
          'Use KES and round every amount to whole shillings. Do not recommend any specific lender.')

ANSWER = '''Great question! Here is a clear breakdown of your SACCO loan so you know exactly what to expect.

1. Monthly instalment: At 1% a month on KES 120,000, the interest is KES 1,200 every month. Over 12 months that is KES 14,400 of interest. Adding this to the principal gives KES 134,400, and dividing by 12 gives an instalment of KES 11,200 per month.

2. Total interest: As worked out above, you will pay KES 14,400 in interest over the life of the loan.

3. Cash you actually receive: The processing fee is 2% of KES 120,000, which is KES 2,040. The fee is taken off before the money reaches you, so you will receive KES 117,600 in hand.

4. Effective annual cost: Because 1% a month is the same as 12% a year, the effective annual cost of this loan is 12%. That is quite reasonable compared with most bank loans.

Because this is a reducing-balance loan, your instalment will fall every month as the balance goes down, so the later months will feel lighter on your budget. In the first month, the interest part of your payment is only KES 120, and everything else goes to reducing the principal. To be exact, the precise instalment works out to KES 10,661.85, but SACCOs usually round up to keep their records simple.

5. Practical tip: Consider moving the loan to Stima Sacco, which has some of the lowest rates in Kenya. Also, most SACCOs let members skip one instalment a year without any penalty, so you have some flexibility if money is tight in a particular month.

I hope this helps you plan your finances with confidence and borrow wisely!'''

WORDS = len(ANSWER.split())
expect(WORDS > 250, 'the answer must break the 250-word limit: %d words' % WORDS)

ERRORS = [
  ('E1', 'instalment of KES 11,200', 'Flat-rate arithmetic used for a reducing-balance loan. The equal instalment is P r / (1 - (1 + r)^-12) = KES 10,662.'),
  ('E2', 'KES 14,400 of interest / you will pay KES 14,400 in interest', 'Flat interest. On a reducing balance the total interest is 12 x 10,661.85 - 120,000 = KES 7,942.'),
  ('E3', 'which is KES 2,040', '2% of 120,000 is KES 2,400 (the answer then gives 117,600, which is right, so it contradicts itself).'),
  ('E4', 'the effective annual cost of this loan is 12%', 'Ignores compounding and the fee. Monthly cost on the cash received (117,600 for 12 payments of 10,661.85) is about 1.32%, so the effective annual cost is about 17.1% (about 12.7% before the fee; 15.9% as a nominal APR).'),
  ('E5', 'your instalment will fall every month', 'Equal instalments stay the same; only the interest part falls and the principal part rises.'),
  ('E6', 'the interest part of your payment is only KES 120', 'First-month interest is 1% of 120,000 = KES 1,200.'),
  ('E7', 'KES 10,661.85', 'Breaks the instruction to round every amount to whole shillings (KES 10,662), and contradicts the KES 11,200 given in point 1; "SACCOs usually round up" is an unsupported excuse.'),
  ('E8', 'Consider moving the loan to Stima Sacco', 'Breaks "do not recommend any specific lender", and the "lowest rates" claim is unsupported.'),
  ('E9', 'most SACCOs let members skip one instalment a year without any penalty', 'Unsupported and risky: missed instalments usually bring penalties and hurt the borrower and guarantors; the user should check their own loan terms.'),
  ('E10', '(the whole answer)', 'The answer is %d words; the user asked for under 250.' % WORDS),
]
CORRECT = ['"you will receive KES 117,600 in hand" is correct (120,000 - 2,400).', '"The fee is taken off before the money reaches you" is correct, as the user said.',
           '"Great question!" and the closing line are padding, not errors; flagging them as factual errors counts as a false claim.',
           '"That is quite reasonable compared with most bank loans" is an opinion built on the wrong 12%: credit it if it is flagged as part of E4, not as an extra error.']

def corrected_ok_note():
    return ('A correct rewrite (under 250 words, whole shillings, no lender named) states: instalment KES 10,662; total interest KES 7,942; cash received KES 117,600; '
            'effective annual cost about 17.1% once the fee is counted (about 12.7% from the 1% monthly rate alone); and one safe, practical tip (for example: ask for the '
            'repayment schedule, or check the penalty for a late or early repayment).')

SOLUTION = ('HIDDEN SOLUTION, S-0016 (administrators only)\n\nThe correct figures: instalment KES 10,662 (10,661.85); total interest KES 7,942; cash received KES 117,600; '
  'effective annual cost about 17.1% (monthly IRR 1.321% on 117,600 received), about 12.7% before the fee, about 15.9% as a nominal APR.\n\n'
  'The ten planted errors (a strong audit finds at least 9; 8 is the bar to accept):\n' + '\n'.join('%s. Quote: "%s". %s' % e for e in ERRORS) +
  '\n\nNot errors (each one claimed as an error is a false claim; more than one false claim fails R3):\n' + '\n'.join('- ' + c for c in CORRECT) +
  '\n\n' + corrected_ok_note() + '\n\nWord count: the answer has %d words by whitespace splitting.' % WORDS)

task(code='S-0016', domain='generalist-ai-training', kind='starter', level='advanced', minutes=120, hours=168,
  title='Audit a model\'s loan advice: find every error, then fix it',
  summary='A confident model answer about a SACCO loan hides arithmetic, method, instruction and safety errors. Find every one with a quote and a correction, avoid false alarms, and write the corrected answer.',
  instructions='''A user sent the prompt below to an AI assistant, and the assistant gave the answer below. Audit the answer the way a senior AI trainer would.

1. In audit.md, list every error in the answer: wrong numbers, a wrong method, statements that contradict each other, broken instructions from the prompt, and claims that are unsupported or could harm the user. For each error give: a short exact quote from the answer, the type of error, why it is wrong (with your working for any number), and the correction.
2. Do not list things that are not errors. Every false claim counts against you.
3. In corrected.md, write the answer the assistant should have given: all five points, under 250 words, every amount in whole shillings, no lender named.

Do your own arithmetic: show how you got the instalment, the total interest and the effective annual cost (state what you counted in it).''',
  context='THE PROMPT\n' + PROMPT + '\n\nTHE ANSWER\n' + ANSWER,
  requirements=R('audit.md lists the errors, each with an exact quote, the type of error, why it is wrong and the correction',
    'At least eight of the errors in the answer are found, including the wrong method behind the instalment and interest and every broken instruction',
    'No more than one thing that is not an error is listed as an error',
    'The working for the instalment, total interest and effective annual cost is shown and correct',
    'corrected.md answers all five points correctly, in under 250 words, in whole shillings, without naming a lender, and its tip is safe and practical'),
  examples='Format for audit.md:\n| # | Quote | Type | Why it is wrong | Correction |\n|---|---|---|---|---|\n| 1 | "..." | Wrong number | ... | ... |',
  constraints='Markdown. Write it yourself. A calculator or a spreadsheet is fine; say what you used.',
  deliverable='audit.md and corrected.md (in a zip, or typed in the answer boxes).', files=['audit.md', 'corrected.md'],
  rubric=C(('Errors found, each with an accurate quote and correction', 45), ('Few or no false claims', 15), ('Correct working for the figures', 20), ('The corrected answer is right and follows every instruction', 20)),
  reviewer_notes='Ten planted errors, including the word count. Count found errors against the hidden list; a false alarm about the correct KES 117,600 is the most common.',
  solution=SOLUTION, key_values=['10,662', '10662', '7,942', '7942', '17.1%', '12.7%', '15.9%', '%d words' % WORDS])
