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
zips = {'S-0010': make_zip('/tmp/e24_1.zip', {'sla.py': 'def deadline(a, m):\n    return a\n', 'test_sla.py': 'def test_a():\n    assert True\n', 'answers.txt': 'x\n', 'README.md': 'pytest\n'}),
        'S-0011': make_zip('/tmp/e24_2.zip', {'resolver.py': 'def max_satisfying(v, r):\n    return None\n', 'test_resolver.py': 'def test_a():\n    assert True\n', 'answers.txt': 'none\n', 'README.md': 'pytest\n'}),
        'S-0012': make_zip('/tmp/e24_3.zip', {'sheet.py': 'def evaluate(cells):\n    # TODO: precedence\n    return {}\n', 'test_sheet.py': 'def test_a():\n    assert True\n', 'answers.txt': 'A1=10\n', 'README.md': 'The parser is not finished.\n'})}
zips['S-0011'] = make_zip('/tmp/e24_2.zip', {'resolver.py': 'def max_satisfying(v, r):\n    return None\n', 'test_resolver.py': 'def test_a():\n    assert True\n', 'answers.txt': 'none\n', 'README.md': 'pytest\n', 'unsure_cases.md': 'Ranges I was not sure about.\n'})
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
        psql("update app.paid_tasks set status = 'open', published_at = now() where code = 'C-0001'; update app.task_settings set monthly_budget_cents = 100000")   # one paid calibration task in Software Engineering ($150 since 2.6.2, so a $1,000 budget)
        lr = person(); signup(lr, 'Lerato Learner', 'lerato@cupel.test')
        check('the overview points someone without a passport to free starter tasks', 'free starter tasks' in lr.inner_text('#main'))
        go(lr, '#tasks')
        txt = lr.inner_text('#main')
        check('Expert work leads with the starter tasks and the two routes to a passport', 'Starter tasks: learn the standard, earn a passport' in txt and 'complete 3 free starter tasks' in txt and lr.locator('.taskcard.starter').count() == 12)
        check('progress shows 0 of 3 in each of the five fields, and says where a field has fewer than 3 tasks so far', lr.locator('.sprog').count() == 5 and lr.locator('.sprog:has-text("0 of 3 accepted")').count() == 5
              and lr.locator('.sprog:has-text("1 starter task open in this field so far")').count() == 2)
        check('paid work is visible but locked, saying how to unlock it', 'complete the starter tasks in it, or pass an assessment' in lr.inner_text('.taskcard:not(.starter)'))
        lr.screenshot(path=str(OUT / 'v24_starter_pool.png'), full_page=True)
        lr.click('form[data-form="taskTerms"] input[name="agree"]'); lr.click('form[data-form="taskTerms"] button'); toast(lr, 'Terms accepted')

        def cycle(code, score):
            go(lr, '#tasks')
            lr.locator('.taskcard.starter:has-text("' + code + '") button[data-act="claimTask"]').click(); toast(lr, 'Task claimed')
            lr.click('form[data-form="submitTask"] button[data-handin="zip"]')   # the zip route still works for starter tasks
            lr.set_input_files('form[data-form="submitTask"] input[type=file]', zips[code]); lr.click('form[data-form="submitTask"] button[value="check"]')
            lr.wait_for_selector('[data-submit]:not([disabled])', timeout=20000)
            lr.click('form[data-form="submitTask"] button[value="submit"]'); toast(lr, 'Submitted')
            go(own, '#admin/tasks')
            rv = own.locator('.slip:has(form[data-form="taskReview"])').first
            rv.locator('select[name="decision"]').select_option('accepted'); rv.locator('select[name="score"]').select_option(str(score))
            rv.locator('textarea[name="feedback"]').fill('Meets the requirements; tests could cover more invalid input.')
            rv.locator('button[type="submit"]').click(); toast(own, 'Decision recorded')
        go(lr, '#tasks'); lr.locator('.taskcard.starter:has-text("S-0010") button[data-act="claimTask"]').click(); toast(lr, 'Task claimed')
        slip = lr.locator('.slip:has(form[data-form="submitTask"])')
        check('the held starter task says it is free and allows 3 automatic readings', 'Starter task, free' in slip.inner_text() and 'of 3' in slip.inner_text())
        f = 'form[data-form="submitTask"] '
        sub_btn = lr.locator(f + 'button[data-submit]')
        check('Submit for review is on the page from the start, locked until the full check passes', sub_btn.is_visible() and sub_btn.is_disabled() and lr.locator(f + '[data-hint]').is_visible())
        check('a starter task can be typed or pasted: one box per file the task asks for, no zip needed', lr.locator(f + 'button[data-handin="text"][aria-pressed="true"]').count() == 1 and [lr.locator(f + 'textarea[name^="tf:"]').nth(i).get_attribute('name') for i in range(lr.locator(f + 'textarea[name^="tf:"]').count())] == ['tf:sla.py', 'tf:test_sla.py', 'tf:answers.txt', 'tf:README.md'] and not lr.locator(f + 'input[type=file]').is_visible())
        lr.fill(f + 'textarea[name="tf:sla.py"]', 'from datetime import datetime\n\ndef deadline(opened_at, minutes):\n    return datetime.fromisoformat(opened_at).isoformat()\n')
        lr.fill(f + 'textarea[name="tf:test_sla.py"]', 'from sla import deadline\n\ndef test_mix():\n    assert deadline("2026-11-16T09:00:00+03:00", 0)\n')
        lr.fill(f + 'textarea[name="tf:answers.txt"]', '2026-12-14T08:30:00+03:00\n')
        go(lr, '#tasks')
        check('typed files are kept on this device if the page reloads', 'def deadline' in lr.input_value(f + 'textarea[name="tf:sla.py"]') and 'test_mix' in lr.input_value(f + 'textarea[name="tf:test_sla.py"]'))
        lr.fill(f + 'textarea[name="tf:README.md"]', 'Run: pytest\n')
        lr.screenshot(path=str(OUT / 'v241_typed_starter.png'), full_page=True)
        lr.click(f + 'button[value="check"]'); lr.wait_for_selector(f + '[data-submit]:not([disabled])', timeout=20000)
        check('after the full check passes, Submit unlocks and the hint goes', sub_btn.is_enabled() and not lr.locator(f + '[data-hint]').is_visible())
        lr.fill(f + 'textarea[name="tf:README.md"]', 'Run: pytest -q\n')
        check('changing the work after the check locks Submit again', sub_btn.is_disabled())
        lr.click(f + 'button[value="check"]'); lr.wait_for_selector(f + '[data-submit]:not([disabled])', timeout=20000)
        lr.click(f + 'button[value="submit"]'); toast(lr, 'Submitted and reviewed: accepted, score 4 of 5')
        row = psql("select s.file_name || '|' || s.ai_status || '|' || (select string_agg(m->>'path', ',' order by m->>'path') from jsonb_array_elements(s.manifest) m) from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id where t.code = 'S-0010'")
        check('the typed answer arrives as a zip of the four files, matched to its automatic reading', row == 'answer.zip|done|README.md,answers.txt,sla.py,test_sla.py', row)
        done = lr.locator('.slip:has-text("Accepted, score 4 of 5")').first.inner_text()
        check('starter work is reviewed automatically at once: accepted with a score and feedback, no wait for Cupel', 'S-0010' in done and "Reviewed automatically by Cupel's checker" in done, done[:400])
        check('after one accepted task the learner sees 1 of 3', lr.locator('.sprog:has-text("Software Engineering"):has-text("1 of 3 accepted")').count() == 1)
        lr.screenshot(path=str(OUT / 'v241_auto_accepted.png'), full_page=True)
        # 2.5.3: an unsure first reading gets a second, stronger reading, which decides at once (no wait for Cupel)
        go(lr, '#tasks'); lr.locator('.taskcard.starter:has-text("S-0011") button[data-act="claimTask"]').click(); toast(lr, 'Task claimed')
        lr.click(f + 'button[data-handin="zip"]'); lr.set_input_files(f + 'input[type=file]', zips['S-0011']); lr.click(f + 'button[value="check"]')
        lr.wait_for_selector(f + '[data-submit]:not([disabled])', timeout=20000); lr.click(f + 'button[value="submit"]'); toast(lr, 'Submitted and reviewed: accepted, score 4 of 5')
        row = psql("select (s.ai_result ? 'first_reading')::text || '|' || s.auto_state from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id where t.code = 'S-0011'")
        check('2.5.3: when the first reading is unsure, a second, stronger reading decides at once instead of leaving it for Cupel', row == 'true|done', row)
        go(own, '#admin/tasks')
        check('nothing is left waiting for Cupel', own.locator('.slip:has(form[data-form="taskReview"])').count() == 0)
        auto = own.inner_text('#main')
        conds = ['Work reviewed automatically' in auto, 'Starter tasks: on' in auto, 'Paid calibration tasks (a second, stronger reading decides' in auto, 'S-0011' in auto, 'S-0010' in auto]
        check('Cupel sees every automatic decision, with the feedback the learner got', all(conds), [conds, auto[auto.find('Work reviewed automatically'):][:500]])
        own.screenshot(path=str(OUT / 'v24_admin_starter_review.png'), full_page=True)
        # work that misses a requirement is sent back with what to fix; the new version, typed, is accepted
        go(lr, '#tasks'); lr.locator('.taskcard.starter:has-text("S-0012") button[data-act="claimTask"]').click(); toast(lr, 'Task claimed')
        lr.click(f + 'button[data-handin="zip"]'); lr.set_input_files(f + 'input[type=file]', zips['S-0012']); lr.click(f + 'button[value="check"]')
        lr.wait_for_selector(f + '[data-submit]:not([disabled])', timeout=20000)
        lr.click(f + 'button[value="submit"]'); toast(lr, 'Submitted and reviewed: not accepted yet')
        back = lr.inner_text('#main')
        check('work that only partly meets a requirement is sent back at once with what to fix and 72 hours', 'R1 (partly met): Part of the work is still marked TODO.' in back and 'hand it in again within 72 hours' in back and lr.locator(f).count() == 1, back[:600])
        lr.fill(f + 'textarea[name="tf:sheet.py"]', 'def evaluate(cells):\n    return {k: v for k, v in cells.items()}\n')
        lr.fill(f + 'textarea[name="tf:test_sheet.py"]', 'from sheet import evaluate\n\ndef test_number():\n    assert evaluate({"A1": "10"}) == {"A1": "10"}\n')
        lr.fill(f + 'textarea[name="tf:answers.txt"]', 'A1=10\n')
        lr.fill(f + 'textarea[name="tf:README.md"]', 'The parser is finished and tested.\n')
        lr.click(f + 'button[value="check"]'); lr.wait_for_selector(f + '[data-submit]:not([disabled])', timeout=20000)
        lr.click(f + 'button[value="submit"]'); toast(lr, 'Submitted and reviewed: accepted, score 4 of 5')
        psql("insert into app.payout_details (user_id, mpesa, preferred) select id, '0712345678', 'mpesa' from app.profiles where email = 'lerato@cupel.test'")   # 2.8
        go(lr, '#tasks')
        code = psql("select public_code from app.passports p join app.profiles pr on pr.id = p.expert_id where pr.email = 'lerato@cupel.test'")
        check('three accepted starter tasks earn a passport, shown in the progress', code.startswith('CP-') and lr.locator('.sprog:has-text("earned")').count() == 1 and code in lr.inner_text('.sprog:has-text("Software Engineering")'))
        pc = lr.locator('.taskcard:not(.starter):has-text("C-0001")')
        check('paid work in Software Engineering is now open to the learner', pc.locator('button[data-act="claimTask"]').count() == 1)
        lr.screenshot(path=str(OUT / 'v24_passport_earned.png'), full_page=True)
        vis = person(); vis.goto(BASE + '/verify/' + code); vis.wait_for_selector('.passport')
        check('the public passport check says it was earned through 3 reviewed starter tasks', 'Earned through reviewed work: 3 starter tasks' in vis.inner_text('.passport') and 'average score 4' in vis.inner_text('.passport'))
        go(own, '#admin/tasks')
        ov = own.locator('form[data-form="overturnReview"]').first
        ov.locator('input[name="reason"]').fill('The tests do not cover an odd-length list, which R2 asks for.'); ov.locator('button[type="submit"]').click()
        toast(own, 'starter passport was revoked')
        vis.reload(); vis.wait_for_selector('.passport')
        check('Cupel can overturn an automatic acceptance: the passport that no longer qualifies is revoked publicly', 'revoked' in vis.inner_text('.passport').lower(), vis.inner_text('.passport')[:300])
        go(lr, '#tasks')
        check('the learner sees why, and paid work in the field closes again', 'Overturned on review by Cupel: The tests do not cover an odd-length list' in lr.inner_text('#main') and lr.locator('.taskcard:not(.starter):has-text("C-0001") button[data-act="claimTask"]').count() == 0)
        site = person(); site.goto(BASE + '/'); site.wait_for_timeout(800)
        check('the site\'s expert work section offers free starter tasks', '12 free, in 5 fields' in site.inner_text('#ws-starter') and site.locator('#expertwork a:has-text("Start a free starter task")').count() == 1)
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
