# Cupel 2.6.2 end to end in Chrome: the getting-started guide. A new person sees the welcome guide with four steps and the role
# finder; picking what they know best suggests matching assessments (best fit first) and free starter tasks in that field; a
# suggestion opens its preflight; the choice is remembered; hiding the guide brings back the usual to-do items; Assessments keeps the
# finder; the Lead never sees the guide; it fits a phone. Expert pay of $25 to $70 an hour: the owner's form prices a task by level and
# minutes; the board warns when a task pays more than the month's budget left; workers see the hourly rate on the card, the hero, the
# terms and the site; no errors.
# Run: python3 test/v262_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8799; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e262'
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
        def toast(pg, t): pg.wait_for_selector('#toast:has-text("' + t + '")', timeout=30000); settle(pg)
        def signup(pg, name, email):
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card'); pg.click('button[data-mode="signup"]')
            pg.fill('form[data-form="signup"] input[name="name"]', name); pg.fill('form[data-form="signup"] input[name="email"]', email); pg.fill('form[data-form="signup"] input[name="password"]', PW)
            pg.click('form[data-form="signup"] button[type="submit"]'); pg.wait_for_selector('text=Check your email')
            pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)

        own = person(); signup(own, 'Peter Owner', 'admin@cupel.test')
        check('the Lead never sees the guide', own.locator('[data-guide]').count() == 0)
        nu = person(); signup(nu, 'Njeri New', 'njeri@cupel.test')
        g = nu.locator('[data-guide]')
        check('a new person sees the welcome guide with four steps and the role finder',
              g.count() == 1 and g.locator('.gsteps li').count() == 4 and g.locator('.bgchip').count() == 11 and 'Get verified' not in nu.inner_text('#main'))
        nu.screenshot(path=str(OUT / 'v262_guide.png'), full_page=True)
        nu.click('.bgchip[data-bg="software"]'); nu.wait_for_selector('.rolepick')
        picks = nu.locator('.rolepick')
        check('software engineering suggests the coding task author first, then related roles (the frontier author last)',
              picks.count() == 4 and 'Frontier agent-task author' in picks.nth(3).inner_text() and 'Verifiable coding task author' in picks.nth(0).inner_text() and 'Best fit' in picks.nth(0).inner_text() and 'Defensive security' in picks.nth(1).inner_text(), [picks.nth(i).inner_text()[:60] for i in range(picks.count())])
        check('it points to free starter tasks in that field', 'free starter tasks in Software Engineering and Programming' in nu.inner_text('[data-finder]'), nu.inner_text('[data-finder]')[-300:])
        check('the picked area is marked', nu.locator('.bgchip.on').count() == 1 and nu.get_attribute('.bgchip.on', 'aria-pressed') == 'true')
        nu.screenshot(path=str(OUT / 'v262_finder.png'), full_page=True)
        nu.locator('.rolepick a').first.click(); settle(nu)
        check('a suggestion opens its preflight', 'Verifiable coding task author' in nu.inner_text('#main') and nu.locator('[data-act="pfNext"]').count() == 1)
        go(nu, '#overview')
        check('the choice is remembered', nu.locator('.bgchip.on[data-bg="software"]').count() == 1 and nu.locator('.rolepick').count() == 4)
        nu.click('.bgchip[data-bg="general"]'); nu.wait_for_selector('.rolepick')
        check('no specialist field suggests the generalist roles', 'Generalist AI trainer' in nu.locator('.rolepick').nth(0).inner_text())
        go(nu, '#expert')
        check('Assessments keeps the role finder above the full list', nu.locator('[data-finder]').count() == 1 and nu.locator('a.btn:text-is("Start")').count() >= 12)
        go(nu, '#overview')
        nu.click('[data-act="hideGuide"]'); toast(nu, 'Guide hidden')
        check('hiding the guide brings back the usual to-do items', nu.locator('[data-guide]').count() == 0 and 'Get verified' in nu.inner_text('#main'))
        ph = person(390, 844)
        signup(ph, 'Otieno Phone', 'otieno@cupel.test')
        ph.click('.bgchip[data-bg="health"]'); ph.wait_for_selector('.rolepick')
        wide = ph.evaluate('document.documentElement.scrollWidth')
        check('the guide fits a phone without sideways scrolling', wide <= 392, wide)
        ph.screenshot(path=str(OUT / 'v262_phone.png'), full_page=True)
        # ===== 2.6.2 rates =====
        go(own, '#admin/tasks')
        own.click('summary:has-text("Write a new task")')
        f = 'details[open] > .slip form[data-form="saveTask"] '
        own.select_option(f + 'select[name="domain_id"]', 'software-engineering')
        own.fill(f + 'input[name="title"]', 'Audit a payments reconciliation'); own.fill(f + 'input[name="summary"]', 'Find every error in a month of reconciled payments.')
        own.fill(f + 'textarea[name="instructions"]', 'Read the reconciliation in the starter file and list every error with its evidence and fix.')
        own.fill(f + 'textarea[name="requirements"]', 'findings.md lists every error with evidence\nEach fix is exact')
        own.fill(f + 'textarea[name="deliverable"]', 'A zip with findings.md'); own.fill(f + 'textarea[name="files"]', 'findings.md')
        own.fill(f + 'textarea[name="rubric"]', 'Errors are real | 60\nFixes are exact | 40')
        own.select_option(f + 'select[name="level"]', 'expert'); own.fill(f + 'input[name="minutes"]', '360'); own.fill(f + 'input[name="hours"]', '72')
        check('the form prices an expert task at $70 an hour by default', own.inner_text(f + '[data-paypreview]') == 'Pays $420: $70 an hour for 6 hours.' and own.get_attribute(f + 'input[name="rate"]', 'placeholder') == '70 for this level', own.inner_text(f + '[data-paypreview]'))
        own.fill(f + 'input[name="rate"]', '20')
        check('a rate below $25 is flagged before saving', 'The hourly rate is $25 to $70.' in own.inner_text(f + '[data-paypreview]'))
        own.fill(f + 'input[name="rate"]', '')
        own.click(f + 'button[type="submit"]'); own.wait_for_selector('text=saved as a draft'); settle(own)
        own.locator('.slip:has-text("Audit a payments reconciliation") button[data-act="taskStatus"][data-status="open"]').click(); own.wait_for_selector('text=Task published'); settle(own)
        check('the board warns that the $420 task is over the month\'s budget left', 'pays more than the $100 left' in own.inner_text('#main') and '$420' in own.inner_text('#main .notice'), own.inner_text('#main')[:400])
        go(nu, '#tasks')
        card = nu.locator('.taskcard:has-text("Audit a payments reconciliation")')
        check('workers see the pay with its hourly rate and hours', '$420.00' in card.inner_text() and '$70 an hour, about 6 hours' in card.inner_text(), card.inner_text()[:300])
        check('the Expert work page says $25 to $70 an hour', '$25 to $70 an hour' in nu.inner_text('.hero-facts'))
        check('the task terms state the hourly rates', '$25 to $70 an hour by level' in nu.inner_text('#main') or '$25 to $70 an hour by level' in nu.evaluate('CupelKit.TASK_TERMS.map((x) => x[1]).join(" ")'))
        site = person(); site.goto(BASE + '/'); site.wait_for_selector('footer'); site.wait_for_timeout(800)
        check('the site shows $25 to $70 an hour for experts, and no more $10 an hour', '$25 to $70 an hour by level' in site.content() and '$25 to $70 an hour' in site.inner_text('#ws-pay') and '$10 an hour' not in site.content(), site.inner_text('#ws-pay') if site.locator('#ws-pay').count() else '')
        check('no page errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.6.2 BROWSER TESTS PASSED ({passed})')
raise SystemExit(1 if failed else 0)
