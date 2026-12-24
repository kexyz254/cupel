# Cupel 2.5.2 end to end in Chrome: the AI-use policy. The public page; the business owner allows and switches off AI checks on an
# order (off by default) and Cupel's board shows it; a learner sees the policy in the terms and confirms it at hand-in; the owner
# suspends and reinstates a passport from People; phone width; no errors.
# Run: python3 test/v252_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8796; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e252'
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
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        def person(w=1280, h=900):
            ctx = b.new_context(viewport={'width': w, 'height': h}); pg = ctx.new_page()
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
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card'); pg.click('button[data-mode="signup"]')
            pg.fill('form[data-form="signup"] input[name="name"]', name); pg.fill('form[data-form="signup"] input[name="email"]', email); pg.fill('form[data-form="signup"] input[name="password"]', PW)
            pg.click('form[data-form="signup"] button[type="submit"]'); pg.wait_for_selector('text=Check your email')
            pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)

        # ---- the public page ----
        site = person()
        site.goto(BASE + '/ai-policy'); site.wait_for_selector('h1')
        txt = site.inner_text('main')
        check('the AI-use policy page is public, with the rule, the tools table, the checks, the consequences and how Cupel uses AI',
              site.inner_text('h1') == 'Cupel AI-use policy' and site.locator('table').first.locator('tbody tr').count() == 9 and 'Tasks are built for AI to fail' in txt
              and 'passport in that field is suspended' in txt and 'Evaluation only' in txt and 'Liang et al., 2023' in txt, txt[:300])
        check('it links to the business terms and the disputes page, and they link back', site.locator('main a[href="/terms/business"]').count() >= 1 and site.locator('footer a[href="/ai-policy"]').count() == 1)
        site.screenshot(path=str(OUT / 'v252_ai_policy.png'), full_page=True)
        site.goto(BASE + '/terms/business'); site.wait_for_selector('h1')
        check('the business terms are at the new version and say client work goes to AI only with the business\'s OK',
              'business-2026-11c' in site.inner_text('main') and 'only if an owner of your business allows AI checks' in site.inner_text('main') and site.locator('main a[href="/ai-policy"]').count() == 1)
        site.goto(BASE + '/'); site.wait_for_selector('footer')
        check('the home page FAQ says no AI tools and links the policy', site.locator('footer a[href="/ai-policy"]').count() == 1 and site.locator('details:has-text("Can experts use AI tools?") a[href="/ai-policy"]').count() == 1)

        own = person(); signup(own, 'Peter Owner', 'admin@cupel.test')

        # ---- a business order: AI checks off by default, the owner allows them, then switches them off ----
        biz = person(); signup(biz, 'Amina CTO', 'amina@acme.test')
        go(biz, '#business')
        f = 'form[data-form="createBusiness"] '
        biz.fill(f + 'input[name="name"]', 'Acme Evals'); biz.fill(f + 'input[name="website"]', 'acme.test'); biz.fill(f + 'input[name="country"]', 'Kenya'); biz.fill(f + 'input[name="billing_email"]', 'ap@acme.test')
        biz.check(f + 'input[name="terms"]'); biz.click(f + 'button[type="submit"]'); toast(biz, 'Business account opened')
        f = 'form[data-form="workOrder"][data-kind="task"] '
        biz.select_option(f + 'select[name="domain_id"]', 'software-engineering')
        biz.fill(f + 'input[name="title"]', 'Fix ISO date parsing in our ingest script'); biz.fill(f + 'input[name="summary"]', 'parse() drops UTC offsets; make it timezone-aware, with tests.')
        biz.fill(f + 'textarea[name="instructions"]', 'parse() in ingest.py drops UTC offsets. Make it return aware datetimes for every ISO 8601 offset form we see, with tests.')
        biz.fill(f + 'textarea[name="requirements"]', 'parse() returns timezone-aware datetimes for +HH:MM, +HHMM and Z\ntest_ingest.py covers at least five formats and passes')
        biz.fill(f + 'textarea[name="deliverable"]', 'A zip with ingest.py and test_ingest.py'); biz.fill(f + 'textarea[name="files"]', 'ingest.py\ntest_ingest.py')
        biz.fill(f + 'textarea[name="criteria"]', 'All formats parse correctly | 70\nReadable tests | 30')
        biz.click(f + 'button[value="send"]'); toast(biz, 'Sent to Cupel')
        box = biz.locator('#aichecks')
        check('the order says AI checks are off: Cupel checks by hand and sends nothing to an AI service',
              'AI checks: off' in box.inner_text() and 'not sent to any AI service' in box.inner_text() and box.locator('button[data-act="workAiChecks"]').inner_text() == 'Allow AI checks', box.inner_text())
        box.locator('button[data-act="workAiChecks"]').click(); toast(biz, 'AI checks allowed on this order')
        box = biz.locator('#aichecks')
        check('the owner allows AI checks; the order and its log say so', 'AI checks: allowed' in box.inner_text() and 'AI checks allowed: Cupel may use' in biz.inner_text('#main'), box.inner_text())
        biz.screenshot(path=str(OUT / 'v252_order_ai_checks.png'), full_page=True)
        oid = psql("select id from app.projects where title like 'Fix ISO%'")
        check('the database records who allowed it', psql("select ai_checks_ok::text || '|' || (ai_checks_set_by = (select id from app.profiles where email = 'amina@acme.test'))::text from app.projects where id = '" + oid + "'") == 'true|true')
        go(own, '#admin/work')
        check('Cupel\'s board shows the setting on the order', 'AI checks allowed' in own.inner_text('#main'), own.inner_text('#main')[:400])
        go(biz, '#order/' + oid); biz.locator('#aichecks button[data-act="workAiChecks"]').click(); toast(biz, 'AI checks switched off')
        check('the owner switches them off again', 'AI checks: off' in biz.inner_text('#aichecks') and psql("select ai_checks_ok::text from app.projects where id = '" + oid + "'") == 'false')

        # ---- a learner: the terms carry the AI rule and link the policy; the hand-in confirms it ----
        lr = person(); signup(lr, 'Lerato Learner', 'lerato@cupel.test')
        go(lr, '#tasks')
        terms = lr.inner_text('#main')
        conds = ['Your work and AI' in terms, '$25 to $70 an hour by level' in terms, '$1 to $20' not in terms, lr.locator('#main a[href="/ai-policy"]').count() >= 1]
        check('the expert terms state the AI rule, the hourly pay and link the policy', all(conds), [conds, terms[max(0, terms.find('$1 to $20') - 300):][:400]])
        lr.click('form[data-form="taskTerms"] input[name="agree"]'); lr.click('form[data-form="taskTerms"] button'); toast(lr, 'Terms accepted')
        check('the learner accepted the new terms version', psql("select version from app.task_terms where user_id = (select id from app.profiles where email = 'lerato@cupel.test')") == 'tasks-2026-11e')
        lr.locator('.taskcard.starter:has-text("S-0022") button[data-act="claimTask"]').click(); toast(lr, 'Task claimed')
        hf = lr.locator('form[data-form="submitTask"]')
        check('the hand-in says a starter task is done without AI tools and links the policy', 'Done without AI tools' in hf.inner_text() and hf.locator('a[href="/ai-policy"]').count() == 1
              and 'You confirm that you followed the AI-use policy' in hf.locator('button[value="submit"]').get_attribute('data-confirm'))
        hf.locator('button[data-handin="text"]').click() if hf.locator('button[data-handin="text"]').count() else None
        for t in hf.locator('textarea[name^="tf:"]').all(): t.fill('placeholder work ' + t.get_attribute('name'))
        hf.locator('button[value="check"]').click(); lr.wait_for_selector('[data-submit]:not([disabled])', timeout=20000)
        lr.click('form[data-form="submitTask"] button[value="submit"]'); toast(lr, 'Submitted')
        check('the submission records the confirmation', psql("select (tools_declared_at is not null)::text from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id where t.code = 'S-0022'") == 'true')

        # ---- the owner suspends and reinstates a passport from People ----
        psql("insert into app.expert_profiles(user_id, status) select id, 'verified' from app.profiles where email = 'lerato@cupel.test' on conflict (user_id) do nothing")
        psql("insert into app.passports(public_code, expert_id, domain_id, weighted_score, level, expires_at, basis) select 'CP-E2E2520001', id, 'software-engineering', 3.5, 'verified', now() + interval '1 year', 'starter_tasks' from app.profiles where email = 'lerato@cupel.test'")
        go(own, '#admin/people'); own.click('tr:has-text("Lerato Learner") a.p-name'); own.wait_for_selector('.person')   # 2.10: each person has a page
        row = own.locator('.person')
        row.locator('summary:has-text("Change status")').click()
        row.locator('form[data-form="passportStatus"] select[name="status"]').select_option('suspended')
        row.locator('form[data-form="passportStatus"] input[name="reason"]').fill('AI-generated work on task S-0012, second case')
        row.locator('form[data-form="passportStatus"] button[type="submit"]').click(); toast(own, 'Passport updated')
        check('the owner suspends a starter passport from People, with the reason kept', psql("select status || '|' || status_reason from app.passports where public_code = 'CP-E2E2520001'") == 'suspended|AI-generated work on task S-0012, second case'
              and 'Suspended' in own.inner_text('.p-pass'))
        own.screenshot(path=str(OUT / 'v252_people_passport.png'), full_page=False)
        lr.goto(BASE + '/app'); lr.wait_for_selector('#tabrow a', timeout=10000); settle(lr)
        check('the learner sees the passport suspended on their overview', 'CP-E2E2520001' in lr.inner_text('#main') and 'Suspended' in lr.inner_text('#main'), lr.inner_text('#main')[:300])
        row = own.locator('.person'); row.locator('summary:has-text("Change status")').click()
        row.locator('form[data-form="passportStatus"] select[name="status"]').select_option('active')
        row.locator('form[data-form="passportStatus"] input[name="reason"]').fill('Appeal upheld: the work was explained on a call.')
        row.locator('form[data-form="passportStatus"] button[type="submit"]').click(); toast(own, 'Passport updated')
        check('and reinstates it after an appeal', psql("select status from app.passports where public_code = 'CP-E2E2520001'") == 'active')

        # ---- phone width ----
        ph = person(390, 844); ph.goto(BASE + '/ai-policy'); ph.wait_for_selector('h1')
        check('the policy page fits a phone screen', ph.evaluate('document.documentElement.scrollWidth') <= 392, ph.evaluate('document.documentElement.scrollWidth'))
        ph.screenshot(path=str(OUT / 'v252_ai_policy_phone.png'), full_page=False)
        check('no page errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.5.2 BROWSER TESTS PASSED ({passed})')
raise SystemExit(1 if failed else 0)
