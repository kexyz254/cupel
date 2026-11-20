# Cupel 2.9.4 end to end in Chrome, with stand-in solvers and the stand-in reading.
# The owner sees the frontier difficulty test on Admin -> Expert work: the monthly budget, the models, the settings. They run the test on a
# starter task, which resists every round; open the attempts with the work and the grading; settle one by hand; run it on an easy task,
# which is solved in round 1; mark a task as needing the test, see it refused at publishing, then record a reason and publish it.
# The AI policy names the test. Fits a phone; no browser errors.
# Run: python3 test/v294_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8807; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e294'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT,
                       env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_FAKE_AI': '1', 'CUPEL_FAKE_DIFFICULTY': '1', 'CUPEL_GATE': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(120):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:500]))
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
        def signup(pg, name, email):
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card'); pg.click('button[data-mode="signup"]')
            f = 'form[data-form="signup"] '
            pg.fill(f + 'input[name="name"]', name); pg.fill(f + 'input[name="email"]', email); pg.fill(f + 'input[name="password"]', PW)
            pg.click(f + 'button[type="submit"]'); pg.wait_for_selector('text=Check your email')
            pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)
        def slip(pg, code): return pg.locator('.slip', has=pg.locator('h3 span.code', has_text=code)).first
        def wait_text(loc, text, ms=15000):
            end = time.time() + ms / 1000
            while time.time() < end:
                if text in loc.inner_text(): return True
                time.sleep(0.2)
            return False

        site = person()
        site.goto(BASE + '/ai-policy.html'); site.wait_for_selector('h1')
        t = site.inner_text('main')
        check('the AI policy says Claude and GPT attempt Cupel\'s own tasks, never with the solution or anyone\'s work', 'Testing Cupel\'s own tasks against the strongest models' in t and 'never the hidden solution' in t, t[-600:])

        ad = person()
        signup(ad, 'Peter Owner', 'admin@cupel.test')
        # 2.9.5 made the default plan a ladder run one at a time (test/v295_e2e.py checks it): this suite checks the 2.9.4 page with the 2.9.4 plan
        psql('''update app.task_settings set difficulty_parallel = 2, difficulty_models = '[{"provider": "anthropic", "model": "claude-fable-5-2"}, {"provider": "openai", "model": "gpt-6.2-astra"}]' ''')
        go(ad, '#admin/tasks')
        main = ad.inner_text('#main')
        check('Expert work shows the difficulty test: budget, cap, both models', 'Frontier difficulty test' in main and '$100.00' in main and 'claude-fable-5-2' in main and 'gpt-6.2-astra' in main, main[:300])
        s20 = slip(ad, 'S-0020')
        check('each testable task has the test, untested', 'Not tested yet.' in s20.inner_text() and s20.locator('button[data-act="diffRun"]').count() == 1)
        s20.locator('button[data-act="diffRun"]').click()
        s20 = slip(ad, 'S-0020')
        check('the test runs and the task resists: frontier-hard', wait_text(s20, 'Resisted: frontier-hard'), s20.inner_text()[-500:])
        check('the verdict says every attempt failed, with what it cost', 'Every attempt failed (6 of 6).' in s20.inner_text() and '$8.25' in s20.inner_text(), s20.inner_text()[-400:])
        s20.locator('button[data-act="diffShow"]').click()
        ad.wait_for_selector('#dt-' + psql("select id from app.paid_tasks where code = 'S-0020'") + ' .slip')
        box = s20.locator('[id^="dt-"]')
        txt = box.inner_text()
        check('the attempts: three rounds of Claude and GPT, each failed', txt.count('Failed') == 6 and 'Round 3: GPT gpt-6.2-astra' in txt and 'Round 1: Claude claude-fable-5-2' in txt, txt[:500])
        box.locator('details summary', has_text='What the model handed in').first.click()
        check('the owner reads what each model handed in and the grading against the hidden solution', 'Stand-in attempt by claude-fable-5-2 for S-0020' in box.inner_text() and box.locator('summary', has_text='Claude\'s grading against the hidden solution').count() == 6)
        ad.screenshot(path=str(OUT / 'v294-attempts.png'), full_page=False)
        f = box.locator('form[data-form="diffSettle"]').first
        f.locator('select[name="outcome"]').select_option('solved'); f.locator('input[name="note"]').fill('The stand-in answer matches the hidden case bank.')
        f.locator('button[type="submit"]').click(); settle(ad)
        s20 = slip(ad, 'S-0020')
        check('settling an attempt as solved changes the verdict', wait_text(s20, 'Solved by AI: not frontier-hard'), s20.inner_text()[-300:])

        # an easy task is solved in round 1, and the test stops there
        psql("update app.paid_tasks set title = title || ' EASY' where code = 'S-0021'")
        go(ad, '#admin/tasks')
        s21 = slip(ad, 'S-0021'); s21.locator('button[data-act="diffRun"]').click()
        s21 = slip(ad, 'S-0021')
        check('an easy task is solved in round 1 and the test ends there', wait_text(s21, 'Solved by AI: not frontier-hard') and 'solved it in round 1' in s21.inner_text() and
              psql("select count(*) from app.difficulty_runs r join app.difficulty_tests t on t.id = r.test_id join app.paid_tasks k on k.id = t.task_id where k.code = 'S-0021'") == '2', s21.inner_text()[-300:])

        # the gate
        c5 = slip(ad, 'C-0005')
        check('a paid draft already requires the test before it opens (2.9.5 marks paid drafts)', 'It must resist this test before it opens.' in c5.inner_text())
        c5.locator('button[data-act="taskStatus"][data-status="open"]').click()
        ad.wait_for_selector('#toast.bad')
        check('publishing it untested is refused with the reason', 'must resist the frontier difficulty test' in ad.inner_text('#toast'), ad.inner_text('#toast'))
        c5 = slip(ad, 'C-0005')
        c5.locator('form[data-form="diffOverride"] input[name="reason"]').fill('A pilot client asked for it before testing finished.')
        c5.locator('form[data-form="diffOverride"] button[type="submit"]').click(); settle(ad)
        c5 = slip(ad, 'C-0005')
        check('with a recorded reason, the task says so', 'Opens without the test, because: A pilot client asked for it' in c5.inner_text())
        c5.locator('button[data-act="taskStatus"][data-status="open"]').click(); settle(ad)
        check('and it publishes', psql("select status from app.paid_tasks where code = 'C-0005'") == 'open')

        # settings
        ad.locator('summary', has_text='Difficulty test settings').click()
        fm = ad.locator('form[data-form="diffSettings"]')
        fm.locator('select[name="attempts"]').select_option('1'); fm.locator('input[name="cap"]').fill('150')
        fm.locator('button[type="submit"]').click(); settle(ad)
        main = ad.inner_text('#main')
        check('the owner changes the attempts and the cap', 'up to 1 round' in main and '$150.00' in main and psql('select difficulty_attempts || \'|\' || difficulty_cap_cents from app.task_settings') == '1|15000')
        check('the latest tests are listed', ad.locator('summary', has_text='Latest tests (2)').count() == 1)

        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.wait_for_selector('.auth-card')
        f = 'form[data-form="signin"] '
        ph.fill(f + 'input[name="email"]', 'admin@cupel.test'); ph.fill(f + 'input[name="password"]', PW); ph.click(f + 'button[type="submit"]'); ph.wait_for_selector('#tabrow a', timeout=10000)
        go(ph, '#admin/tasks')
        check('the page fits a phone', ph.evaluate('document.documentElement.scrollWidth') <= 392, ph.evaluate('document.documentElement.scrollWidth'))
        check('no browser errors', not errors, errors[:5])
        b.close()
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.4 E2E TESTS PASSED ({passed})')
raise SystemExit(1 if failed else 0)
