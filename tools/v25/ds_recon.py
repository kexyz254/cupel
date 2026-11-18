# S-0013: reconcile an M-PESA statement with an order ledger (reference solution and task text).
import csv, io, re
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from common import task, R, C, expect

NBO = timezone(timedelta(hours=3))
ORDERS = '''order_id,account_ref,amount_kes,created_at,phone
O-01,INV-1001,1500,2026-11-02T09:00:00+03:00,0712345001
O-02,INV-1002,2400,2026-11-02T09:30:00+03:00,0712345002
O-03,INV-1003,800,2026-11-02T10:00:00+03:00,0712345003
O-04,INV-1004,5000,2026-11-02T10:15:00+03:00,0712345004
O-05,INV-1005,1200,2026-11-02T11:00:00+03:00,0712345005
O-06,INV-1006,3000,2026-11-02T11:20:00+03:00,0712345006
O-07,INV-1007,650,2026-11-02T12:00:00+03:00,0712345007
O-08,INV-1008,9999,2026-11-02T12:30:00+03:00,0712345008
O-09,INV-1009,450,2026-11-02T13:00:00+03:00,0712345009
O-10,INV-1010,2000,2026-11-02T13:45:00+03:00,0712345010
O-11,INV-1011,700,2026-11-02T14:00:00+03:00,0712345011
O-12,INV-1012,700,2026-11-02T14:05:00+03:00,0712345011
O-13,INV-1013,1800,2026-11-02T15:00:00+03:00,0712345013
O-14,INV-1014,250,2026-11-02T15:30:00+03:00,0712345014
O-15,INV-1015,4100,2026-11-02T16:00:00+03:00,0712345015
O-16,INV-1016,1000,2026-11-02T16:10:00+03:00,0712345016
O-17,INV-1017,1000,2026-11-03T08:00:00+03:00,0712345017
O-18,INV-1018,3500,2026-11-03T08:30:00+03:00,0712345018'''

STATEMENT = '''receipt,completed_at,amount,phone,account_ref,type,reversed_receipt
TKB1A00001,2026-11-02 09:05:10,"1,500.00",254712345001,INV-1001,Payment,
TKB1A00002,02/11/2026 9:41 AM,"1,000.00",0712345002,inv-1002,Payment,
TKB1A00003,2026-11-02T07:10:00Z,"1,400.00",+254712345002,INV 1002,Payment,
TKB1A00004,2026-11-02 10:02:00,800,0712345003, Inv1003 ,Payment,
TKB1A00004,02/11/2026 10:02 AM,800.00,254712345003,INV-1003,Payment,
TKB1A00005,2026-11-02 10:20:00,"5,000.00",0712345004,1004,Payment,
TKB1A00006,2026-11-02 10:21:30,"5,000.00",0712345004,INV-1004,Payment,
TKB1A00007,2026-11-02 11:30:00,"1,200.00",0712345099,INV-1005,Payment,
TKB1A00008,2026-11-02 11:25:00,"3,000.00",0712345006,REF-77,Payment,
TKB1A00009,2026-11-02 12:01:00,650.00,0712345007,INV-1007,Payment,
TKB1A00010,2026-11-02 12:40:00,650.00,0712345007,INV-1007,Reversal,TKB1A00009
TKB1A00011,2026-11-02 12:45:00,650.00,0712345007,INV-1007,Payment,
TKB1A00012,2026-11-02 12:35:00,"9,999.00",254712345008,INV-1080,Payment,
TKB1A00013,02/11/2026 1:10 PM,500.00,0712345009,INV-1009,Payment,
TKB1A00014,2026-11-02 14:10:00,"2,000.00",0712345010,INV-1010,Payment,
TKB1A00015,2026-11-02 14:15:00,700.00,0712345011,,Payment,
TKB1A00016,2026-11-02 15:05:00,900.00,0712345013,INV-1013,Payment,
TKB1A00017,2026-11-02T12:20:00Z,800.00,0712345013,INV-1013,Payment,
TKB1A00018,2026-11-02 15:31:00,250.00,0712345014,INV-1014,Payment,
TKB1A00019,2026-11-02 15:40:00,250.00,0712345014,INV-1014,Reversal,TKB1A00018
TKB1A00020,2026-11-02 16:05:00,"4,000.00",0712345015,INV-1015,Payment,
TKB1A00021,2026-11-02 16:06:00,100.00,0712345015,inv1015,Payment,
TKB1A00022,2026-11-02 15:00:00,"1,000.00",0712345016,,Payment,
TKB1A00023,03/11/2026 8:05 AM,"1,000.00",0712345017,INV-1017,Payment,
TKB1A00024,2026-11-03 08:40:00,"1,750.00",0712345018,INV-1018,Payment,
TKB1A00025,2026-11-03 08:50:00,"1,750.00",0712345018,INV-1018,Reversal,TKB1A00099
TKB1A00026,2026-11-03 09:00:00,"2,000.00",0712345077,,Payment,
TKB1A00027,2026-11-02 14:02:00,700.00,0712345011,INV-1011,Payment,
TKB1A00028,2026-11-02T13:15:00Z,"1,000.00",0712345016,,Payment,
TKB1A00029,03/11/2026 9:30 AM,"1,750.00",+254 712 345 018,,Payment,'''

def norm_phone(p):
    d = re.sub(r'\D', '', p or '')
    if d.startswith('254') and len(d) == 12: return d
    if d.startswith('0') and len(d) == 10: return '254' + d[1:]
    if len(d) == 9: return '254' + d
    return d

def norm_ref(r):
    s = re.sub(r'[\s-]', '', (r or '')).upper()
    if re.fullmatch(r'\d+', s): s = 'INV' + s
    return s

def parse_time(s):
    s = s.strip()
    for fmt in ('%Y-%m-%d %H:%M:%S', '%d/%m/%Y %I:%M %p'):
        try: return datetime.strptime(s, fmt).replace(tzinfo=NBO)
        except ValueError: pass
    t = datetime.fromisoformat(s.replace('Z', '+00:00'))
    return t.astimezone(NBO)

def reconcile(orders_text, statement_text):
    orders = list(csv.DictReader(io.StringIO(orders_text)))
    for o in orders:
        o['ref'] = norm_ref(o['account_ref']); o['amt'] = Decimal(o['amount_kes']); o['at'] = parse_time(o['created_at']); o['ph'] = norm_phone(o['phone']); o['paid'] = Decimal(0)
    by_ref = {o['ref']: o for o in orders}
    rows = list(csv.DictReader(io.StringIO(statement_text)))
    seen = set(); pays = []; reversed_ = set()
    for r in rows:
        if r['receipt'] in seen: continue   # a duplicate callback
        seen.add(r['receipt'])
        if r['type'] == 'Reversal': reversed_.add(r['reversed_receipt']); continue
        pays.append(r)
    valid = [p for p in pays if p['receipt'] not in reversed_]
    for p in valid:
        p['amt'] = Decimal(p['amount'].replace(',', '')); p['at'] = parse_time(p['completed_at']); p['ph'] = norm_phone(p['phone'])
    unmatched = []
    for p in sorted(valid, key=lambda x: (x['at'], x['receipt'])):   # in time order, so "open" means open at that moment
        o = by_ref.get(norm_ref(p['account_ref'])) if p['account_ref'].strip() else None
        if o is None:
            cands = [x for x in orders if x['ph'] == p['ph'] and x['at'] <= p['at'] and x['paid'] < x['amt']]
            o = cands[0] if len(cands) == 1 else None
        if o is None: unmatched.append(p['receipt']); continue
        o['paid'] += p['amt']
    status = {}
    for o in orders:
        status[o['order_id']] = 'unpaid' if o['paid'] == 0 else 'paid' if o['paid'] == o['amt'] else 'partial' if o['paid'] < o['amt'] else 'overpaid'
    return dict(valid=len(valid), total=sum(p['amt'] for p in valid), status=status, orders=orders, unmatched=sorted(unmatched),
                over=sum(o['paid'] - o['amt'] for o in orders if o['paid'] > o['amt']), out_total=sum(p['amt'] for p in valid if p['receipt'] in unmatched))

res = reconcile(ORDERS, STATEMENT)
st = res['status']
cnt = {k: sum(1 for v in st.values() if v == k) for k in ['paid', 'partial', 'overpaid', 'unpaid']}
partial = sorted(k for k, v in st.items() if v == 'partial'); over = sorted(k for k, v in st.items() if v == 'overpaid'); unpaid = sorted(k for k, v in st.items() if v == 'unpaid')
ANS = ['valid_payments=%d' % res['valid'], 'total_kes=%s' % format(res['total'], '.2f'),
       'paid=%d' % cnt['paid'], 'partial=%d' % cnt['partial'], 'overpaid=%d' % cnt['overpaid'], 'unpaid=%d' % cnt['unpaid'],
       'overpaid_kes=%s' % format(res['over'], '.2f'), 'unmatched=%s' % ','.join(res['unmatched']), 'unmatched_kes=%s' % format(res['out_total'], '.2f'),
       'partial_orders=%s' % ','.join(partial), 'overpaid_orders=%s' % ','.join(over), 'unpaid_orders=%s' % ','.join(unpaid)]
expect(ANS == ['valid_payments=24', 'total_kes=47749.00', 'paid=14', 'partial=1', 'overpaid=2', 'unpaid=1', 'overpaid_kes=5050.00',
               'unmatched=TKB1A00022,TKB1A00026', 'unmatched_kes=3000.00', 'partial_orders=O-13', 'overpaid_orders=O-04,O-09', 'unpaid_orders=O-14'],
       'hand-checked: ' + repr(ANS))

# what goes wrong if a rule is skipped (each of these changes at least one answer)
def variant(**kw):
    return kw
TRAPS = ['Counting the repeated TKB1A00004 twice (different formatting, same receipt) adds 800 and makes O-03 overpaid.',
         'Treating TKB1A00005 and TKB1A00006 as duplicates (same amount, same phone, 90 seconds apart) hides the 5,000 overpayment on O-04: they are two receipts.',
         'Not normalising "1004", " Inv1003 ", "INV 1002" and "inv1015" leaves real payments unmatched.',
         'TKB1A00008 (REF-77) and TKB1A00012 (INV-1080, a typo) match by phone to O-06 and O-08, each the single open order of that phone.',
         'TKB1A00015 (blank reference, 14:15) has two orders on its phone, but O-11 was already paid at 14:02 by TKB1A00027, which sits later in the file: only O-12 is open, so it matches O-12. Processing in file order instead of time order gets this wrong.',
         'TKB1A00028 is 13:15Z = 16:15 Nairobi, after O-16 was created at 16:10, so it matches O-16; read as local time it would be unmatched. TKB1A00022 at 15:00 is before O-16 existed: unmatched.',
         'TKB1A00029 "03/11/2026 9:30 AM" is 3 November (day first); read month first it is in March, before O-18, and would be unmatched. It completes O-18.',
         'TKB1A00025 reverses TKB1A00099, which is not in the statement: it cancels nothing (O-18 keeps TKB1A00024). TKB1A00010 and TKB1A00019 do cancel TKB1A00009 and TKB1A00018.',
         'A payment matched by reference ignores its phone (TKB1A00007 pays O-05 from another number).']
SOLUTION = ('HIDDEN SOLUTION, S-0013 (administrators only)\n\nExpected answers.txt:\n' + '\n'.join(ANS) +
  '\n\nAmount received per order (KES):\n' + '\n'.join('%s %s: %s of %s -> %s' % (o['order_id'], o['account_ref'], format(o['paid'], '.2f'), o['amount_kes'], st[o['order_id']]) for o in res['orders']) +
  '\n\nThe traps (each changes at least one answer):\n' + '\n'.join('- ' + t for t in TRAPS) +
  '\n\nA strong answer: dedupe by receipt, collect reversals first, normalise references and phones, parse the three time formats into Nairobi time, '
  'process payments in time order, match by reference then by the single open order of the phone created before the payment, Decimal money, and tests per rule.')

task(code='S-0013', domain='data-science', kind='starter', level='advanced', minutes=180, hours=168,
  title='Reconcile an M-PESA statement with an order ledger',
  summary='Match a messy M-PESA statement (duplicates, reversals, typed references, three time formats, three phone formats) to 18 orders under exact rules, and report what was paid, owed and unmatched.',
  instructions='''Write reconcile.py that reads orders.csv and statement.csv (copy both from the context below) and applies these rules exactly:

1. Duplicates: a receipt that appears more than once in the statement is one transaction (the first row counts), whatever its formatting.
2. Reversals: a row of type Reversal is not a payment. It cancels the payment whose receipt is in reversed_receipt. A reversal of a receipt that is not in the statement cancels nothing.
3. Every other row is a valid payment. Amounts may contain thousands separators.
4. Times: "YYYY-MM-DD HH:MM:SS" is Nairobi local time; "DD/MM/YYYY H:MM AM/PM" is Nairobi local time, day first; ISO times ending in Z are UTC. Convert all to Nairobi time (UTC+03:00). Order times are ISO with their offset.
5. References: compare account references ignoring case, spaces and hyphens; a reference of digits only means INV followed by those digits (so "1004" is INV-1004).
6. Matching, processing payments in time order (earliest first): a payment whose reference matches an order's account_ref goes to that order, whatever phone paid it. A payment with a blank or unknown reference goes to the single order of the same phone (phones compared as 2547XXXXXXXX) that was created at or before the payment's time and was not yet fully paid at that moment. If there is no such order, or more than one, the payment is unmatched.
7. An order is paid when it received exactly its amount, partial when it received less (but more than 0), overpaid when it received more, unpaid when it received nothing.

Write answers.txt with exactly these twelve lines, filling in the values (money with two decimals, lists sorted and comma-separated with no spaces, an empty list as nothing after the =):
valid_payments=
total_kes=
paid=
partial=
overpaid=
unpaid=
overpaid_kes=
unmatched=
unmatched_kes=
partial_orders=
overpaid_orders=
unpaid_orders=

Here valid_payments and total_kes cover the valid payments after rules 1 to 3 (matched or not), overpaid_kes is the total received above the amount on overpaid orders, unmatched lists receipts and unmatched_kes their total. Add test_reconcile.py (pytest) testing each rule on small cases, and README.md with the command and every assumption you made.''',
  context='A shop takes M-PESA payments to a paybill. Customers type the account reference by hand, the provider sends duplicate callbacks, and some payments are reversed. Finance closes the day from this reconciliation, so each rule above decides real money.\n\norders.csv:\n' + ORDERS + '\n\nstatement.csv:\n' + STATEMENT,
  requirements=R('reconcile.py reads the two CSV files and applies rules 1 to 7 exactly as written',
    'Duplicates are removed by receipt, and reversals cancel only the receipt they name',
    'All three time formats are converted to Nairobi time, with slash dates read day first and Z times as UTC',
    'References and phone numbers are normalised as the task says before matching',
    'Payments are processed in time order, and phone matching uses only orders created at or before the payment that were not yet fully paid',
    'answers.txt has the twelve lines in the given format, and every value is correct',
    'test_reconcile.py (pytest) tests each rule on small cases and passes; README.md gives the command and the assumptions',
    'Money is handled without floating-point rounding errors'),
  examples='''A small check (not the challenge data):
orders.csv
order_id,account_ref,amount_kes,created_at,phone
A,INV-1,100,2026-11-01T08:00:00+03:00,0711000000
B,INV-2,50,2026-11-01T08:00:00+03:00,0711000000
statement.csv
receipt,completed_at,amount,phone,account_ref,type,reversed_receipt
R1,2026-11-01 09:00:00,100.00,0711000000,inv 1,Payment,
R1,01/11/2026 9:00 AM,100.00,0711000000,INV-1,Payment,
R2,2026-11-01 09:10:00,50.00,254711000000,,Payment,
R3,2026-11-01 09:20:00,20.00,0711000000,INV-1,Payment,
R4,2026-11-01 09:30:00,20.00,0711000000,INV-1,Reversal,R3
Result: valid_payments=2, total_kes=150.00, paid=2 (R2 goes to B, the only open order of that phone at 09:10), partial=0, overpaid=0, unpaid=0, unmatched= (empty).''',
  constraints='Python 3.10 or later; pandas or the standard library. Use Decimal or integer cents for money.',
  deliverable='One zip (or the answer boxes) with reconcile.py, test_reconcile.py, answers.txt and README.md.', files=['reconcile.py', 'test_reconcile.py', 'answers.txt', 'README.md'],
  rubric=C(('Every line of answers.txt is correct', 50), ('The rules are implemented exactly, including time order and time zones', 25), ('Tests cover each rule', 15), ('README with the command and assumptions', 10)),
  reviewer_notes='The hidden solution lists the amount received per order and nine traps, each of which changes an answer.',
  solution=SOLUTION, key_values=[a.split('=', 1)[1] for a in ANS if len(a.split('=', 1)[1]) >= 4])
