# Cupel 2.7 end to end in Chrome: Task Check at /check. The page lists the examples; an example opens its report (verdict, seven checks, a
# wrong answer that would still pass, findings with evidence and fixes, the audit offer) and is made once; a visitor's own item needs
# consent, goes through the background check and shows its report; the report's text is shown as text; a shared link reopens it; the
# visitor's free checks run out with a plain message; the site links to it; the owner sees counts and sets the limits; it fits a phone;
# the page's CSP allows only this site; no errors.
# Run: python3 test/v27_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8800; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e27'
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

        ck = person()
        ck.goto(BASE + '/check'); ck.wait_for_selector('.ex')
        check('the check page lists the four examples and the seven checks', ck.locator('.ex').count() == 4 and ck.locator('.dim').count() == 7, ck.locator('.ex').count())
        csp = ck.evaluate("fetch('/check').then(r => r.headers.get('content-security-policy'))")
        check('the page may talk only to this site', "connect-src 'self';" in csp and 'paypal' not in csp, csp[:200])
        ck.click('.ex[data-ex="median-tests"]'); ck.wait_for_selector('.report', timeout=20000)
        rep = ck.inner_text('.report')
        check('an example opens its report: verdict, seven checks, a wrong answer that passes, findings and the audit offer',
              'Fix first' in rep and ck.locator('.card-dims li').count() == 7 and ck.locator('.breaker pre').count() == 1 and ck.locator('.findings li').count() == 2 and 'Request an audit' in rep and '$750' in rep, rep[:400])
        check('the example item is shown with its report', ck.locator('details.item').count() == 1 and 'median' in ck.text_content('details.item'))
        check('text from the report is shown as text, never run', '<script>alert(1)</script>' in rep and ck.locator('.report script').count() == 0)
        check('the example\'s report is made once and reused', psql("select count(*) from app.task_checks where example = 'median-tests'") == '1')
        ck.screenshot(path=str(OUT / 'v27_example.png'), full_page=True)
        ck.click('[data-act="again"]'); ck.wait_for_selector('#ckForm:not([hidden])')
        ck.fill('textarea[name="statement"]', 'Implement median(nums) that returns the median of a list of integers, as a float.')
        ck.fill('textarea[name="tests"]', 'assert median([3, 1, 2]) == 2')
        ck.click('#ckGo')
        check('consent is asked for first', 'Tick the box' in ck.inner_text('#ckErr'))
        ck.check('input[name="consent"]'); ck.click('#ckGo')
        ck.wait_for_selector('.ck-wait'); waiting = ck.inner_text('.ck-wait')
        check('while it checks, the page says what is happening and how many free checks are left', 'Checking your item' in waiting and '2 free checks left today' in waiting, waiting)
        ck.wait_for_selector('.report', timeout=30000)
        url = ck.url; rid = url.split('#r=')[1]
        check('the visitor\'s own report appears, with a link to share', 'Fix first' in ck.inner_text('.report') and ck.locator('[data-act="link"]').count() == 1 and len(rid) == 36)
        check('what was pasted is deleted once checked', psql(f"select coalesce(input::text, 'gone') from app.task_checks where id = '{rid}'") == 'gone')
        other = person(); other.goto(BASE + '/check#r=' + rid); other.wait_for_selector('.report', timeout=15000)
        check('a shared link reopens the report', 'Fix first' in other.inner_text('.report'))
        for i in range(2):
            ck.click('[data-act="again"]'); ck.wait_for_selector('#ckForm:not([hidden])')
            ck.fill('textarea[name="statement"]', f'Grade a support reply out of 100 for item number {i} using the criteria below.'); ck.click('input[name="kind"][value="rubric"]', force=True); ck.click('#ckGo')
            ck.wait_for_selector('.report', timeout=30000)
        ck.click('[data-act="again"]'); ck.wait_for_selector('#ckForm:not([hidden])')
        ck.fill('textarea[name="statement"]', 'One more item to check, which should go over the free limit for today.'); ck.click('#ckGo')
        ck.wait_for_selector('#ckErr:not([hidden])')
        check('after three, the visitor is told plainly the free checks are used', 'free checks' in ck.inner_text('#ckErr'), ck.inner_text('#ckErr'))
        site = person(); site.goto(BASE + '/'); site.wait_for_selector('footer')
        check('the site links to the free check from the header and the audit offer', site.locator('header a[href="/check"]').count() == 1 and site.locator('#audit a[href="/check"]').count() == 1)
        own = person(); signup(own, 'Peter Owner', 'admin@cupel.test')
        go(own, '#admin/checks')
        adm = own.inner_text('#main')
        check('the owner sees Task Check counts (never content) and the limits', 'Checks, last 24 hours' in adm and '3 of 60' in adm and 'Implement median' not in adm, adm[:500])
        own.fill('form[data-form="checkCaps"] input[name="daily"]', '100'); own.click('form[data-form="checkCaps"] button[type="submit"]'); toast(own, 'Task Check limits saved')
        check('the owner sets the limits', psql('select check_daily_cap from app.task_settings') == '100')
        ph = person(390, 844); ph.goto(BASE + '/check'); ph.wait_for_selector('.ex')
        ph.click('.ex[data-ex="price-eval"]'); ph.wait_for_selector('.report', timeout=20000)
        wide = ph.evaluate('document.documentElement.scrollWidth')
        check('the page and a report fit a phone without sideways scrolling', wide <= 392, wide)
        ph.screenshot(path=str(OUT / 'v27_phone.png'), full_page=True)
        check('no page errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.7 BROWSER TESTS PASSED ({passed})')
raise SystemExit(1 if failed else 0)
