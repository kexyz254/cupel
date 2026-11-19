# Cupel 2.9.2 end to end in Chrome, with the stand-in reviewers (Claude and DeepSeek).
# An expert uploads a bundle; DeepSeek objects, so it comes back with DeepSeek's feedback and both reviews shown, and none of the notes meant
# for Cupel. Cupel's Admin -> Frontier tasks shows both reviews, DeepSeek's notes and what was never sent to DeepSeek, and switches the
# second review off and on. The public /frontier page and the AI policy say who reads what. Fits a phone; no browser errors.
# Run: python3 test/v292_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8805; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e292'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT,
                       env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_FAKE_FRONTIER': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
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
TMP = pathlib.Path('/tmp/cupel_v292'); TMP.mkdir(exist_ok=True)
errors = []
try:
    (TMP / 'good.zip').write_bytes(urllib.request.urlopen(BASE + '/frontier-bundle-template.zip').read())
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
        def signup(pg, name, email):
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card'); pg.click('button[data-mode="signup"]')
            f = 'form[data-form="signup"] '
            pg.fill(f + 'input[name="name"]', name); pg.fill(f + 'input[name="email"]', email); pg.fill(f + 'input[name="password"]', PW)
            pg.click(f + 'button[type="submit"]'); pg.wait_for_selector('text=Check your email')
            pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)

        # ===== the public pages =====
        site = person()
        site.goto(BASE + '/frontier'); site.wait_for_selector('h1')
        t = site.inner_text('main')
        check('the public page says Claude reads the whole bundle and DeepSeek only what the agent sees', 'Expert review by Claude and DeepSeek.' in t and 'never receives the hidden tests, the solution or the authoring evidence' in t, t[:200])
        site.goto(BASE + '/ai-policy.html'); site.wait_for_selector('h1')
        t = site.inner_text('main')
        check('the AI policy lists frontier bundles and what DeepSeek reads of them', 'frontier task bundles' in t and 'never the hidden tests, the solution or the authoring evidence' in t, t[:200])

        # ===== the expert =====
        ex = person()
        signup(ex, 'Amina Author', 'amina@cupel.test')
        go(ex, '#frontier')
        check('the expert is told who reviews what', 'DeepSeek reviews what the agent sees' in ex.inner_text('#main .head'))
        f = '#fUpload '
        ex.set_input_files(f + 'input[name=zip]', str(TMP / 'good.zip')); ex.fill(f + 'input[name=title]', 'Exact ledger sums DSOBJECT')
        ex.select_option(f + 'select[name=domain]', 'software')
        for cb in ex.locator(f + 'fieldset input[type=checkbox]').all(): cb.check()
        ex.check(f + 'input[name=ai_used][value=no]')
        ex.click(f + 'button.btn'); ex.wait_for_selector('#main h2:has-text("Your tasks")', timeout=10000); settle(ex)
        go(ex, '#frontier')
        slip = ex.locator('#main .slip').first; t = slip.inner_text()
        check('DeepSeek\'s objection sends the bundle back, with both reviews and DeepSeek\'s feedback', 'Sent back: changes needed' in t and "Claude's review" in t and "DeepSeek's review" in t
              and 'DeepSeek objected, so the bundle came back.' in t and 'State the units of every input field' in t and 'Claude passed the bundle' in t, t[:900])
        check('the author sees no notes meant for Cupel and no list of what was held back', 'stand-in DeepSeek notes' not in t and 'stand-in notes for Cupel' not in t and 'Never sent to DeepSeek' not in t)
        ex.screenshot(path=str(OUT / 'v292_author_two_reviews.png'), full_page=False)

        # ===== Cupel =====
        ad = person()
        signup(ad, 'Peter Owner', 'admin@cupel.test')
        go(ad, '#admin/frontier')
        t = ad.inner_text('#main')
        check('Admin shows both reviews, DeepSeek\'s notes and that tests/, solution/ and authoring/ were never sent to DeepSeek',
              "DeepSeek's review" in t and 'stand-in DeepSeek notes' in t and 'Never sent to DeepSeek: tests/ (5), solution/ (2), authoring/ (3)' in t and 'a bundle needs both to pass' in t, t[:900])
        check('both calls count toward the month\'s spending', psql("select count(*) from app.frontier_runs") == '2' and '$0.52 of $100.00' in t, t[t.find('This month'):][:120])
        ad.select_option('form[data-form="fSettings"] select[name=second]', '0'); ad.click('form[data-form="fSettings"] button.btn'); settle(ad)
        check('the second review switches off', psql('select frontier_second_review from app.task_settings') == 'f' and 'a bundle needs both to pass' not in ad.inner_text('#main .head'))
        ad.select_option('form[data-form="fSettings"] select[name=second]', '1'); ad.click('form[data-form="fSettings"] button.btn'); settle(ad)
        check('and on again', psql('select frontier_second_review from app.task_settings') == 't' and ad.eval_on_selector('form[data-form="fSettings"] select[name=second]', 'e => e.value') == '1')
        ad.screenshot(path=str(OUT / 'v292_admin_two_reviews.png'), full_page=False)

        # ===== on a phone =====
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [ex.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#frontier'); ph.reload(); ph.wait_for_selector('#tabrow a', timeout=10000); settle(ph)
        check('both reviews fit a phone', ph.evaluate('document.documentElement.scrollWidth') <= 392, ph.evaluate('document.documentElement.scrollWidth'))
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.2 BROWSER TESTS PASSED ({passed})')
