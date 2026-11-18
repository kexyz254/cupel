# Cupel 2.4 end to end in Chrome: starter tasks and the passport earned through reviewed work.
# A new account without a passport sees the free starter tasks and its progress, accepts the terms, does three starter
# tasks in Software Engineering (Cupel reviews each in the admin queue), earns a passport, and paid work in the field
# opens. The public passport check says how it was earned; the site shows the starter numbers; phone width; no errors.
# Run: python3 test/v24_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8794; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e24'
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
zips = {'S-0001': make_zip('/tmp/e24_1.zip', {'duration.py': 'def parse_duration(t):\n    return 0\n', 'test_duration.py': 'def test_a():\n    assert True\n', 'README.md': 'pytest\n'}),
        'S-0002': make_zip('/tmp/e24_2.zip', {'phone.py': 'def normalise(t):\n    return t\n', 'test_phone.py': 'def test_a():\n    assert True\n', 'README.md': 'pytest\n'}),
        'S-0003': make_zip('/tmp/e24_3.zip', {'stats.py': 'def median(xs):\n    return 0\n', 'test_median.py': 'def test_a():\n    assert True\n', 'README.md': 'The even case used the wrong index.\n'})}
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
        psql("update app.paid_tasks set status = 'open', published_at = now() where code = 'T-0001'")   # one paid calibration task in Software Engineering
        lr = person(); signup(lr, 'Lerato Learner', 'lerato@cupel.test')
        check('the overview points someone without a passport to free starter tasks', 'Start with free starter tasks' in lr.inner_text('#main'))
        go(lr, '#tasks')
        txt = lr.inner_text('#main')
        check('Expert work leads with the starter tasks and the two routes to a passport', 'Starter tasks: learn the standard, earn a passport' in txt and 'complete 3 free starter tasks' in txt and lr.locator('.taskcard.starter').count() == 9)
        check('progress shows 0 of 3 in each of the three fields', lr.locator('.sprog').count() == 3 and lr.locator('.sprog:has-text("0 of 3 accepted")').count() == 3)
        check('paid work is visible but locked, saying how to unlock it', 'complete the starter tasks in it, or pass an assessment' in lr.inner_text('.taskcard:not(.starter)'))
        lr.screenshot(path=str(OUT / 'v24_starter_pool.png'), full_page=True)
        lr.click('form[data-form="taskTerms"] input[name="agree"]'); lr.click('form[data-form="taskTerms"] button'); toast(lr, 'Terms accepted')

        def cycle(code, score):
            go(lr, '#tasks')
            lr.locator('.taskcard.starter:has-text("' + code + '") button[data-act="claimTask"]').click(); toast(lr, 'Task claimed')
            lr.set_input_files('form[data-form="submitTask"] input[type=file]', zips[code]); lr.click('form[data-form="submitTask"] button[value="check"]')
            lr.wait_for_selector('[data-submit]:not([hidden])', timeout=20000)
            lr.click('form[data-form="submitTask"] button[value="submit"]'); toast(lr, 'Submitted')
            go(own, '#admin/tasks')
            rv = own.locator('.slip:has(form[data-form="taskReview"])').first
            rv.locator('select[name="decision"]').select_option('accepted'); rv.locator('select[name="score"]').select_option(str(score))
            rv.locator('textarea[name="feedback"]').fill('Meets the requirements; tests could cover more invalid input.')
            rv.locator('button[type="submit"]').click(); toast(own, 'Decision recorded')
        go(lr, '#tasks'); lr.locator('.taskcard.starter:has-text("S-0001") button[data-act="claimTask"]').click(); toast(lr, 'Task claimed')
        slip = lr.locator('.slip:has(form[data-form="submitTask"])')
        check('the held starter task says it is free and allows 3 automatic readings', 'Starter task, free' in slip.inner_text() and 'of 3' in slip.inner_text())
        lr.set_input_files('form[data-form="submitTask"] input[type=file]', zips['S-0001']); lr.click('form[data-form="submitTask"] button[value="check"]')
        lr.wait_for_selector('[data-submit]:not([hidden])', timeout=20000); lr.click('form[data-form="submitTask"] button[value="submit"]'); toast(lr, 'Submitted')
        go(own, '#admin/tasks')
        rv = own.locator('.slip:has(form[data-form="taskReview"])').first
        check('Cupel\'s review shows it is a free starter task and the learner\'s progress', 'Starter task (free)' in rv.inner_text() and '0 of 3 qualifying' in rv.inner_text() and rv.locator('option:has-text("Accept (counts toward a passport)")').count() == 1)
        own.screenshot(path=str(OUT / 'v24_admin_starter_review.png'), full_page=False)
        rv.locator('select[name="decision"]').select_option('accepted'); rv.locator('select[name="score"]').select_option('4')
        rv.locator('textarea[name="feedback"]').fill('Correct; good README.'); rv.locator('button[type="submit"]').click(); toast(own, 'Decision recorded')
        go(lr, '#tasks')
        check('after one accepted task the learner sees 1 of 3', lr.locator('.sprog:has-text("Software Engineering"):has-text("1 of 3 accepted")').count() == 1)
        cycle('S-0002', 5); cycle('S-0003', 4)
        go(lr, '#tasks')
        code = psql("select public_code from app.passports p join app.profiles pr on pr.id = p.expert_id where pr.email = 'lerato@cupel.test'")
        check('three accepted starter tasks earn a passport, shown in the progress', code.startswith('CP-') and lr.locator('.sprog:has-text("Passport")').count() == 1 and code in lr.inner_text('.sprog:has-text("Software Engineering")'))
        pc = lr.locator('.taskcard:not(.starter):has-text("T-0001")')
        check('paid work in Software Engineering is now open to the learner', pc.locator('button[data-act="claimTask"]').count() == 1)
        lr.screenshot(path=str(OUT / 'v24_passport_earned.png'), full_page=True)
        vis = person(); vis.goto(BASE + '/verify/' + code); vis.wait_for_selector('.passport')
        check('the public passport check says it was earned through 3 reviewed starter tasks', 'Earned through reviewed work: 3 starter tasks' in vis.inner_text('.passport') and 'average score 4.33' in vis.inner_text('.passport'))
        site = person(); site.goto(BASE + '/'); site.wait_for_timeout(800)
        check('the site\'s expert work section offers free starter tasks', '9 free, in 3 fields' in site.inner_text('#ws-starter') and site.locator('#expertwork a:has-text("Start a free starter task")').count() == 1)
        phone = person(390, 844); phone.goto(BASE + '/app'); phone.wait_for_selector('form[data-form="signin"]')
        phone.fill('form[data-form="signin"] input[name="email"]', 'lerato@cupel.test'); phone.fill('form[data-form="signin"] input[name="password"]', PW)
        phone.click('form[data-form="signin"] button[type="submit"]'); phone.wait_for_selector('#tabrow a', timeout=10000)
        phone.goto(BASE + '/app#tasks'); phone.wait_for_selector('#tabrow a'); settle(phone)
        check('no sideways scrolling on Expert work at phone width', phone.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
        b.close()
finally:
    srv.terminate()
check('no script errors anywhere', not errors, errors[:5])
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.4 BROWSER TESTS PASSED ({passed})')
