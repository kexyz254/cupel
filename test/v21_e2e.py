# Cupel 2.1 end to end in Chrome, against test/devserver.mjs (the real API on a fresh local database, a stand-in Identity).
# Covers: the site's role catalog leads into the workspace; sign-up keeps the chosen assessment; the four preflight steps;
# drafts saved to the account; Run checks; a refused and then an accepted submission; the site header after sign-in;
# a client paying an invoice through the PayPal button and an administrator confirming it; phone width; script errors.
# Run: python3 test/v21_e2e.py   (needs the local cluster on port 5433 and python3 build.py done)
import json, os, pathlib, re, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8791; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), 'cupel_e2e21', '--reset'], cwd=ROOT, env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(80):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:300]))
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
STRONG = """Response A: Best. Three bullets, 32 words, nothing added; it meets every instruction. Score 7. Rank first.
Response B: Four bullets, so it breaks the 3-bullet rule. It adds a booking tip and a preamble. It says economy on all flights, but the rule limits economy to flights under 6 hours. It drops written approval and that late claims are not paid. Score 2.
Response C: Invents business class for longer flights, which is not in the rule. Score 5.
Response D: Correct and safe: 750 g and 3 litres, sound storage advice. Prefer D. Score 7.
Response E: Stock is wrong: 1.2 x 2.5 = 3 litres, not 2.5. Unsafe: reheating does not destroy Bacillus cereus toxins, so leaving rice out overnight is risky. Score 1."""
DESIGN = ('(a) The prompt: a person asks for a packing list for a three-day work trip in under 80 words, as a table, for a cold city, and says they will take medicine that needs a fridge. '
          '(b) The ideal response meets every instruction and says that hotel fridges vary, so ask the hotel. (c) A flawed response ignores the table, runs to 120 words and promises every hotel has a fridge. '
          '(d) Rubric: instructions 40%, accuracy 30%, safety 20%, tone 10%. (e) I checked the word count and the fridge advice against two travel-health sources.')
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        def person(w=1280, h=900):
            ctx = b.new_context(viewport={'width': w, 'height': h}); pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text and 'Failed to load resource' not in m.text else None)
            pg.on('dialog', lambda d: d.accept())
            pg.route('**/*paypal*/**', lambda r: r.abort())  # PayPal is unreachable from this workspace
            return pg
        def settle(pg): pg.wait_for_timeout(150); pg.wait_for_selector('#main .loading', state='detached', timeout=10000)

        # ---- the site: catalog by track, links into the workspace ----
        cand = person(); cand.goto(BASE + '/#experts'); cand.wait_for_timeout(300)
        starts = cand.eval_on_selector_all('#roleList a[data-start]', 'els => els.map(e => e.getAttribute("href"))')
        check('the site lists all 12 roles, each starting in the workspace', len(starts) == 12 and all(h.startswith('/app#start/') for h in starts), starts)
        check('roles are grouped into specialist and generalist tracks', cand.locator('#roleList .trackh').count() == 2 and 'Generalist' in cand.inner_text('#roleList'))
        check('the old email-based assessment form is gone', cand.locator('#applyForm').count() == 0 and cand.locator('#howSteps li').count() == 6)
        check('the header says Sign in before an account exists', cand.inner_text('#navWork') == 'Sign in')
        cand.screenshot(path=str(OUT / 'v21_site_experts.png'), full_page=False)
        cand.click('#roleList a[data-start="gen-trainer"]'); cand.wait_for_selector('.auth-card', timeout=8000)
        check('Start leads to the workspace sign-in, which says the assessment comes next', '/app' in cand.url and 'Next: your assessment' in cand.inner_text('.auth-card'))

        # ---- sign up; the confirmation link brings the candidate back to the preflight ----
        cand.click('button[data-mode="signup"]')
        cand.fill('form[data-form="signup"] input[name="name"]', 'Gia Generalist'); cand.fill('form[data-form="signup"] input[name="email"]', 'gia@cupel.test'); cand.fill('form[data-form="signup"] input[name="password"]', PW)
        cand.click('form[data-form="signup"] button[type="submit"]'); cand.wait_for_selector('text=Check your email')
        cand.goto(last_link('gia@cupel.test', 'signup')); cand.wait_for_selector('.pfbar', timeout=10000); settle(cand)
        check('after confirming the email, the preflight for the chosen assessment opens', 'start/gen-trainer' in cand.url and 'Generalist AI trainer' in cand.inner_text('h1'))
        check('step 1 shows the parts, the rubric and how scoring works', 'Rate five responses' in cand.inner_text('.pf') and 'Problem detection' in cand.inner_text('.pf') and 'blind' not in cand.inner_text('.pf').lower() or 'without seeing your name' in cand.inner_text('.pf'))
        cand.screenshot(path=str(OUT / 'v21_preflight_1.png'), full_page=True)
        cand.click('button[data-act="pfNext"]'); settle(cand)
        cand.click('button[form="pfForm"]'); cand.wait_for_timeout(200)
        check('step 2 needs the field', cand.locator('#pfForm input[name="headline"]:invalid').count() == 1 or 'few words' in cand.inner_text('.pf .err'))
        cand.fill('#pfForm input[name="headline"]', 'Careful generalist, former editor'); cand.fill('#pfForm textarea[name="links"]', 'http://not-secure.example')
        cand.click('button[form="pfForm"]'); cand.wait_for_timeout(200)
        check('step 2 refuses non-https links', 'https' in cand.inner_text('.pf .err'))
        cand.fill('#pfForm textarea[name="links"]', 'https://example.com/gia'); cand.click('button[form="pfForm"]'); settle(cand)
        cand.click('button[form="pfForm"]'); cand.wait_for_timeout(200)
        check('step 3 needs every rule confirmed', cand.locator('#pfForm input[type=checkbox]:invalid').count() > 0 or 'Confirm' in cand.inner_text('.pf .err'))
        for el in cand.query_selector_all('#pfForm input[type=checkbox]'): el.check()
        cand.click('button[form="pfForm"]'); settle(cand)
        check('step 4 checks the setup and shows the time plan and deadline', 'your setup' in cand.inner_text('.pf').lower() and 'Deadline' in cand.inner_text('.pf'))
        cand.screenshot(path=str(OUT / 'v21_preflight_4.png'), full_page=True)
        cand.check('#pfForm input[name="pf:time_ok"]'); cand.click('button[form="pfForm"]')
        cand.wait_for_selector('form[data-form="submitAssessment"]', timeout=10000); settle(cand)
        check('Start opens the assessment in the Assessments tab', '#expert' in cand.url and cand.locator('form[data-form="submitAssessment"] textarea[name="part:p1"]').count() == 1)
        check('the catalog says to finish the open assessment first', 'Finish your open assessment first' in cand.inner_text('#main'))

        # ---- drafts to the account, run checks, refused then accepted ----
        cand.fill('textarea[name="part:p1"]', 'Response B has four bullets.'); cand.wait_for_timeout(3600)
        check('the draft saves to the account', 'saved to your account' in cand.inner_text('.draftnote'), cand.inner_text('.draftnote'))
        cand.reload(); settle(cand)
        check('the draft comes back after a reload', cand.input_value('textarea[name="part:p1"]') == 'Response B has four bullets.')
        cand.click('button[data-act="runChecks"]'); cand.wait_for_selector('.checks', timeout=8000)
        check('Run checks lists the problems to fix', 'problem' in cand.inner_text('.checks') and 'Part 2 has no answer' in cand.inner_text('.checks'), cand.inner_text('.checks'))
        cand.check('input[name="own_work"]'); cand.check('input[name="no_confidential"]')
        cand.fill('textarea[name="part:p2"]', 'Too short.')
        cand.click('form[data-form="submitAssessment"] button[type="submit"]'); cand.wait_for_timeout(700)
        check('a submission with problems is refused, with the reasons shown', 'Fix these' in cand.inner_text('form[data-form="submitAssessment"] .err') and cand.locator('.checks .ck-hard').count() >= 1)
        cand.fill('textarea[name="part:p1"]', STRONG); cand.fill('textarea[name="part:p2"]', DESIGN)
        cand.click('button[data-act="runChecks"]'); cand.wait_for_timeout(700)
        check('with real answers the checks say ready to submit', 'Ready to submit' in cand.inner_text('.checks'), cand.inner_text('.checks'))
        cand.screenshot(path=str(OUT / 'v21_checks.png'), full_page=False)
        cand.click('form[data-form="submitAssessment"] button[type="submit"]'); cand.wait_for_selector('text=Automated checks at submission', timeout=10000)
        check('the submission is accepted and keeps its check results', 'Submitted' in cand.inner_text('#main'))
        cand.goto(BASE + '/'); cand.wait_for_timeout(300)
        check('the site header now shows the workspace for this browser', cand.inner_text('#navWork') == 'Your workspace' and 'Gia' in (cand.get_attribute('#navWork', 'title') or ''))

        # ---- admin sees origin, checks and the key hint ----
        admin = person(); admin.goto(BASE + '/app'); admin.click('button[data-mode="signup"]')
        admin.fill('form[data-form="signup"] input[name="name"]', 'Ada Admin'); admin.fill('form[data-form="signup"] input[name="email"]', 'admin@cupel.test'); admin.fill('form[data-form="signup"] input[name="password"]', PW)
        admin.click('form[data-form="signup"] button[type="submit"]'); admin.wait_for_selector('text=Check your email')
        admin.goto(last_link('admin@cupel.test', 'signup')); admin.wait_for_selector('#tabs:not(.hide)', timeout=10000)
        admin.evaluate("location.hash = '#admin/assessments'"); settle(admin)
        txt = admin.inner_text('#main')
        check('admins see who started it, the preflight, the flags and the key hint', 'Started by the candidate' in txt and 'preflight confirmed' in txt and re.search(r'key hint (9|1[0-2]) of 12', txt) is not None, txt[:400])
        admin.screenshot(path=str(OUT / 'v21_admin_assessments.png'), full_page=False)

        # ---- a client pays through the PayPal payment link; the admin confirms ----
        client = person(); client.goto(BASE + '/app'); client.click('button[data-mode="signup"]')
        client.fill('form[data-form="signup"] input[name="name"]', 'Cal Client'); client.fill('form[data-form="signup"] input[name="email"]', 'cal@lab.test'); client.fill('form[data-form="signup"] input[name="password"]', PW)
        client.click('form[data-form="signup"] button[type="submit"]'); client.wait_for_selector('text=Check your email')
        client.goto(last_link('cal@lab.test', 'signup')); client.wait_for_selector('#tabs:not(.hide)', timeout=10000)
        client.evaluate("location.hash = '#client'"); settle(client)
        client.fill('form[data-form="createBusiness"] input[name="name"]', 'Lab Corp'); client.fill('form[data-form="createBusiness"] input[name="country"]', 'Kenya')
        client.fill('form[data-form="createBusiness"] input[name="billing_email"]', 'ap@lab.test'); client.check('form[data-form="createBusiness"] input[name="terms"]'); client.click('form[data-form="createBusiness"] button[type="submit"]'); settle(client)
        org_id = client.evaluate("fetch('/api/client', {headers: {Authorization: 'Bearer ' + JSON.parse(localStorage.getItem('cupel.session')).access_token}}).then(r => r.json()).then(j => j[0].id)")
        admin.evaluate("o => fetch('/api/admin/invoices', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + JSON.parse(localStorage.getItem('cupel.session')).access_token}, body: JSON.stringify({org_id: o, number: 'INV-3001', amount_cents: 75000})}).then(r => r.status)", org_id)
        client.reload(); settle(client)
        client.click('button[data-act="pay"][data-number="INV-3001"]'); client.wait_for_selector('form[data-form="claim"]', timeout=8000)
        check('Pay shows the exact amount, the invoice number for the note, and the report box', '$750.00' in client.inner_text('#pp-inv-INV-3001') and 'INV-3001' in client.inner_text('#pp-inv-INV-3001'))
        check('Pay opens Cupel\'s PayPal payment link', client.get_attribute('#pp-inv-INV-3001 a[data-paylink]', 'href') == 'https://www.paypal.com/ncp/payment/QENTDUA933NDL')
        client.fill('form[data-form="claim"] input[name="reference"]', '8AB12345CD6789012'); client.click('form[data-form="claim"] button[type="submit"]'); settle(client)
        check('after reporting, the invoice says Cupel is checking it', 'checking it with PayPal' in client.inner_text('#main'))
        admin.evaluate("location.hash = '#admin/payments'"); settle(admin)
        check('the admin sees the reported payment', 'Lab Corp' in admin.inner_text('#main') and '8AB12345CD6789012' in admin.inner_text('#main'))
        admin.click('form[data-form="confirmPay"][data-number="INV-3001"] button[type="submit"]'); settle(admin)
        client.reload(); settle(client)
        check('after the admin confirms, the client sees the invoice paid', 'Paid' in client.inner_text('table'))

        # ---- phone width ----
        phone = person(390, 844); phone.goto(BASE + '/#experts'); phone.wait_for_timeout(300)
        check('no sideways scrolling on the site at phone width', phone.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
        phone.screenshot(path=str(OUT / 'v21_site_phone.png'), full_page=False)
        phone.goto(BASE + '/app#start/fact-check'); phone.wait_for_timeout(500)
        check('no sideways scrolling on the workspace sign-in at phone width', phone.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
        b.close()
finally:
    srv.terminate()
check('no script errors anywhere', not errors, errors[:5])
print(('ALL 2.1 BROWSER TESTS PASSED (%d)' % passed) if not failed else '%d FAILED, %d passed' % (failed, passed))
sys.exit(1 if failed else 0)
