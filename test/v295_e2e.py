# Cupel 2.9.5 end to end in Chrome, with stand-in solvers and the stand-in reading.
# The owner sees the ladder on Admin -> Expert work: each model in order with its effort and cap, what one round and a task that resists can
# cost at most. Running the test says the models go one at a time and what it can cost; an easy task stops at the cheap screen and the other
# models are skipped; each attempt shows its cap. The owner edits the ladder as lines; a bad line is refused with how to write it.
# A paid draft already needs the test before it opens. Fits a phone; no browser errors.
# Run: python3 test/v295_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8808; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e295'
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
errors = []; dialogs = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        def person(w=1280, h=900):
            ctx = b.new_context(viewport={'width': w, 'height': h}); pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text and 'Failed to load resource' not in m.text else None)
            def on_dialog(d): dialogs.append(d.message); d.accept()
            pg.on('dialog', on_dialog)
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
        def wait_text(loc, text, ms=20000):
            end = time.time() + ms / 1000
            while time.time() < end:
                if text in loc.inner_text(): return True
                time.sleep(0.2)
            return False

        ad = person()
        signup(ad, 'Peter Owner', 'admin@cupel.test')
        go(ad, '#admin/tasks')
        main = ad.inner_text('#main')
        check('the page shows the ladder in order, each model with its effort and cap', 'claude-opus-5-5, effort high, at most $3.00 an attempt' in main and
              'claude-fable-5-2, effort max, at most $15.00 an attempt' in main and main.index('claude-opus-5-5') < main.index('claude-fable-5-2') < main.index('gpt-6.2-astra'), main[:900])
        check('and what one round and a task that resists can cost at most', 'One round, at most' in main and '$33.00' in main and '$99.00' in main)
        check('it says paid work opens only when the strongest agents fail on it', 'Paid work opens only when the strongest agents fail on it' in main)

        psql("update app.paid_tasks set title = title || ' EASY' where code = 'S-0021'")
        go(ad, '#admin/tasks')
        s21 = slip(ad, 'S-0021'); s21.locator('button[data-act="diffRun"]').click()
        check('starting a test says the models go one at a time, cheapest first, and what it can cost', dialogs and 'one at a time' in dialogs[-1] and 'claude-opus-5-5, then claude-fable-5-2, then gpt-6.2-astra' in dialogs[-1] and '$3.00 at most' in dialogs[-1] and '$99.00 at most' in dialogs[-1], dialogs[-1:] )
        s21 = slip(ad, 'S-0021')
        check('an easy task is caught by the screen', wait_text(s21, 'Solved by AI: not frontier-hard') and 'claude-opus-5-5 solved it in round 1' in s21.inner_text(), s21.inner_text()[-300:])
        check('the other models were skipped, never called', psql("select string_agg(model || ':' || outcome, ',' order by seq) from app.difficulty_runs r join app.difficulty_tests t on t.id = r.test_id join app.paid_tasks k on k.id = t.task_id where k.code = 'S-0021'") ==
              'claude-opus-5-5:solved,claude-fable-5-2:skipped,gpt-6.2-astra:skipped')
        s21.locator('button[data-act="diffShow"]').click()
        ad.wait_for_selector('#dt-' + psql("select id from app.paid_tasks where code = 'S-0021'") + ' .slip')
        txt = s21.locator('[id^="dt-"]').inner_text()
        check('each attempt shows its cap', 'of its $3.00 cap' in txt and 'of its $15.00 cap' in txt, txt[:400])
        ad.screenshot(path=str(OUT / 'v295-ladder.png'), full_page=False)

        c5 = slip(ad, 'C-0005')
        check('a paid draft already needs the test before it opens', 'It must resist this test before it opens.' in c5.inner_text())

        ad.locator('summary', has_text='Difficulty test settings').click()
        fm = ad.locator('form[data-form="diffSettings"]')
        check('the settings show the ladder as lines', fm.locator('textarea[name="plan"]').input_value().startswith('anthropic claude-opus-5-5 high $3'), fm.locator('textarea[name="plan"]').input_value())
        fm.locator('textarea[name="plan"]').fill('anthropic claude-opus-5-5 high $2\nanthropic claude-fable-5-2 max fast')
        fm.locator('button[type="submit"]').click(); ad.wait_for_timeout(300)
        check('a line that is not an effort or a cap is refused with how to write it', '"fast" is not an effort' in fm.locator('.err').inner_text(), fm.locator('.err').inner_text())
        fm.locator('textarea[name="plan"]').fill('anthropic claude-opus-5-5 high $2\nanthropic claude-fable-5-2 max $20')
        fm.locator('input[name="attempt_cap"]').fill('12'); fm.locator('select[name="attempts"]').select_option('2')
        fm.locator('button[type="submit"]').click(); settle(ad)
        check('the owner saves a new ladder, cap and rounds', psql("select difficulty_models::text || '|' || difficulty_attempt_cap_cents || '|' || difficulty_attempts from app.task_settings") ==
              '[{"model": "claude-opus-5-5", "effort": "high", "provider": "anthropic", "cap_cents": 200}, {"model": "claude-fable-5-2", "effort": "max", "provider": "anthropic", "cap_cents": 2000}]|1200|2',
              psql("select difficulty_models::text || '|' || difficulty_attempt_cap_cents || '|' || difficulty_attempts from app.task_settings"))
        main = ad.inner_text('#main')
        check('and the page shows the new costs', '$22.00' in main and '$44.00' in main, main[:900])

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
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.5 E2E TESTS PASSED ({passed})')
raise SystemExit(1 if failed else 0)
