# Cupel 2.9.9: DeepSeek's check of Task intake in Chrome, with the dev server's stand-in for DeepSeek. A contributor submits a clean task:
# the check runs at once and the task moves to In review, its status bar showing the DeepSeek step passed. A task with problems comes back
# Returned with DeepSeek's notes; Cupel sees the whole review (the checks, its notes, the cost) and puts it back in review. The reviewer was
# given only what the agent sees. Cupel can switch the check off. It fits a phone; no browser errors.
# Run: python3 test/v299_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import io, json, os, pathlib, subprocess, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8811; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e299'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT,
                       env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_FAKE_INTAKE_DS': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(120):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:500]))
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
def track(loc): return [x.get_attribute('class') for x in loc.locator('ol.ti-track li').all()]
TMP = pathlib.Path('/tmp/cupel_v299'); TMP.mkdir(exist_ok=True)
tpl = urllib.request.urlopen(BASE + '/intake-bundle-template.zip').read()
def make(path, tweak):
    with zipfile.ZipFile(io.BytesIO(tpl)) as zin, zipfile.ZipFile(path, 'w') as z:
        for n in zin.namelist():
            data = zin.read(n)
            if n.endswith('difficulty_probe.json'):
                j = json.loads(data); j.pop('example'); j.pop('note'); j['run_date'] = '2026-12-20'; data = json.dumps(j, indent=2).encode()
            if n.endswith('instruction.md'): data = data + ('\n' + tweak + '\n').encode()
            z.writestr(n, data)
        for k in range(1, 9): z.writestr(f'intake-task/authoring/evidence/probe/trial-{k}.log', f'trial {k}\nFINAL reward={1 if k == 3 else 0}\n')
make(TMP / 'clean.zip', 'A clean task for the check.')
make(TMP / 'changes.zip', 'CHANGES: this one has problems for the check to find.')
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
        def upload(pg, path):
            f = 'form[data-form="intakeUpload"]:not([data-task]) '
            pg.check(f + 'input[name=domain][value="Physics"]', force=True); pg.fill(f + 'input[name=name]', 'decay-dead-time')
            pg.set_input_files(f + 'input[name=zip]', str(path))
            for cb in pg.locator(f + 'fieldset input[type=checkbox]').all(): cb.check()
            pg.check(f + 'input[name=ai_used][value=no]')
            pg.click(f + 'button.btn'); pg.wait_for_timeout(1500); settle(pg)
        def wait_for(pg, code, text, secs=40):
            for _ in range(secs * 2):
                slip = pg.locator('#main .slip').filter(has_text=code).first
                try:
                    if text in slip.inner_text(timeout=1000): return slip
                except Exception: pass
                pg.wait_for_timeout(500)
            return pg.locator('#main .slip').filter(has_text=code).first

        co = person(); signup(co, 'Amina Contributor', 'amina@cupel.test')
        go(co, '#intake')
        check('the checklist states the catalogue rules (methods file, controls, metadata without author fields)', all(x in co.inner_text('#main .ti-check') for x in
              ['METHODS.md', 'solution/controls/', 'research question', 'no author field']) and co.locator('#main .ti-check a[href="/intake-sample-task.zip"]').count() == 1, co.inner_text('#main .ti-check'))
        upload(co, TMP / 'clean.zip')
        slip = wait_for(co, 'TI-0001', 'Passed')
        check('a clean task is checked by DeepSeek at once and moves to In review, without a reload', 'In review' in slip.inner_text() and track(slip) == ['done', 'done', 'now', 'todo', 'todo'], (track(slip), slip.inner_text()[:400]))
        slip.locator('details.ti-ai summary').click()
        check('...its status bar shows the DeepSeek step passed, and the box shows the verdict and the notes for the contributor only', 'Passed' in slip.locator('ol.ti-track').inner_text() and
              "DeepSeek's check" in slip.inner_text() and 'well isolated' in slip.locator('details.ti-ai').inner_text() and 'stand-in notes for Cupel' not in co.content(), slip.inner_text()[:600])
        upload(co, TMP / 'changes.zip')
        slip2 = wait_for(co, 'TI-0002', 'Changes needed')
        check('a task with problems comes back Returned with DeepSeek\'s notes, ready for a new version', 'Returned' in slip2.inner_text() and track(slip2)[1] == 'warn' and
              'states a tolerance' in slip2.inner_text() and slip2.locator('button[data-act="tiShowUpload"]').count() == 1, (track(slip2), slip2.inner_text()[:600]))
        seen = json.load(urllib.request.urlopen(BASE + '/__test/intake-seen'))
        check('DeepSeek was given only what the agent sees (no tests/, solution/ or authoring/)', len(seen) == 2 and all(all(not x.startswith(('tests/', 'solution/', 'authoring/')) for x in s) for s in seen) and 'instruction.md' in seen[0], seen)
        co.screenshot(path=str(OUT / 'v299_contributor.png'), full_page=True)

        ad = person(); signup(ad, 'Peter Owner', 'admin@cupel.test')
        go(ad, '#admin/intake')
        check('the inbox says DeepSeek checks every submission, with the month\'s spending', 'DeepSeek checks every submission' in ad.inner_text('#main .ti-ai-line') and 'stand-in-deepseek' in ad.inner_text('#main .ti-ai-line'), ad.inner_text('#main .ti-ai-line'))
        card = ad.locator('#main .slip').filter(has_text='TI-0002').first
        check('Cupel sees the whole review: the checks, its own notes and the cost', card.locator('.ti-ai-checks li').count() >= 9 and card.locator('.ti-ai-checks li.no').count() >= 1 and
              'stand-in notes for Cupel' in card.inner_text() and '$0.03' in card.inner_text(), card.inner_text()[:800])
        card.locator('button[data-act="tiReopen"]').click(); ad.wait_for_timeout(800); settle(ad)
        card = ad.locator('#main .slip').filter(has_text='TI-0002').first
        check('Cupel overrules DeepSeek and puts the task in its review', 'In review' in card.inner_text() and card.locator('button[data-act="tiAccept"]').count() == 1, card.inner_text()[:300])
        go(co, '#intake')
        slip2 = co.locator('#main .slip').filter(has_text='TI-0002').first
        check('...and the contributor sees it in review, the DeepSeek step marked as overruled', 'In review' in slip2.inner_text() and 'Overruled by Cupel' in slip2.locator('ol.ti-track').inner_text(), slip2.locator('ol.ti-track').inner_text())
        ad.locator('details.slip summary:has-text("Settings")').click()
        ad.select_option('form[data-form="tiSettings"] select[name=ai_on]', '0'); ad.click('form[data-form="tiSettings"] button.btn'); ad.wait_for_timeout(800); settle(ad)
        check('Cupel can switch the check off', "DeepSeek's check is off" in ad.inner_text('#main .ti-ai-line'), ad.inner_text('#main .ti-ai-line'))
        ad.screenshot(path=str(OUT / 'v299_admin.png'), full_page=True)
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [co.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#intake'); ph.reload(); ph.wait_for_selector('#tabrow a', timeout=10000); settle(ph)
        check('the task panel with its five-step status bars fits a phone', ph.evaluate('document.documentElement.scrollWidth') <= 392, ph.evaluate('document.documentElement.scrollWidth'))
        ph.locator('#main .slip').filter(has_text='TI-0001').first.scroll_into_view_if_needed(); ph.screenshot(path=str(OUT / 'v299_phone.png'), full_page=False)
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.9 BROWSER TESTS PASSED ({passed})')
