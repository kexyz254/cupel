# Cupel 2.6.1 end to end in Chrome: the Lead of Cupel. The first sign-in from the lead address is locked as the Lead with every role;
# the workspace never asks the Lead to get verified; assessments are previews with no Start; every task reads in full with no passport;
# on People the Lead's roles cannot be changed and another administrator cannot make administrators; no errors.
# Run: python3 test/v261_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8798; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e261'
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
        check('the first sign-in from the lead address is locked as the Lead with every role',
              psql("select string_agg(r.role, ',' order by r.role) from app.platform_roles r join app.profiles p on p.id = r.user_id where p.email = 'admin@cupel.test'") == 'admin,lead,reviewer')
        ov = own.inner_text('#main')
        check('the header and overview name the Lead', 'Lead' in own.inner_text('#who') and 'Lead of Cupel' in ov)
        check('the overview does not ask the Lead to get verified or take starter tasks', 'Get verified' not in ov and 'Choose an assessment' not in ov and 'starter tasks' not in ov, ov[:600])
        go(own, '#expert')
        ex = own.inner_text('#main')
        check('Assessments are previews for the Lead, with no Start and no application form',
              own.locator('a.btn:has-text("Preview")').count() >= 12 and own.locator('a.btn:text-is("Start")').count() == 0 and own.locator('form[data-form="apply"]').count() == 0 and 'no passport' in ex, ex[:400])
        own.locator('a.btn:has-text("Preview")').first.click(); settle(own)
        pv = own.inner_text('#main')
        check('a preview shows what candidates read, with no way to start', 'Preview' in pv and 'How it is scored' in pv and own.locator('[data-act="pfNext"], form[data-form="pfStart"]').count() == 0, pv[:300])
        r = own.evaluate("""async () => { const t = JSON.parse(localStorage.getItem('cupel.session')).access_token;
            const res = await fetch('/api/expert/start', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + t },
              body: JSON.stringify({ code: 'gen-trainer', preflight: { rules_read: true, own_work: true, no_confidential: true, live_call: true, time_ok: true } }) });
            return [res.status, (await res.json()).error]; }""")
        check('the server refuses an assessment for the Lead', r[0] == 409 and 'Lead of Cupel' in r[1], r)
        go(own, '#tasks')
        tk = own.inner_text('#main')
        check('every task is open to the Lead with no passport', 'You are the Lead of Cupel' in tk and 'Paid expert work is for passport holders' not in tk and 'Needs a passport' not in tk, tk[:500])
        other = person(); signup(other, 'Wanjiru Admin', 'wanjiru@cupel.test')
        go(own, '#admin/people')
        own.click('tr:has-text("admin@cupel.test") a.p-name'); own.wait_for_selector('.person'); row = own.locator('.person')   # 2.10: each person has a page
        check('on People the Lead keeps every role, with no buttons to change them', 'Keeps every role' in row.inner_text() and row.locator('button[data-act="role"]').count() == 0)
        go(own, '#admin/people'); own.click('tr:has-text("wanjiru@cupel.test") a.p-name'); own.wait_for_selector('.person'); own.click('button[data-role="admin"]'); toast(own, 'Role updated')
        go(other, '#admin/people'); go(other, '#admin/people')   # the second load picks up the new role
        other.click('tr:has-text("admin@cupel.test") a.p-name'); other.wait_for_selector('.person'); a = other.locator('button[data-act="role"], form[data-form="accSuspend"], form[data-form="accDelete"]').count()
        go(other, '#admin/people'); other.click('tr:has-text("wanjiru@cupel.test") a.p-name'); other.wait_for_selector('.person')
        check('another administrator cannot change the Lead or make administrators', a == 0 and other.locator('button[data-role="admin"]').count() == 0 and other.locator('button[data-role="reviewer"]').count() == 1)
        own.screenshot(path=str(OUT / 'v261_lead_people.png'), full_page=True)
        check('no page errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.6.1 BROWSER TESTS PASSED ({passed})')
raise SystemExit(1 if failed else 0)
