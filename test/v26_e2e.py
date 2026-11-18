# Cupel 2.6 end to end in Chrome: assessments graded and decided by Claude (the local server stands in for the model and the
# background run). A candidate submits; the result, scores and feedback appear with the passport; the owner sees the grading panel,
# overturns the pass (the passport is revoked) and the candidate sees why; the owner switches automatic grading off and on; no errors.
# Run: python3 test/v26_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8797; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e26'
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
        cd = person(); signup(cd, 'Achieng Candidate', 'achieng@cupel.test')
        # start through the API in the page (the 2.1 suite covers the preflight screens), then write and submit in the page
        aid = cd.evaluate("""async () => { const pf = { rules_read: true, own_work: true, no_confidential: true, live_call: true, time_ok: true };
            const t = JSON.parse(localStorage.getItem('cupel.session')).access_token;
            const r = await fetch('/api/expert/start', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + t },
              body: JSON.stringify({ code: 'gen-trainer', preflight: pf, headline: 'Careful generalist', links: ['https://example.com/me'], hours_per_week: 8 }) }).then((x) => x.json());
            return r.assignment_id; }""")
        cd.goto(BASE + '/app#expert'); cd.reload(); cd.wait_for_selector('#tabrow a', timeout=10000); settle(cd)   # a fresh load: the profile changed outside the page
        f = 'form[data-draft="' + aid + '"] '
        long = lambda tag: '\n'.join('(' + l + ') ' + str(i + 1) + '. ' + ' '.join(tag + l + str(k) for k in range(40)) + ' because the evidence shows it.' for i, l in enumerate('abcdefgh'))
        for t in cd.locator(f + 'textarea[name^="part:"]').all(): t.fill(long(t.get_attribute('name')[5:]))
        cd.fill(f + 'textarea[name="links"]', 'https://example.com/work')
        cd.check(f + 'input[name="own_work"]'); cd.check(f + 'input[name="no_confidential"]')
        cd.click(f + 'button[type="submit"]'); toast(cd, 'Assessment graded')
        main = cd.inner_text('#main')
        check('the candidate submits and Claude\'s grading arrives in the page: a pass with the passport', 'Pass' in main and 'CP-' in main, main[:500])
        res = cd.locator('[data-result="' + aid + '"]')
        check('the result shows each criterion\'s score and the feedback, and says it was graded by Claude and audited by Cupel',
              res.locator('tbody tr').count() >= 4 and '3 of 4' in res.inner_text() and 'state every tested behaviour' in res.inner_text() and 'Graded by Claude' in res.inner_text(), res.inner_text()[:400])
        check('no answer key reaches the candidate\'s page', 'Planted defects found' not in cd.inner_html('#main') and 'Model answer' not in cd.inner_html('#main') and 'd1, d2' not in cd.inner_html('#main'))
        cd.screenshot(path=str(OUT / 'v26_candidate_result.png'), full_page=True)
        row = psql("select d.automatic::text || '|' || d.outcome || '|' || p.status from app.decisions d join app.passports p on p.assignment_id = d.assignment_id where d.assignment_id = '" + aid + "'")
        check('the decision is recorded as automatic and the passport is active', row == 'true|pass|active', row)

        # the owner audits
        go(own, '#admin/assessments')
        txt = own.inner_text('#main')
        check('the owner sees automatic grading on, and the grading panel with scores, defects found and the candidate\'s feedback',
              'Automatic grading: on' in txt and "Claude's grading:" in txt and 'Planted defects found: d1, d2' in txt and 'Meets the anchor for 3.' in txt, txt[:600])
        own.screenshot(path=str(OUT / 'v26_admin_grading.png'), full_page=True)
        fo = 'form[data-form="overturnGrading"][data-id="' + aid + '"] '
        own.fill(fo + 'input[name="reason"]', 'Part 2 tests depend on the implementation, which the grading missed.')
        own.click(fo + 'button[type="submit"]'); toast(own, 'Changed to not passed')
        check('the owner overturns the pass: the passport is revoked', psql("select status from app.passports where assignment_id = '" + aid + "'") == 'revoked')
        go(cd, '#expert')
        check('the candidate sees the new outcome and the reason', 'Cupel reviewed this decision and changed it to not passed' in cd.inner_text('#main'))
        go(own, '#admin/assessments')
        own.click('button[data-act="assessAuto"]'); toast(own, 'Automatic grading is off')
        check('the owner switches automatic grading off', psql('select assessment_auto::text from app.task_settings') == 'false' and 'Automatic grading: off' in own.inner_text('#main'))
        own.click('button[data-act="assessAuto"]'); toast(own, 'Automatic grading is on')
        check('and on again', psql('select assessment_auto::text from app.task_settings') == 'true')

        site = person(); site.goto(BASE + '/ai-policy'); site.wait_for_selector('h1')
        check('the policy says how assessments are graded now', 'Graded against a hidden key, audited by people' in site.inner_text('main') and 'two blind reviewers' not in site.inner_text('main'))
        site.goto(BASE + '/'); site.wait_for_selector('footer')
        check('the home page no longer promises two blind reviewers', 'two blind' not in site.content().lower() and 'Graded against the key' in site.content())
        check('no page errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.6 BROWSER TESTS PASSED ({passed})')
raise SystemExit(1 if failed else 0)
