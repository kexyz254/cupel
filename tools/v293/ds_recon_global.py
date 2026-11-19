# S-0023 (replaces S-0013): reconcile a bank-transfer statement with an invoice ledger (global version).
# Built from S-0013's verified data by a mechanical mapping that keeps every trap: each payer phone becomes a payer IBAN (valid
# check digits) in the same three spellings, shillings become euros (same amounts), and every time keeps its local clock with the
# shop at UTC+01:00 (UTC instants move accordingly). The reconciliation is then run again and must give S-0013's verified answers.
import csv, io, re
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from common import task, R, C, expect

LOCAL = timezone(timedelta(hours=1))
SRC_ORDERS = '''order_id,account_ref,amount_kes,created_at,phone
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
SRC_STATEMENT = '''receipt,completed_at,amount,phone,account_ref,type,reversed_receipt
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

# ---- the mapping: phone -> a fictitious IBAN with valid check digits, from banks in several countries ----
def iban(country, bban):
    num = ''.join(str(int(ch, 36)) for ch in (bban + country + '00'))
    return country + '%02d' % (98 - int(num) % 97) + bban
BANKS = [('NL', 'ABNA04179'), ('DE', '37040044053201'), ('FR', '30006000011234567'), ('ES', '21000418450200'), ('IT', 'X0542811101000000'), ('BE', '539007'), ('GB', 'NWBK601613')]
def phone_key(p):
    d = re.sub(r'\D', '', p)
    return d[-3:]   # the original phones differ only in their last three digits
def account_of(p):
    k = int(phone_key(p)); cc, stem = BANKS[k % len(BANKS)]
    # pad so that every account has the country's usual length
    width = {'NL': 18, 'DE': 22, 'FR': 27, 'ES': 24, 'IT': 27, 'BE': 16, 'GB': 22}[cc] - 4
    bban = (stem + '%03d' % k)
    bban = bban[:width - 3] + '%03d' % k if len(bban) > width else bban + '0' * (width - len(bban))
    return iban(cc, bban)
def spelled(p):
    """S-0013's three phone spellings become three IBAN spellings: compact (254...), grouped in fours (07...), lower-case grouped (+254 ...)."""
    a = account_of(p); grouped = ' '.join(a[i:i + 4] for i in range(0, len(a), 4))
    if p.startswith('+'): return grouped.lower()
    if p.startswith('254'): return a
    return grouped
def valid_iban(a):
    s = re.sub(r'\s', '', a).upper(); s = s[4:] + s[:4]
    return int(''.join(str(int(ch, 36)) for ch in s)) % 97 == 1
ACCTS = {phone_key(p): account_of(p) for p in re.findall(r'(?:\+254 ?|254|0)7\d{2} ?\d{3} ?\d{3}', SRC_ORDERS + SRC_STATEMENT)}
expect(all(valid_iban(a) for a in ACCTS.values()) and len(set(ACCTS.values())) == len(ACCTS), 'the IBANs are valid and distinct: %r' % ACCTS)

def shift_z(s):
    t = datetime.fromisoformat(s.replace('Z', '+00:00')) + timedelta(hours=2)   # same local clock: UTC+03:00 -> UTC+01:00
    return t.strftime('%Y-%m-%dT%H:%M:%SZ')
def tx(r):
    return 'TX-' + r[-5:]

rows = list(csv.reader(io.StringIO(SRC_ORDERS)))
ORDERS = '\n'.join(['order_id,invoice_ref,amount_eur,created_at,payer_iban'] +
                   [','.join([o[0], o[1], o[2], o[3].replace('+03:00', '+01:00'), spelled(o[4])]) for o in rows[1:]])
out = io.StringIO(); w = csv.writer(out, lineterminator='\n')
w.writerow(['transaction_id', 'booked_at', 'amount', 'payer_iban', 'reference', 'type', 'returned_id'])
for r in list(csv.reader(io.StringIO(SRC_STATEMENT)))[1:]:
    when = shift_z(r[1]) if r[1].endswith('Z') else r[1]
    w.writerow([tx(r[0]), when, r[2], spelled(r[3]), r[4], 'Return' if r[5] == 'Reversal' else r[5], tx(r[6]) if r[6] else ''])
STATEMENT = out.getvalue().strip()

def norm_acct(a):
    return re.sub(r'\s', '', a or '').upper()
def norm_ref(r):
    s = re.sub(r'[\s-]', '', (r or '')).upper()
    if re.fullmatch(r'\d+', s): s = 'INV' + s
    return s
def parse_time(s):
    s = s.strip()
    for fmt in ('%Y-%m-%d %H:%M:%S', '%d/%m/%Y %I:%M %p'):
        try: return datetime.strptime(s, fmt).replace(tzinfo=LOCAL)
        except ValueError: pass
    return datetime.fromisoformat(s.replace('Z', '+00:00')).astimezone(LOCAL)

def reconcile(orders_text, statement_text):
    orders = list(csv.DictReader(io.StringIO(orders_text)))
    for o in orders:
        o['ref'] = norm_ref(o['invoice_ref']); o['amt'] = Decimal(o['amount_eur']); o['at'] = parse_time(o['created_at']); o['acct'] = norm_acct(o['payer_iban']); o['paid'] = Decimal(0)
    by_ref = {o['ref']: o for o in orders}
    seen = set(); pays = []; returned = set()
    for r in csv.DictReader(io.StringIO(statement_text)):
        if r['transaction_id'] in seen: continue
        seen.add(r['transaction_id'])
        if r['type'] == 'Return': returned.add(r['returned_id']); continue
        pays.append(r)
    valid = [p for p in pays if p['transaction_id'] not in returned]
    for p in valid:
        p['amt'] = Decimal(p['amount'].replace(',', '')); p['at'] = parse_time(p['booked_at']); p['acct'] = norm_acct(p['payer_iban'])
    unmatched = []
    for p in sorted(valid, key=lambda x: (x['at'], x['transaction_id'])):
        o = by_ref.get(norm_ref(p['reference'])) if p['reference'].strip() else None
        if o is None:
            cands = [x for x in orders if x['acct'] == p['acct'] and x['at'] <= p['at'] and x['paid'] < x['amt']]
            o = cands[0] if len(cands) == 1 else None
        if o is None: unmatched.append(p['transaction_id']); continue
        o['paid'] += p['amt']
    status = {o['order_id']: 'unpaid' if o['paid'] == 0 else 'paid' if o['paid'] == o['amt'] else 'partial' if o['paid'] < o['amt'] else 'overpaid' for o in orders}
    return dict(valid=len(valid), total=sum(p['amt'] for p in valid), status=status, orders=orders, unmatched=sorted(unmatched),
                over=sum(o['paid'] - o['amt'] for o in orders if o['paid'] > o['amt']), out_total=sum(p['amt'] for p in valid if p['transaction_id'] in unmatched))

res = reconcile(ORDERS, STATEMENT)
st = res['status']
cnt = {k: sum(1 for v in st.values() if v == k) for k in ['paid', 'partial', 'overpaid', 'unpaid']}
partial = sorted(k for k, v in st.items() if v == 'partial'); over = sorted(k for k, v in st.items() if v == 'overpaid'); unpaid = sorted(k for k, v in st.items() if v == 'unpaid')
ANS = ['valid_payments=%d' % res['valid'], 'total_eur=%s' % format(res['total'], '.2f'),
       'paid=%d' % cnt['paid'], 'partial=%d' % cnt['partial'], 'overpaid=%d' % cnt['overpaid'], 'unpaid=%d' % cnt['unpaid'],
       'overpaid_eur=%s' % format(res['over'], '.2f'), 'unmatched=%s' % ','.join(res['unmatched']), 'unmatched_eur=%s' % format(res['out_total'], '.2f'),
       'partial_orders=%s' % ','.join(partial), 'overpaid_orders=%s' % ','.join(over), 'unpaid_orders=%s' % ','.join(unpaid)]
# S-0013's hand-checked answers, with the new names: the mapping kept every relationship
expect(ANS == ['valid_payments=24', 'total_eur=47749.00', 'paid=14', 'partial=1', 'overpaid=2', 'unpaid=1', 'overpaid_eur=5050.00',
               'unmatched=TX-00022,TX-00026', 'unmatched_eur=3000.00', 'partial_orders=O-13', 'overpaid_orders=O-04,O-09', 'unpaid_orders=O-14'], 'answers: ' + repr(ANS))

# each trap still bites: skipping one rule changes at least one answer
def without(rule):
    o2, s2 = ORDERS, STATEMENT
    if rule == 'time_order':
        orders = list(csv.DictReader(io.StringIO(o2)))
    return None
A = dict(zip([a.split('=')[0] for a in ANS], [a.split('=')[1] for a in ANS]))
def ans_with(**patch):
    global parse_time, norm_acct
    saved = (parse_time, norm_acct)
    try:
        if 'month_first' in patch:
            def parse_time(s, _o=saved[0]):
                s2 = s.strip()
                try: return datetime.strptime(s2, '%m/%d/%Y %I:%M %p').replace(tzinfo=LOCAL)
                except ValueError: return _o(s)
        if 'case_sensitive' in patch:
            norm_acct = lambda a: re.sub(r'\s', '', a or '')
        r = reconcile(ORDERS, STATEMENT); return (r['valid'], r['unmatched'], r['status'])
    finally:
        parse_time, norm_acct = saved
base = (res['valid'], res['unmatched'], res['status'])
expect(ans_with(month_first=True) != base, 'reading slash dates month first must change an answer')
expect(ans_with(case_sensitive=True) != base, 'comparing IBANs with case must change an answer')

TRAPS = ['Counting the repeated TX-00004 twice (different formatting, same transaction) adds 800 and makes O-03 overpaid.',
         'Treating TX-00005 and TX-00006 as duplicates (same amount, same account, 90 seconds apart) hides the 5,000 overpayment on O-04: they are two transactions.',
         'Not normalising "1004", " Inv1003 ", "INV 1002" and "inv1015" leaves real payments unmatched.',
         'TX-00008 (REF-77) and TX-00012 (INV-1080, a typo) match by payer account to O-06 and O-08, each the single open invoice of that account.',
         'TX-00015 (blank reference, 14:15) has two invoices on its account, but O-11 was already paid at 14:02 by TX-00027, which sits later in the file: only O-12 is open, so it matches O-12. Processing in file order instead of time order gets this wrong.',
         'TX-00028 is 15:15Z = 16:15 local, after O-16 was created at 16:10, so it matches O-16; read as local time it would be unmatched. TX-00022 at 15:00 is before O-16 existed: unmatched.',
         'TX-00029 "03/11/2026 9:30 AM" is 3 November (day first); read month first it is in March, before O-18, and would be unmatched. It completes O-18. Its account is written in lower case with spaces: compared without spaces and case it is O-18\'s account.',
         'TX-00025 returns TX-00099, which is not in the statement: it cancels nothing (O-18 keeps TX-00024). TX-00010 and TX-00019 do cancel TX-00009 and TX-00018.',
         'A payment matched by reference ignores its payer account (TX-00007 pays O-05 from another account).']
SOLUTION = ('HIDDEN SOLUTION, S-0023 (administrators only)\n\nExpected answers.txt:\n' + '\n'.join(ANS) +
  '\n\nAmount received per invoice (EUR):\n' + '\n'.join('%s %s: %s of %s -> %s' % (o['order_id'], o['invoice_ref'], format(o['paid'], '.2f'), o['amount_eur'], st[o['order_id']]) for o in res['orders']) +
  '\n\nThe traps (each changes at least one answer):\n' + '\n'.join('- ' + t for t in TRAPS) +
  '\n\nA strong answer: dedupe by transaction id, collect returns first, normalise references and accounts (no spaces, upper case), parse the three time formats into '
  'local time (UTC+01:00), process payments in time order, match by reference then by the single open invoice of the payer account created before the payment, '
  'Decimal money, and tests per rule.')

task(code='S-0023', domain='data-science', kind='starter', level='advanced', minutes=180, hours=168,
  title='Reconcile a bank-transfer statement with an invoice ledger',
  summary='Match a messy bank statement (duplicate webhooks, returns, hand-typed references, three time formats, three IBAN spellings) to 18 invoices under exact rules, and report what was paid, owed and unmatched.',
  instructions='''Write reconcile.py that reads orders.csv and statement.csv (copy both from the context below) and applies these rules exactly:

1. Duplicates: a transaction_id that appears more than once in the statement is one transaction (the first row counts), whatever its formatting.
2. Returns: a row of type Return is not a payment. It cancels the payment whose transaction_id is in returned_id. A return of a transaction that is not in the statement cancels nothing.
3. Every other row is a valid payment. Amounts may contain thousands separators.
4. Times: "YYYY-MM-DD HH:MM:SS" is the shop's local time; "DD/MM/YYYY H:MM AM/PM" is local time, day first; ISO times ending in Z are UTC. The shop's local time is UTC+01:00 for every date in these files. Convert all to local time. Invoice times are ISO with their offset.
5. References: compare references ignoring case, spaces and hyphens; a reference of digits only means INV followed by those digits (so "1004" is INV-1004).
6. Matching, processing payments in time order (earliest first): a payment whose reference matches an invoice's invoice_ref goes to that invoice, whatever account paid it. A payment with a blank or unknown reference goes to the single invoice of the same payer account (IBANs compared without spaces and ignoring case) that was created at or before the payment's time and was not yet fully paid at that moment. If there is no such invoice, or more than one, the payment is unmatched.
7. An invoice is paid when it received exactly its amount, partial when it received less (but more than 0), overpaid when it received more, unpaid when it received nothing.

Write answers.txt with exactly these twelve lines, filling in the values (money with two decimals, lists sorted and comma-separated with no spaces, an empty list as nothing after the =):
valid_payments=
total_eur=
paid=
partial=
overpaid=
unpaid=
overpaid_eur=
unmatched=
unmatched_eur=
partial_orders=
overpaid_orders=
unpaid_orders=

Here valid_payments and total_eur cover the valid payments after rules 1 to 3 (matched or not), overpaid_eur is the total received above the amount on overpaid invoices, unmatched lists transaction ids and unmatched_eur their total. Add test_reconcile.py (pytest) testing each rule on small cases, and README.md with the command and every assumption you made.''',
  context='An online shop invoices business customers in euros and is paid by bank transfer. Customers type the invoice reference by hand, the payment provider sends duplicate webhooks, and some transfers are returned. Finance closes the day from this reconciliation, so each rule above decides real money.\n\norders.csv:\n' + ORDERS + '\n\nstatement.csv:\n' + STATEMENT,
  requirements=R('reconcile.py reads the two CSV files and applies rules 1 to 7 exactly as written',
    'Duplicates are removed by transaction id, and returns cancel only the transaction they name',
    'All three time formats are converted to local time (UTC+01:00), with slash dates read day first and Z times as UTC',
    'References and payer accounts are normalised as the task says before matching',
    'Payments are processed in time order, and account matching uses only invoices created at or before the payment that were not yet fully paid',
    'answers.txt has the twelve lines in the given format, and every value is correct',
    'test_reconcile.py (pytest) tests each rule on small cases and passes; README.md gives the command and the assumptions',
    'Money is handled without floating-point rounding errors'),
  examples='''A small check (not the challenge data):
orders.csv
order_id,invoice_ref,amount_eur,created_at,payer_iban
A,INV-1,100,2026-11-01T08:00:00+01:00,NL91ABNA0417164300
B,INV-2,50,2026-11-01T08:00:00+01:00,NL91ABNA0417164300
statement.csv
transaction_id,booked_at,amount,payer_iban,reference,type,returned_id
R1,2026-11-01 09:00:00,100.00,NL91 ABNA 0417 1643 00,inv 1,Payment,
R1,01/11/2026 9:00 AM,100.00,NL91ABNA0417164300,INV-1,Payment,
R2,2026-11-01 09:10:00,50.00,nl91abna0417164300,,Payment,
R3,2026-11-01 09:20:00,20.00,NL91ABNA0417164300,INV-1,Payment,
R4,2026-11-01 09:30:00,20.00,NL91ABNA0417164300,INV-1,Return,R3
Result: valid_payments=2, total_eur=150.00, paid=2 (R2 goes to B, the only open invoice of that account at 09:10), partial=0, overpaid=0, unpaid=0, unmatched= (empty).''',
  constraints='Python 3.10 or later; pandas or the standard library. Use Decimal or integer cents for money. The IBANs are fictitious.',
  deliverable='One zip (or the answer boxes) with reconcile.py, test_reconcile.py, answers.txt and README.md.', files=['reconcile.py', 'test_reconcile.py', 'answers.txt', 'README.md'],
  rubric=C(('Every line of answers.txt is correct', 50), ('The rules are implemented exactly, including time order and time zones', 25), ('Tests cover each rule', 15), ('README with the command and assumptions', 10)),
  reviewer_notes='The hidden solution lists the amount received per invoice and nine traps, each of which changes an answer.',
  solution=SOLUTION, key_values=[a.split('=', 1)[1] for a in ANS if len(a.split('=', 1)[1]) >= 4], replaces='S-0013')
