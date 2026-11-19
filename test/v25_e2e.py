# Cupel 2.5 end to end in Chrome: hard tasks with hidden solutions, Test with AI, retired prototypes and $10/hour calibration pay.
# The owner sees each task's hidden solution status, opens and edits a solution, and runs Test with AI (the local server stands in
# for the background function and the model); a learner sees the nine hard starter tasks and never the solution; phone width; no errors.
# Run: python3 test/v25_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8795; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e25'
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

        own = person(); signup(own, 'Peter Owner', 'admin@cupel.test')
        go(own, '#admin/tasks')
        main = own.inner_text('#main')
        s10 = own.locator('.slip:has(h3:has-text("S-0010"))').first
        check('each current task shows that it has a hidden solution, and can be tested against AI',
              'Hidden solution: yes' in s10.inner_text() and s10.locator('button[data-act="aiTest"]').count() == 1 and s10.locator('button[data-act="loadSolution"]').count() == 1, s10.inner_text()[:300])
        check('the solution text itself is not on the page until the owner opens it', 'Common wrong answers' not in main and 'Reference implementation' not in main)
        check('the prototypes are grouped as retired, without Reopen', own.locator('summary:has-text("Retired prototype tasks (19)")').count() == 1 and
              own.locator('details:has(summary:has-text("Retired prototype tasks")) button[data-status="open"]').count() == 0)
        c1 = own.locator('.slip:has(h3:has-text("C-0001"))').first
        check('since 2.6.2 the paid calibration drafts pay by level: $150.00 for three Advanced hours at $50', '$150.00' in c1.inner_text() and 'Draft' in c1.inner_text(), c1.inner_text()[:200])
        s10.locator('button[data-act="loadSolution"]').click()
        own.wait_for_selector('#main form[data-form="saveSolution"] textarea[name="solution"]')
        sol = own.input_value('form[data-form="saveSolution"] textarea[name="solution"]')
        check('the owner opens the hidden solution with its exact answers', sol.startswith('HIDDEN SOLUTION, S-0010') and '2026-12-14T08:30:00+03:00' in sol and '2027-01-07T17:00:00+03:00' in own.input_value('form[data-form="saveSolution"] textarea[name="keys"]'))
        own.screenshot(path=str(OUT / 'v25_hidden_solution.png'), full_page=False)
        own.fill('form[data-form="saveSolution"] textarea[name="solution"]', sol + '\nOwner note: accept a README with either pytest or python -m pytest.')
        own.click('form[data-form="saveSolution"] button[type="submit"]'); toast(own, 'Hidden solution saved')
        check('the owner edits and saves it', 'Owner note: accept a README' in psql("select solution from app.task_solutions s join app.paid_tasks t on t.id = s.task_id where t.code = 'S-0010'"))
        s10 = own.locator('.slip:has(h3:has-text("S-0010"))').first
        s10.locator('button[data-act="aiTest"]').click(); toast(own, 'Test with AI started')
        for _ in range(40):
            if psql("select count(*) from app.task_ai_tests x join app.paid_tasks t on t.id = x.task_id where t.code = 'S-0010' and x.status = 'done'") == '1': break
            time.sleep(0.25)
        go(own, '#admin/tasks')
        s10 = own.locator('.slip:has(h3:has-text("S-0010"))').first
        check('the test runs in the background and the board shows the result', 'AI tests: 0 of 1 solved by AI' in s10.inner_text() and 'AI failed: its work was sent back' in s10.inner_text(), s10.inner_text()[-400:])
        s10.locator('button[data-act="loadSolution"]').click(); own.wait_for_selector('#main form[data-form="saveSolution"]')
        det = own.locator('details:has(summary:has-text("What the AI handed in (4 files)"))')
        check('the owner can read what the AI handed in and the reading against the hidden solution', det.count() == 1 and own.locator('summary:has-text("The reading of the AI")').count() == 1)
        det.locator('summary').click(); own.locator('summary:has-text("The reading of the AI")').click()
        check('the reading shows which requirement the AI missed', 'Part of the work is still marked TODO.' in own.inner_text('#main'))
        own.screenshot(path=str(OUT / 'v25_ai_test.png'), full_page=False)

        lr = person(); signup(lr, 'Lerato Learner', 'lerato@cupel.test')
        go(lr, '#tasks')
        txt = lr.inner_text('#main')
        check('a learner sees the twelve hard starter tasks (nine from 2.5, three frontier), none of the prototypes', lr.locator('.taskcard.starter').count() == 12 and 'Business-hours SLA deadlines' in txt and 'Parse durations like 1h30m' not in txt)
        lr.locator('.taskcard.starter:has-text("S-0010") summary:has-text("Read the full task")').first.click()
        txt = lr.inner_text('#main')
        check('the full task is there, but never the hidden solution or its answers', 'Challenge inputs' in txt and 'HIDDEN SOLUTION' not in txt and '2026-12-14T08:30:00+03:00' not in txt and 'Owner note' not in txt)
        lr.screenshot(path=str(OUT / 'v25_learner_pool.png'), full_page=False)
        phone = person(390, 844)
        phone.goto(BASE + '/app'); phone.wait_for_selector('.auth-card')
        phone.fill('form[data-form="signin"] input[name="email"]', 'admin@cupel.test'); phone.fill('form[data-form="signin"] input[name="password"]', PW)
        phone.click('form[data-form="signin"] button[type="submit"]'); phone.wait_for_selector('#tabrow a', timeout=10000)
        phone.goto(BASE + '/app#admin/tasks'); phone.wait_for_selector('#tabrow a'); settle(phone)
        phone.locator('.slip:has(h3:has-text("S-0011")) button[data-act="loadSolution"]').first.click(); phone.wait_for_selector('form[data-form="saveSolution"]')
        check('no sideways scrolling on the owner\'s task board with a solution open, at phone width', phone.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
        b.close()
finally:
    srv.terminate()
check('no script errors anywhere', not errors, errors[:5])
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.5 BROWSER TESTS PASSED ({passed})')
