# Cupel 2.9.15: the four-step submission form in Chrome. Secure systems: the kind of task, the property and the kind of system with their
# bars (a kind's bar follows the property), the task name, the zip in a drop zone. A form that differs from task.toml says what differs. The
# other kind of task opens Task intake at its form, laid out the same way. A returned task's new version starts from its last choices.
# Cupel changes the levels and the form follows. It fits a phone; no browser errors.
# Run: python3 test/v2915_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import hashlib, json, os, pathlib, re, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8815; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e2915'
TMP = pathlib.Path('/tmp/cupel_v2915_e2e')
subprocess.run(['node', 'test/lib/secure_fixture.mjs', str(TMP)], cwd=ROOT, check=True, capture_output=True)
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT,
                       env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_FAKE_SECURE_DS': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(120):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:700]))
def psql(q): return subprocess.run(['psql', '-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-Atc', q], capture_output=True, text=True, check=True).stdout.strip()
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
def track(loc): return [x.get_attribute('class') for x in loc.locator('ol.ti-track li').all()]
# the client's names, by hash only: no file of the repository spells them
BANNED = {'e00811bb53630e3bb65a55380e7bb6c427b8ef895015915d7711a9fb9c93660a', 'e26717241346a1b2003c005d8f46b5147f9bdcf3062b43010d99796436bc8586', '633928652af260e5e257c6c76ec279f8509ac6a5ee3ea0fb375ed9e338d13896'}
def names_client(text): return any(hashlib.sha256(w.encode()).hexdigest() in BANNED for w in re.findall(r'[a-z0-9]+', text.lower()))
errors = []
try:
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
        def upload(pg, path, task=None):
            f = 'form[data-form="secureUpload"]' + ('[data-task="' + task + '"] ' if task else ':not([data-task]) ')
            pg.check(f + 'input[name=domain][value=confinement]', force=True); pg.check(f + 'input[name=field][value=filesystems]', force=True); pg.fill(f + 'input[name=name]', 'tag-store')
            pg.set_input_files(f + 'input[name=zip]', str(path))
            for cb in pg.locator(f + 'fieldset input[type=checkbox]').all(): cb.check()
            pg.check(f + 'input[name=ai_used][value=no]')
            pg.click(f + 'button.btn'); pg.wait_for_timeout(1500); settle(pg)
        def slip_of(pg, code): return pg.locator('#main .slip').filter(has_text=code).first

        ad = person(); signup(ad, 'Peter Owner', 'admin@cupel.test'); go(ad, '#admin/secure')
        ad.set_input_files('form[data-form="ssKit"] input[name=zip]', str(TMP / 'kit.zip')); ad.click('form[data-form="ssKit"] button.btn'); ad.wait_for_timeout(1200); settle(ad)
        ex = person(); signup(ex, 'Amina Expert', 'amina@cupel.test'); go(ex, '#secure')
        f = 'form[data-form="secureUpload"]:not([data-task]) '
        tabs = ex.inner_text('#tabrow')
        check('the two tabs are named for their kinds of task', 'Science task intake' in tabs and 'Secure systems task intake' in tabs and 'secure systems task intake' in ex.inner_text('.ti-kicker').lower(), tabs)
        heads = [h.inner_text().replace('\n', ' ').strip() for h in ex.locator(f + '.sub-step h4').all()]
        check('four numbered steps: kind of task, domain and field, task name, bundle zip', heads == ['1 Kind of task', '2 Domain and field', '3 Task name', '4 Bundle zip'], heads)
        check('step 1: Secure systems chosen, Science tasks beside it with its own pay', '$100.00' in ex.inner_text(f + '.sub-card.on') and '$80.00' in ex.inner_text(f + 'button.sub-card') and '$20.00 bonus' in ex.inner_text(f + 'button.sub-card'))
        check('step 2: 8 properties with their bars, 9 kinds of system, none with a bar before a property is chosen', ex.locator(f + 'input[name=domain]').count() == 8 and ex.locator(f + '.sub-chip .need').count() == 8 and
              ex.locator(f + 'input[name=field]').count() == 9 and ex.locator(f + '[data-fieldneed] .need').count() == 0 and 'High need' in ex.locator(f + '.sub-chip').first.inner_text())
        ex.check(f + 'input[name=domain][value=availability]', force=True)
        check('choosing availability explains it and shows each kind\'s bar', 'cannot use up memory' in ex.inner_text(f + '[data-propnote]') and ex.locator(f + '[data-fieldneed] .need').count() == 9 and
              'Well stocked' in ex.inner_text(f + '[data-fieldneed=protocol-stacks]') and 'High need' in ex.inner_text(f + '[data-fieldneed=filesystems]'))
        ex.locator('#submit-task').screenshot(path=str(OUT / 'v2915_secure.png'))
        ex.check(f + 'input[name=field][value=storage-engines]', force=True); ex.fill(f + 'input[name=name]', 'tag-box')
        ex.set_input_files(f + 'input[name=zip]', str(TMP / 'task-1.zip'))
        check('the drop zone shows the file chosen', 'task-1.zip (8 KB)' in ex.inner_text(f + '.sub-drop'), ex.inner_text(f + '.sub-drop'))
        for cb in ex.locator(f + 'fieldset input[type=checkbox]').all(): cb.check()
        ex.check(f + 'input[name=ai_used][value=no]'); ex.click(f + 'button.btn'); ex.wait_for_timeout(1200)
        err = ex.inner_text(f + '.err')
        check('a form that differs from task.toml says all three', all(x in err for x in ['availability', 'storage-engines', '"tag-box"', '"tag-store"']), err)
        ex.check(f + 'input[name=domain][value=confinement]', force=True); ex.check(f + 'input[name=field][value=filesystems]', force=True); ex.fill(f + 'input[name=name]', 'tag-store')
        check('...and the choices can be put right without filling the form again', ex.locator(f + '[data-fieldneed] .need').count() == 0)
        ex.click(f + 'button.btn'); ex.wait_for_timeout(1500); settle(ex)
        check('the task is taken', slip_of(ex, 'SYS-0001').count() == 1 and psql("select status from app.secure_tasks") == 'in_review')
        upload(ex, TMP / 'task-changes.zip'); go(ex, '#secure')
        s2 = slip_of(ex, 'SYS-0002'); s2.locator('button[data-act="ssShowUpload"]').click()
        nf = s2.locator('form[data-form="secureUpload"]')
        check('a new version starts from the last choices, in three steps', nf.locator('input[name=domain]:checked').input_value() == 'confinement' and nf.locator('input[name=field]:checked').input_value() == 'filesystems' and
              nf.locator('input[name=name]').input_value() == 'tag-store' and nf.locator('.sub-step').count() == 3)
        ex.click(f + 'button.sub-card'); ex.wait_for_timeout(1200); settle(ex)
        g = 'form[data-form="intakeUpload"] '
        check('Science tasks opens Task intake at its form', ex.url.endswith('#intake') and ex.evaluate("Math.abs(document.getElementById('submit-task').getBoundingClientRect().top)") < 200, (ex.url, ex.evaluate("document.getElementById('submit-task').getBoundingClientRect().top")))
        heads = [h.inner_text().replace('\n', ' ').strip() for h in ex.locator(g + '.sub-step h4').all()]
        check('...laid out the same way, with its four domains', heads == ['1 Kind of task', '2 Domain', '3 Task name', '4 Bundle zip'] and ex.locator(g + 'input[name=domain]').count() == 4, heads)
        ex.locator('#submit-task').screenshot(path=str(OUT / 'v2915_intake.png'))
        go(ad, '#admin/secure'); ad.locator('summary:has-text("Where Cupel needs tasks")').click()
        ad.select_option('form[data-form="ssNeeds"] select[name="f.injection.filesystems"]', 'high'); ad.select_option('form[data-form="ssNeeds"] select[name="d.memory-safety"]', 'well')
        ad.screenshot(path=str(OUT / 'v2915_needs.png'))
        ad.click('form[data-form="ssNeeds"] button.btn'); ad.wait_for_timeout(1000); settle(ad)
        go(ex, '#secure'); ex.check(f + 'input[name=domain][value=injection]', force=True)
        check('Cupel changes the levels and the form follows', 'Well stocked' in ex.locator(f + '.sub-chip').first.inner_text() and 'High need' in ex.inner_text(f + '[data-fieldneed=filesystems]') and ex.locator(f + '[data-fieldneed] .need').count() == 1)
        for w in [760, 1024, 1366]:
            ad.set_viewport_size({'width': w, 'height': 800}); go(ad, '#overview')
            box = ad.locator('#tabrow a[href="#admin"]').bounding_box()
            m = ad.locator('#main').bounding_box(); ov = ad.locator('#tabrow a[href="#overview"]').bounding_box()
            check(f'2.9.16: the tabs run down the left at {w} px, Admin in sight, the page beside them', box['x'] < 30 and abs(box['x'] - ov['x']) < 2 and box['y'] + box['height'] <= 800 and box['y'] > ov['y'] and
                  m['x'] >= box['x'] + box['width'] and ad.evaluate('document.documentElement.scrollWidth') <= w, (box, m))
        ad.set_viewport_size({'width': 760, 'height': 800}); go(ad, '#secure'); ad.screenshot(path=str(OUT / 'v2916_tabs.png')); ad.set_viewport_size({'width': 1366, 'height': 800}); go(ad, '#admin/secure'); ad.screenshot(path=str(OUT / 'v2916_wide.png'))
        ad.set_viewport_size({'width': 390, 'height': 844}); go(ad, '#overview')
        check('on a phone the bar shows that more tabs follow', ad.evaluate("document.getElementById('tabrow').classList.contains('more')"))
        go(ad, '#admin'); ad.wait_for_timeout(300); box = ad.locator('#tabrow a[href="#admin"]').bounding_box()
        check('...and brings the open tab into sight', box['x'] >= 0 and box['x'] + box['width'] <= 392, box)
        ad.set_viewport_size({'width': 1280, 'height': 900})
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [ex.evaluate("localStorage.getItem('cupel.session')")])
        for h in ['#secure', '#intake']:
            ph.goto(BASE + '/app' + h); ph.reload(); ph.wait_for_selector('#submit-task', timeout=10000); settle(ph)
            check('the form fits a phone (' + h + ')', ph.evaluate('document.documentElement.scrollWidth') <= 392, ph.evaluate('document.documentElement.scrollWidth'))
        ph.goto(BASE + '/app#secure'); ph.reload(); ph.wait_for_selector('#submit-task'); settle(ph); ph.check(f + 'input[name=domain][value=availability]', force=True); ph.wait_for_timeout(300); ph.screenshot(path=str(OUT / 'v2915_phone.png'))
        check('nothing on the form names the client', not names_client(ex.content()))
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.15 BROWSER TESTS PASSED ({passed})')
