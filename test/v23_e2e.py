# Cupel 2.3 end to end in Chrome, against test/devserver.mjs (the real API on a fresh local database, a stand-in Identity
# and a stand-in first look). Three people: a business owner, Cupel (the owner) and a verified expert.
# The business opens an account and writes a task with an input file; Cupel creates the task from it, prices it and sends
# the quote; the business accepts and pays through the PayPal link; Cupel confirms the payment; the expert claims the
# confidential client work, hands in, Cupel QA delivers it; the business asks for a revision; Cupel sends it back; the
# expert revises; the business accepts; the order completes and the expert's pay is released. Plus the site section,
# phone width and script errors.  Run: python3 test/v23_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8793; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e23'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT, env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_FAKE_AI': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(80):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:400]))
def psql(sql): return subprocess.check_output(['psql', '-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1', '-Atqc', sql]).decode().strip()
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
def make_zip(path, files):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for n, t in files.items(): z.writestr(n, t)
    return str(path)
v1 = make_zip('/tmp/e23_v1.zip', {'work/ingest.py': 'from datetime import datetime\ndef parse(s):\n    return datetime.fromisoformat(s)\n', 'work/test_ingest.py': 'from ingest import parse\ndef test_offset():\n    assert parse("2026-01-01T10:00:00+03:00").utcoffset()\n'})
v2 = make_zip('/tmp/e23_v2.zip', {'work/ingest.py': 'from datetime import datetime\ndef parse(s):\n    if len(s) > 3 and s[-3] in "+-": s += ":00"\n    return datetime.fromisoformat(s)\n', 'work/test_ingest.py': 'from ingest import parse\ndef test_hours():\n    assert parse("2026-01-01T10:00:00+05").utcoffset()\n'})
open('/tmp/e23_samples.csv', 'w').write('when\n2026-01-01T10:00:00+0300\n2026-01-01T10:00:00+05\n')
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        def person(w=1280, h=900):
            ctx = b.new_context(viewport={'width': w, 'height': h}, accept_downloads=True); pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text and 'Failed to load resource' not in m.text else None)
            pg.on('dialog', lambda d: d.accept())
            return pg
        def settle(pg): pg.wait_for_timeout(200); pg.wait_for_selector('#main .loading', state='detached', timeout=15000)
        def go(pg, h):
            if pg.url == BASE + '/app' + h: pg.reload()
            else: pg.goto(BASE + '/app' + h)
            pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)
        def toast(pg, t): pg.wait_for_selector('#toast:has-text("' + t + '")', timeout=15000); settle(pg)
        def signup(pg, name, email):
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card')
            pg.click('button[data-mode="signup"]')
            pg.fill('form[data-form="signup"] input[name="name"]', name); pg.fill('form[data-form="signup"] input[name="email"]', email); pg.fill('form[data-form="signup"] input[name="password"]', PW)
            pg.click('form[data-form="signup"] button[type="submit"]'); pg.wait_for_selector('text=Check your email')
            pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)

        own = person(); signup(own, 'Peter Owner', 'admin@cupel.test')
        ex = person(); signup(ex, 'Wanjiru Expert', 'wanjiru@cupel.test')
        psql("""do $$ declare tpl uuid; a uuid; w uuid; begin select id into w from app.profiles where email = 'wanjiru@cupel.test'; select id into tpl from app.assessment_templates where code = 'code-tasks';
          insert into app.expert_profiles(user_id, headline, status) values (w, 'Python', 'verified') on conflict (user_id) do nothing;
          insert into app.assessment_assignments(template_id, expert_id, assigned_by, status) values (tpl, w, (select id from app.profiles where email = 'admin@cupel.test'), 'decided') returning id into a;
          insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at) values ('CP-E2E23WANJ', w, 'software-engineering', a, 3.5, 'verified', now() + interval '1 year');
          insert into app.payout_details (user_id, mpesa, preferred) values (w, '0712345678', 'mpesa'); end $$""")

        # ---- the business opens an account and writes a task ----
        biz = person(); signup(biz, 'Amina CTO', 'amina@acme.test')
        go(biz, '#business')
        check('the Business tab welcomes a business with how it works', 'Expert work, delivered to a written standard' in biz.inner_text('#main') and 'Open a business account' in biz.inner_text('#main'))
        biz.screenshot(path=str(OUT / 'v23_business_welcome.png'), full_page=True)
        f = 'form[data-form="createBusiness"] '
        biz.fill(f + 'input[name="name"]', 'Acme Evals'); biz.fill(f + 'input[name="website"]', 'acme.test'); biz.fill(f + 'input[name="country"]', 'Kenya'); biz.fill(f + 'input[name="billing_email"]', 'ap@acme.test')
        biz.click(f + 'button[type="submit"]'); biz.wait_for_timeout(400)
        check('the account cannot open until the business terms are accepted', biz.locator(f + '.err').inner_text().strip() != '' or biz.evaluate("!document.querySelector('form[data-form=createBusiness] input[name=terms]').checkValidity()"))
        biz.click('summary:has-text("Cupel business terms")')
        check('the terms cover payment first, automatic acceptance, revisions, appeals, arbitration and the fee', all(x in biz.inner_text('.termsbody') for x in ['Payment first', 'automatically', 'two revisions', 'appeal', 'Nairobi Centre for International Arbitration', '20%']))
        biz.check(f + 'input[name="terms"]'); biz.click(f + 'button[type="submit"]'); toast(biz, 'Business account opened')
        check('the business account opens with "Post work" ready', 'Acme Evals' in biz.inner_text('h1') and 'Post work' in biz.inner_text('#main') and 'acme.test' in biz.inner_text('.head'))
        f = 'form[data-form="workOrder"][data-kind="task"] '
        biz.select_option(f + 'select[name="domain_id"]', 'software-engineering')
        biz.fill(f + 'input[name="title"]', 'Fix ISO date parsing in our ingest script'); biz.fill(f + 'input[name="summary"]', 'parse() drops UTC offsets; make it timezone-aware, with tests.')
        biz.fill(f + 'textarea[name="instructions"]', 'parse() in ingest.py drops UTC offsets. Make it return aware datetimes for every ISO 8601 offset form we see, with tests.')
        biz.fill(f + 'textarea[name="requirements"]', 'parse() returns timezone-aware datetimes for +HH:MM, +HHMM and Z\ntest_ingest.py covers at least five formats and passes\nparse() also accepts +HH (hours only)')
        biz.fill(f + 'textarea[name="examples"]', 'parse("2026-01-01T10:00:00+03:00").utcoffset() == timedelta(hours=3)'); biz.fill(f + 'textarea[name="constraints"]', 'Python 3.11, standard library only')
        biz.fill(f + 'textarea[name="deliverable"]', 'A zip with ingest.py and test_ingest.py'); biz.fill(f + 'textarea[name="files"]', 'ingest.py\ntest_ingest.py')
        biz.fill(f + 'textarea[name="criteria"]', 'All formats parse correctly | 70\nReadable tests | 30'); biz.fill(f + 'input[name="budget"]', '90')
        biz.set_input_files(f + 'input[name="attachment"]', '/tmp/e23_samples.csv')
        biz.click(f + 'button[value="send"]'); toast(biz, 'Sent to Cupel')
        check('the order page shows the request with Cupel, on the lifecycle stepper', 'With Cupel for review' in biz.inner_text('.head') and biz.locator('.pfbar li.cur:has-text("Cupel review")').count() == 1 and 'within one working day' in biz.inner_text('.notice.next'))
        biz.screenshot(path=str(OUT / 'v23_order_sent.png'), full_page=True)

        # ---- Cupel: review, create the task, price it, quote ----
        own.reload(); settle(own)
        check('Cupel\'s queue lists the business request', own.locator('tr:has-text("Business requests to review") td:has-text("1")').count() >= 1 or '1' in own.inner_text('#main'))
        go(own, '#admin/work')
        check('the Business work board shows the request with the business details and the spec', 'Fix ISO date parsing' in own.inner_text('#main') and 'ap@acme.test' in own.inner_text('#main') and 'R3' in own.inner_text('#main') and 'e23_samples.csv' in own.inner_text('#main'))
        own.click('button[data-act="workTask"]'); toast(own, 'Draft task created')
        card = own.locator('.slip.st-wait').first
        card.locator('summary:has-text("Edit the task the expert will see")').click()
        tf = 'form[data-form="saveTask"] '
        card.locator(tf + 'input[name="rate"]').fill('36'); card.locator(tf + 'input[name="minutes"]').fill('100'); card.locator(tf + 'input[name="hours"]').fill('72')
        card.locator(tf + 'textarea[name="reviewer_notes"]').fill('Run their samples.csv: two rows.')
        card.locator(tf + 'button[type="submit"]').click(); toast(own, 'Task saved')
        check('the draft task carries the attachment as its starter, priced at $60 + 20% = $72', 'e23_samples.csv' in own.inner_text('#main') and '$72.00' in own.inner_text('form[data-form="workQuoteSend"]'))
        own.fill('form[data-form="workQuoteSend"] textarea[name="message"]', 'One verified expert, 72 hours once paid. Includes Cupel QA and up to two revisions.')
        own.click('form[data-form="workQuoteSend"] button[type="submit"]'); toast(own, 'Quote sent')
        own.screenshot(path=str(OUT / 'v23_admin_work.png'), full_page=True)

        # ---- the business accepts and pays ----
        biz.reload(); settle(biz)
        check('the Business tab shows one thing to act on', biz.locator('#tabrow a[href="#client"] .count').inner_text() == '1')
        go(biz, '#client'); biz.click('a:has-text("Open and act")'); settle(biz)
        q = biz.inner_text('.slip:has-text("Fixed price")')
        check('the quote shows expert pay, Cupel\'s 20% fee and the total, line by line', '$60.00' in q and '$12.00' in q and '$72.00' in q and 'up to two revision rounds' in q, q[:300])
        check('Cupel\'s private notes never reach the business', 'Run their samples' not in biz.inner_text('#main'))
        biz.screenshot(path=str(OUT / 'v23_quote.png'), full_page=True)
        biz.click('button[data-act="workQuote"]'); toast(biz, 'Quote accepted')
        check('accepting issues the invoice; the order waits for payment', 'Awaiting payment' in biz.inner_text('.head') and biz.locator('.slip:has-text("Invoice") .code').count() == 1)
        inv = biz.inner_text('.slip:has-text("Invoice") .code').strip()
        biz.click('button[data-act="pay"]'); biz.wait_for_selector('form[data-form="claim"]', timeout=8000)
        check('Pay opens the PayPal link with the exact amount and the invoice number', '$72.00' in biz.inner_text('#pp-order-' + inv) and inv in biz.inner_text('#pp-order-' + inv))
        biz.fill('form[data-form="claim"] input[name="reference"]', '8AB12345CD678'); biz.click('form[data-form="claim"] button[type="submit"]'); settle(biz)
        go(biz, '#order/' + psql("select id from app.projects where title like 'Fix ISO%'"))
        check('after reporting, the order says Cupel is checking the payment', 'Cupel checks it with PayPal' in biz.inner_text('.notice.next'))
        go(own, '#admin/payments'); own.click('form[data-form="confirmPay"][data-number="' + inv + '"] button[type="submit"]'); settle(own)
        biz.reload(); settle(biz)
        check('once Cupel confirms, the work is in progress and the item waits for a verified expert', 'In progress' in biz.inner_text('.head') and 'Waiting for a verified expert' in biz.inner_text('#main'))

        # ---- the expert ----
        go(ex, '#tasks')
        ex.click('form[data-form="taskTerms"] input[name="agree"]'); ex.click('form[data-form="taskTerms"] button'); toast(ex, 'Terms accepted')
        tc = ex.locator('.taskcard:has-text("Fix ISO date parsing")')
        check('the expert sees confidential client work at $60, without the business name', tc.count() == 1 and 'Client work, confidential' in tc.inner_text() and '$60.00' in tc.inner_text() and 'Acme' not in ex.inner_text('#main'))
        tc.locator('input[name="ack"]').check(); tc.locator('button[type="submit"]').click(); toast(ex, 'Task claimed')
        ex.set_input_files('form[data-form="submitTask"] input[type=file]', v1); ex.click('form[data-form="submitTask"] button[value="check"]'); ex.wait_for_selector('[data-submit]:not([disabled])', timeout=20000)
        ex.click('form[data-form="submitTask"] button[value="submit"]'); toast(ex, 'Submitted')

        # ---- Cupel QA delivers ----
        go(own, '#admin/tasks')
        rv = own.locator('.slip:has(form[data-form="taskReview"])').first
        rv.locator('select[name="decision"]').select_option('accepted'); rv.locator('select[name="score"]').select_option('4')
        rv.locator('textarea[name="feedback"]').fill('Solid; covers the main forms.')
        rv.locator('textarea[name="client_note"]').fill('All offset forms with minutes parse; tests pass on Python 3.11. Hours-only offsets were not tested.')
        rv.locator('button[type="submit"]').click(); toast(own, 'Decision recorded')
        go(ex, '#tasks')
        check('the expert sees the pay held until the client accepts', 'held until the client accepts' in ex.inner_text('#main') and 'Held until clients accept' in ex.inner_text('#main'), (ex.url, ex.inner_text('#main')[:1500], errors[:3]))

        # ---- the business reviews: a revision ----
        biz.reload(); settle(biz)
        it = biz.locator('.slip:has-text("Delivered: your review")')
        check('the delivery shows when it is accepted automatically, and links to the disputes page', 'Accepted automatically in' in it.inner_text() and it.locator('a[href="/disputes"]').count() == 1)
        go(biz, '#client')
        check('the business page leads with the delivery waiting and its automatic acceptance date', biz.locator('.duebanner:has-text("waiting for your review")').count() == 1)
        go(biz, '#order/' + psql("select id from app.projects where title like 'Fix ISO%'")); it = biz.locator('.slip:has-text("Delivered: your review")')
        biz.fill('form[data-form="workNote"] input[name="text"]', 'Thanks: we will check it against our samples today.'); biz.click('form[data-form="workNote"] button[type="submit"]'); toast(biz, 'Note added')
        it = biz.locator('.slip:has-text("Delivered: your review")')
        check('the business writes a note to Cupel on the order', 'we will check it against our samples' in biz.inner_text('.evlog'))
        check('the business sees the delivery with Cupel\'s QA note, the expert\'s passport code and a download', it.count() == 1 and 'Hours-only offsets were not tested' in it.inner_text() and 'CP-E2E23WANJ' in it.inner_text() and 'Wanjiru' not in biz.inner_text('#main'))
        with biz.expect_download() as dl: it.locator('button[data-act="workDownload"]').click()
        check('the delivered zip downloads', dl.value.suggested_filename == 'e23_v1.zip')
        biz.screenshot(path=str(OUT / 'v23_delivered.png'), full_page=True)
        it.locator('summary:has-text("Ask for a revision")').click()
        it.locator('input[name="r:R3"]').check(); it.locator('textarea[name="reason"]').fill('Hours-only offsets like +05 still fail on our samples.csv (row 2).')
        it.locator('form[data-form="workRevision"] button[type="submit"]').click(); toast(biz, 'Revision requested')
        check('the item shows the revision request with Cupel deciding', 'Revision requested' in biz.inner_text('#main') and 'within one working day' in biz.inner_text('#main'))

        # ---- Cupel sends it back; the expert revises; Cupel delivers again ----
        go(own, '#admin/work')
        rq = own.locator('.slip.st-act:has(form[data-form="workRevisionHandle"])')
        check('Cupel sees the revision request on R3 with the reason', rq.count() == 1 and 'R3' in rq.inner_text() and '+05 still fail' in rq.inner_text())
        rq.locator('textarea[name="note"]').fill('Row 2 of their samples.csv is +05.'); rq.locator('button[value="send_back"]').click(); toast(own, 'Sent back to the expert')
        go(ex, '#tasks')
        check('the expert sees revision 1 of 2 with the client\'s reason and Cupel\'s note', 'Revision 1 of 2' in ex.inner_text('#main') and '+05 still fail' in ex.inner_text('#main') and 'Row 2' in ex.inner_text('#main'))
        ex.set_input_files('form[data-form="submitTask"] input[type=file]', v2); ex.click('form[data-form="submitTask"] button[value="check"]'); ex.wait_for_selector('[data-submit]:not([disabled])', timeout=20000)
        ex.click('form[data-form="submitTask"] button[value="submit"]'); toast(ex, 'Submitted')
        go(own, '#admin/tasks')
        rv = own.locator('.slip:has(form[data-form="taskReview"])').first
        check('Cupel\'s review shows it is revision 1 with the reason', 'Revision 1 of 2' in rv.inner_text())
        rv.locator('select[name="decision"]').select_option('accepted'); rv.locator('select[name="score"]').select_option('5')
        rv.locator('textarea[name="feedback"]').fill('Handles +05 now.'); rv.locator('textarea[name="client_note"]').fill('Revision 1: +05 parses and a test covers it; all tests pass.')
        rv.locator('button[type="submit"]').click(); toast(own, 'Decision recorded')

        # ---- the business accepts; the order completes ----
        biz.reload(); settle(biz)
        it = biz.locator('.slip:has-text("Delivered: your review")')
        check('the revised delivery arrives as "after revision 1"', 'after revision 1' in it.inner_text() and '1 revision(s) used' in it.inner_text())
        it.locator('button[data-act="workAccept"]').click(); toast(biz, 'Delivery accepted')
        check('the work is complete: every step of the order is done', 'Complete' in biz.inner_text('.head') and biz.locator('.wrap > .pfbar').first.locator('li.done').count() == 6)
        log = biz.inner_text('.evlog')
        check('the log shows every step with who acted', all(x in log for x in ['Your team', 'Cupel', 'Verified expert', 'Cupel system', 'Payment for invoice', 'Revision 1 of 2 requested', 'Delivery accepted', 'complete']), log[:500])
        biz.screenshot(path=str(OUT / 'v23_complete.png'), full_page=True)
        go(ex, '#tasks')
        bal = ex.inner_text('dl.facts:has-text("Balance")')
        check('the expert\'s $60 is now in the balance, nothing held', 'Balance\n$60.00' in bal and 'Held' not in bal, bal)

        # ---- the site, phone width ----
        site = person(); site.goto(BASE + '/'); site.wait_for_timeout(400)
        check('the site explains business accounts and links to open one', site.locator('#business h2').count() == 1 and site.locator('#business a[href="/app#business"]').count() == 1)
        check('the work-order notification form is in the page for Netlify to register', site.locator('form[name="work-order"][data-netlify="true"]').count() == 1)
        site.goto(BASE + '/disputes'); site.wait_for_timeout(200)
        check('the public disputes page sets out revisions, appeals, re-review and arbitration with time limits', all(x in site.inner_text('main') for x in ['Ask for a revision', 'Appeal', '5 working days', 'arbitration', 'Time limits']))
        site.goto(BASE + '/terms/business'); site.wait_for_timeout(200)
        check('the public business terms show their version', 'business-2026-11c' in site.inner_text('main') and 'Payment first' in site.inner_text('main'))
        phone = person(390, 844); phone.goto(BASE + '/app'); phone.wait_for_selector('form[data-form="signin"]')
        phone.fill('form[data-form="signin"] input[name="email"]', 'amina@acme.test'); phone.fill('form[data-form="signin"] input[name="password"]', PW)
        phone.click('form[data-form="signin"] button[type="submit"]'); phone.wait_for_selector('#tabrow a', timeout=10000); settle(phone)
        for h in ['#client', '#order/' + psql("select id from app.projects where title like 'Fix ISO%'")]:
            phone.goto(BASE + '/app' + h); phone.wait_for_selector('#tabrow a', timeout=10000); settle(phone)
            check('no sideways scrolling at phone width on ' + h.split('/')[0] + ', signed in', phone.locator('#who:has-text("Amina")').count() == 1 and phone.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), phone.evaluate('[document.documentElement.scrollWidth, window.innerWidth]'))
        phone.screenshot(path=str(OUT / 'v23_order_phone.png'), full_page=True)
        b.close()
finally:
    srv.terminate()
check('no script errors anywhere', not errors, errors[:5])
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.3 BROWSER TESTS PASSED ({passed})')
