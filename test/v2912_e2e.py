# Cupel 2.9.12: staying signed in. Netlify Identity's renewals work once, so two renewals at the same moment used to sign the person out (the
# second is refused), and so did a renewal lost to the network. In Chrome, with the page's clock moved forward an hour at a time:
# 1. the chat's poll and the minute-by-minute counts renew at the same moment: one renewal, still signed in;
# 2. the sign-in service fails once (503): still signed in, renewed on the next try;
# 3. the server stops taking the access token (401): renewed and the request made again, still signed in;
# 4. the renewal is refused for real (revoked): signed out, to the sign-in page;
# 5. two tabs renew at the same moment: one renewal wins, the other tab takes its session; both stay signed in;
# 6. signing out in one tab signs the other out; signing in in one tab signs the other in.
# Run: python3 test/v2912_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 8814; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e2912'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT,
                       env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(120):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:600]))
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
def idp(q=''): return json.load(urllib.request.urlopen(BASE + '/__test/idp' + q))
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        def context():
            ctx = b.new_context(viewport={'width': 1280, 'height': 900}); ctx.clock.install()
            return ctx
        def page(ctx):
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('dialog', lambda d: d.accept())
            return pg
        def settle(pg): pg.wait_for_timeout(200); pg.wait_for_selector('#main .loading', state='detached', timeout=15000)
        def signup(pg, name, email):
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card'); pg.click('button[data-mode="signup"]')
            f = 'form[data-form="signup"] '
            pg.fill(f + 'input[name="name"]', name); pg.fill(f + 'input[name="email"]', email); pg.fill(f + 'input[name="password"]', PW)
            pg.click(f + 'button[type="submit"]'); pg.wait_for_selector('text=Check your email')
            pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)
        def signed_in(pg): return pg.locator('.auth-card').count() == 0 and pg.locator('#tabrow a').count() > 0 and pg.evaluate("!!localStorage.getItem('cupel.session')")
        def hour(ctx, pg, wait=2500):
            ctx.clock.fast_forward('59:30'); pg.wait_for_timeout(wait)   # the session is a minute from its end: the next request renews it

        # ===== one tab =====
        c1 = context(); a = page(c1)
        signup(a, 'Amina Otieno', 'amina@cupel.test')
        a.goto(BASE + '/app#chat'); a.wait_for_selector('#chatList', timeout=10000); settle(a)
        a.fill('#chatBody', 'Hello'); a.press('#chatBody', 'Enter'); a.wait_for_timeout(400)
        idp('?reset=1')
        hour(c1, a)
        s = idp()
        check('1. the chat\'s poll and the counts renew at the same moment: one renewal, still signed in', signed_in(a) and s['refreshes'] == 1 and s['refused'] == 0, s)
        idp('?reset=1&fail=1')
        hour(c1, a, 6000)
        s = idp()
        check('2. a renewal lost to the sign-in service (503) keeps the session, and the next try renews it', signed_in(a) and s['failed'] == 1 and s['refreshes'] >= 2 and s['refused'] == 0, s)
        a.wait_for_timeout(500); idp('?reset=1&expire=1'); a.wait_for_timeout(6000)
        s = idp()
        check('3. when the server stops taking the access token (401), it is renewed and the request made again', signed_in(a) and s['refreshes'] == 1 and s['refused'] == 0, s)
        check('...and the chat still works', 'Hello' in a.inner_text('#chatList'))
        idp('?reset=1&revoke=1&expire=1'); a.wait_for_timeout(9000)
        check('4. a renewal refused for real signs out, to the sign-in page', a.locator('.auth-card').count() == 1 and not a.evaluate("!!localStorage.getItem('cupel.session')"), idp())
        c1.close()

        # ===== two tabs =====
        c2 = context(); t1 = page(c2)
        signup(t1, 'Brian Kim', 'brian@cupel.test')
        t1.goto(BASE + '/app#chat'); t1.wait_for_selector('#chatList', timeout=10000); settle(t1)
        t2 = page(c2); t2.goto(BASE + '/app#support'); t2.wait_for_selector('#tabrow a', timeout=10000); settle(t2)
        check('a second tab opens signed in', signed_in(t2))
        idp('?reset=1')
        c2.clock.fast_forward('59:30'); t1.wait_for_timeout(5000)
        s = idp()
        check('5. two tabs renew at the same moment: whichever wins, the other takes its session; both stay signed in', signed_in(t1) and signed_in(t2), s)
        t2.wait_for_timeout(500)
        check('...and both tabs hold the same, newest session', t1.evaluate("localStorage.getItem('cupel.session')") == t2.evaluate("localStorage.getItem('cupel.session')"))
        t1.reload(); t1.wait_for_selector('#tabrow a', timeout=10000); settle(t1)
        check('...which still works after a reload', signed_in(t1))
        t1.click('button[data-act="signout"]'); t1.wait_for_selector('.auth-card', timeout=10000); t2.wait_for_timeout(1500)
        check('6. signing out in one tab signs the other out', t2.locator('.auth-card').count() == 1, t2.url)
        t2.fill('form[data-form="signin"] input[name="email"]', 'brian@cupel.test'); t2.fill('form[data-form="signin"] input[name="password"]', PW)
        t2.click('form[data-form="signin"] button[type="submit"]'); t2.wait_for_selector('#tabrow a', timeout=10000); t1.wait_for_timeout(1500)
        check('...and signing in in one tab signs the other in', t1.locator('#tabrow a').count() > 0, t1.url)
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.12 BROWSER TESTS PASSED ({passed})')
