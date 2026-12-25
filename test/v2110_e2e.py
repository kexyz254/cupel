# Cupel 2.11 in Chrome: the first-task guide (/first-task) and the places that lead to it. The figures follow the live rules, every link inside the
# guide goes somewhere, a phone needs no sideways scroll, and the Overview stops offering it once a first task is accepted. No browser errors.
# Run: python3 test/v2110_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8825; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e2110'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT, env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_LEAD_EMAIL': 'admin@cupel.test'}, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
for _ in range(120):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:900]))
def psql(q): return subprocess.run(['psql', '-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-Atc', q], capture_output=True, text=True, check=True).stdout.strip()
def last_link(to, kind): return BASE + [e for e in json.load(urllib.request.urlopen(BASE + '/__test/emails')) if e['to'] == to and e['type'] == kind][-1]['link']
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        def person(w=1280, h=900):
            pg = b.new_context(viewport={'width': w, 'height': h}).new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text and 'Failed to load resource' not in m.text else None)
            return pg
        def settle(pg): pg.wait_for_timeout(250); pg.wait_for_selector('#main .loading', state='detached', timeout=15000)
        def go(pg, h):
            if pg.url == BASE + '/app' + h: pg.reload()
            else: pg.goto(BASE + '/app' + h)
            pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)
        def signup(pg, name, email):
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card'); pg.click('button[data-mode="signup"]'); f = 'form[data-form="signup"] '
            pg.fill(f + 'input[name="name"]', name); pg.fill(f + 'input[name="email"]', email); pg.fill(f + 'input[name="password"]', PW)
            pg.click(f + 'button[type="submit"]'); pg.wait_for_selector('text=Check your email'); pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)
        wide = lambda pg: pg.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')

        # ---- the guide ----
        g = person(); g.goto(BASE + '/first-task'); g.wait_for_timeout(700); t = g.inner_text('main')
        check('the guide opens at /first-task for anyone', g.title() == 'Land your first task | Cupel' and g.inner_text('h1') == 'Land your first task')
        check('it shows both offers at the live rules', all(x in t for x in ['$100 per accepted task', '$80 per accepted task, plus $20 for every 3 accepted', 'Cupel makes 5 attempts', 'at least 8 times', 'at most 4']), t[1800:3200])
        check('eight steps, each with when to move on', g.locator('.path > li').count() == 8 and g.locator('.path .on').count() == 8)
        ids = g.evaluate("[...document.querySelectorAll('a[href^=\"#\"]')].filter(a=>!document.getElementById(a.getAttribute('href').slice(1))).map(a=>a.getAttribute('href'))")
        check('every link inside the page has its place', ids == [], ids)
        urls = g.evaluate("[...new Set([...document.querySelectorAll('a[href^=\"/\"]')].map(a=>a.getAttribute('href').split('#')[0]))]"); bad = []
        for u in urls:
            try: urllib.request.urlopen(BASE + u)
            except Exception as ex: bad.append((u, str(ex)))
        check('every page it links to opens (' + str(len(urls)) + ')', not bad and len(urls) >= 7, bad)
        g.screenshot(path=str(OUT / 'v2110_guide.png'), full_page=True); check('no sideways scroll on a computer', wide(g) <= 0, wide(g))
        psql("update app.task_settings set secure_pay_cents = 12550, intake_bonus_cents = 0"); g.reload(); g.wait_for_timeout(700); t = g.inner_text('main')
        check('a changed offer shows at once, and the bonus goes when it is off', '$125.50 per accepted task' in t and 'for every 3 accepted' not in t, t[1800:3200])
        psql("update app.task_settings set secure_pay_cents = 10000, intake_bonus_cents = 2000")
        m = person(390, 844); m.goto(BASE + '/first-task'); m.wait_for_timeout(700); m.screenshot(path=str(OUT / 'v2110_guide_phone.png'), full_page=True)
        check('a phone needs no sideways scroll', wide(m) <= 0, wide(m)); check('...and the tables name each answer', m.evaluate("getComputedStyle(document.querySelector('table.stack tbody td'),'::before').content") == '"Science"')
        for path in ['/intake', '/secure-systems']:
            g.goto(BASE + path); g.wait_for_timeout(400); check(path + ' leads newcomers to it', g.locator('main a[href="/first-task"]').count() == 1)

        # ---- the ways to it, signed in ----
        ex = person(); signup(ex, 'Amina Expert', 'amina@cupel.test'); go(ex, '#overview')
        check('a new expert\'s Overview starts with it', ex.locator('[data-home] > *').first.get_attribute('href') == '/first-task' and ex.locator('.home-tile').count() == 6); ex.screenshot(path=str(OUT / 'v2110_overview.png'))
        for h in ['#intake', '#secure']:
            go(ex, h); check(h + ' offers it beside the guide, and before an idea is sent', ex.locator('.ti-hero a[href="/first-task"]').count() == 1 and ex.locator('#idea a[href="/first-task#easy"]').count() == 1); ex.screenshot(path=str(OUT / ('v2110_' + h[1:] + '.png')))
        go(ex, '#support'); check('Support points to it', ex.locator('.chat-head a[href="/first-task"]').count() == 1); ex.screenshot(path=str(OUT / 'v2110_support.png'))
        with ex.context.expect_page() as np: ex.click('.chat-head a[href="/first-task"]')
        np.value.wait_for_load_state(); check('it opens beside the workspace', np.value.url == BASE + '/first-task')
        ph = person(390, 844); ph.context.add_cookies(ex.context.cookies()); st = ex.evaluate('JSON.stringify(localStorage)')
        ph.goto(BASE + '/first-task'); ph.evaluate('s=>{for(const [k,v] of Object.entries(JSON.parse(s)))localStorage.setItem(k,v)}', st); go(ph, '#overview'); ph.screenshot(path=str(OUT / 'v2110_overview_phone.png')); check('the Overview fits a phone', wide(ph) <= 0, wide(ph))
        uid = psql("select id from app.profiles where email = 'amina@cupel.test'"); psql(f"insert into app.intake_tasks (contributor_id, domain, status) values ('{uid}', 'Physics', 'accepted')")
        go(ex, '#overview'); check('after a first accepted task the Overview no longer offers it', ex.locator('.home-first').count() == 0 and ex.locator('.home-tile').count() == 6)
        ad = person(); signup(ad, 'Peter Owner', 'admin@cupel.test'); go(ad, '#overview'); check('the owner\'s Overview stays as it was', ad.locator('.home-first').count() == 0 and ad.locator('.home-tile').count() == 8)
        check('no browser errors', not errors, errors[:5]); b.close()
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.11 BROWSER TESTS PASSED ({passed})'); sys.exit(1 if failed else 0)
