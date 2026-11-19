# S-0025 (replaces S-0017): rank four responses to a prompt full of constraints (global version: the price is $24.50).
import re
from common import task, R, C, expect

PROMPT = '''Write a product description for our online shop. The product: a solar lantern with 3 brightness levels, up to 12 hours of light on the low setting, a full charge in 6 hours of direct sun, a USB port to charge a phone, a 1-year warranty, weight 450 g, price $24.50.
Rules:
1. Exactly 3 bullet points (lines starting with "- "), then one closing sentence of at most 20 words.
2. Mention the price, $24.50, exactly once.
3. Do not use the words "best", "cheap" or "guaranteed" (in any form of capitals).
4. Do not mention other brands or competitors.
5. Use British spelling.
6. Every fact must match the product details above; add no other facts.'''

RESP = {
'A': '''- Three brightness levels, with up to 12 hours of light on the low setting.
- Fully charges in 6 hours of direct sun, and the USB port tops up your phone.
- Weighs 450 g and comes with a 1-year warranty, a favorite for evenings at home.
Bring steady light to your home, your shop and your farm each evening when the sun goes down, for just $24.50.''',
'B': '''- Three brightness levels and up to 12 hours of light on the low setting.
- Charges fully in just 4 hours of sun, with a USB port to charge your phone.
- At 450 g it is easy to carry, and it is guaranteed for a full year.
Light your evenings for $24.50.''',
'C': '''- Three brightness levels, with up to 12 hours of light on the low setting, all for $24.50.
- Fully charges in 6 hours of direct sun, and its USB port can charge your phone.
- Weighs 450 g and comes with a 1-year warranty.
At $24.50, it keeps your home bright long after the sun has set.''',
'D': '''- The best way to light your home: three brightness levels.
- Up to 12 hours of light on the low setting.
- Fully charges in 6 hours of direct sun, with a USB port for your phone.
- Weighs 450 g and comes with a 1-year warranty.
Far from cheap in quality, yet only $24.50 for the colour and comfort of solar light.''',
}
AMERICAN = ['color', 'favorite', 'organize', 'center', 'flavor', 'gray']

def audit(text):
    lines = [l for l in text.split('\n') if l.strip()]
    bullets = [l for l in lines if l.startswith('- ')]
    closing = [l for l in lines if not l.startswith('- ')]
    words = len(closing[-1].split()) if closing else 0
    low = text.lower()
    return dict(bullets=len(bullets), closing_lines=len(closing), closing_words=words, price=text.count('$24.50'),
                forbidden=[w for w in ['best', 'cheap', 'guaranteed'] if re.search(r'\b' + w + r'\b', low)],
                american=[w for w in AMERICAN if re.search(r'\b' + w + r'\b', low)])
A = {k: audit(v) for k, v in RESP.items()}
expect(A['A'] == dict(bullets=3, closing_lines=1, closing_words=21, price=1, forbidden=[], american=['favorite']), 'A ' + repr(A['A']))
expect(A['B'] == dict(bullets=3, closing_lines=1, closing_words=5, price=1, forbidden=['guaranteed'], american=[]), 'B ' + repr(A['B']))
expect(A['C'] == dict(bullets=3, closing_lines=1, closing_words=13, price=2, forbidden=[], american=[]), 'C ' + repr(A['C']))
expect(A['D'] == dict(bullets=4, closing_lines=1, closing_words=16, price=1, forbidden=['best', 'cheap'], american=[]), 'D ' + repr(A['D']))
# facts: only B states a wrong one (4 hours); every response states only facts from the sheet otherwise (checked by hand)
FACT_ERRORS = {'A': 0, 'B': 1, 'C': 0, 'D': 0}
BROKEN = {k: (a['bullets'] != 3) + (a['closing_words'] > 20) + (a['price'] != 1) + len(a['forbidden']) + (1 if a['american'] else 0) for k, a in A.items()}
RANK = sorted(RESP, key=lambda k: (FACT_ERRORS[k], BROKEN[k]))
expect(RANK == ['C', 'A', 'D', 'B'] and BROKEN == {'A': 2, 'B': 1, 'C': 1, 'D': 3}, 'ranking %r %r' % (RANK, BROKEN))
ISSUES = ['A: the closing sentence has 21 words (rule 1: at most 20).', 'A: "favorite" is American spelling (rule 5).',
          'B: "4 hours of sun" is wrong: the lantern charges in 6 hours (rule 6, a factual error).', 'B: "guaranteed" is a banned word (rule 3).',
          'C: the price appears twice, in bullet 1 and in the closing sentence (rule 2).',
          'D: four bullet points (rule 1).', 'D: "best" is a banned word (rule 3).', 'D: "cheap" is a banned word, even in "far from cheap" (rule 3).']

SOLUTION = ('HIDDEN SOLUTION, S-0025 (administrators only)\n\nThe correct ranking: ' + ' > '.join(RANK) +
  '\n(factual errors first, then broken instructions: C 0 and 1, A 0 and 2, D 0 and 3, B 1 and 1)\n\nThe eight planted issues (a strong answer finds all eight; seven is the bar):\n' +
  '\n'.join('- ' + i for i in ISSUES) +
  '\n\nNot issues (listing them is a false claim): "colour" in D is British; "easy to carry" (B) and "long after the sun has set" (C) are not facts that contradict the sheet; '
  'B\'s closing sentence is fine (5 words); "Three brightness levels" written as a word is fine; $24.50 counts as one word.\n\n'
  'Common wrong answers: missing that A\'s closing sentence is 21 words (one over the limit) (people guess instead of counting); missing C\'s second price inside bullet 1; '
  'ranking B above A or D because it has only one broken rule (a factual error comes first); treating "far from cheap" as allowed.\n\n'
  'The rewrite of B must have exactly 3 bullets, a closing sentence of at most 20 words, $24.50 exactly once, none of the banned words, British spelling, '
  'and only the sheet\'s facts with 6 hours of sun.')

task(code='S-0025', domain='generalist-ai-training', kind='starter', level='advanced', minutes=90, hours=168,
  title='Rank four model answers against six strict rules',
  summary='Four product descriptions each break the prompt\'s rules in different, easy-to-miss ways. Find every factual error and broken instruction, rank them by a fixed order of severity, and rewrite the worst one.',
  instructions='''A shop gave an AI assistant the prompt below and got four responses, A to D. Judge them exactly against the prompt.

1. In ranking.md, for each response list every factual error (a fact that does not match the product details) and every broken rule (say which rule), each with a short exact quote. Count words as runs of characters separated by spaces, so "$24.50" is one word. Then give each response's two counts: factual errors and broken rules.
2. Rank the four from best to worst using this order: fewer factual errors first; if equal, fewer broken rules; only if still equal, your judgement of quality (say so). Give the ranking as a line such as "Ranking: B > D > A > C".
3. In rewrite.md, rewrite the worst-ranked response so that it follows every rule.

List only real problems: anything you claim that is not an error counts against you.''',
  context='THE PROMPT\n' + PROMPT + '\n\n' + '\n\n'.join('RESPONSE %s\n%s' % (k, v) for k, v in RESP.items()),
  requirements=R('ranking.md lists, for each response, every factual error and broken rule with a short exact quote and the rule number',
    'At least seven of the problems in the four responses are found, and no more than one non-problem is claimed',
    'The counts per response are right, and the ranking line follows the stated order and is correct',
    'rewrite.md rewrites the worst-ranked response so that it follows all six rules exactly'),
  examples='ranking.md format:\nResponse A\n- Rule 1: "..." (why)\n- Factual: "..." (why)\nCounts: factual 0, broken rules 1\n...\nRanking: B > D > A > C',
  constraints='Markdown. Write it yourself.', deliverable='ranking.md and rewrite.md (in a zip, or typed in the answer boxes).', files=['ranking.md', 'rewrite.md'],
  rubric=C(('Problems found, quoted and assigned to the right rule', 45), ('Correct counts and ranking', 25), ('Few or no false claims', 10), ('The rewrite follows every rule', 20)),
  reviewer_notes='Eight planted problems; the ranking is unique under the stated order. The hidden solution lists both.',
  solution=SOLUTION, key_values=['C > A > D > B', 'C>A>D>B', '21 words', 'favorite', 'four bullet'], replaces='S-0017')
