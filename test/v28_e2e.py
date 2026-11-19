# Cupel 2.8 end to end in Chrome, with stand-ins for Claude, DeepSeek and the email service.
# The AI-use policy page shows what is allowed where; the Task Check names the service that will read a paste, and changes when the owner
# switches DeepSeek on; Admin -> AI shows both providers, tests a connection and flips a switch; the Email desk sends from Cupel, records it
# and switches automatic nudges on; the unsubscribe link works; an expert saves how they want to be paid before paid work, claims a task,
# declares the AI tools they used and hands in; a business allows AI help on an order; it fits a phone; no errors.
# Run: python3 test/v28_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8802; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e28'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT,
                       env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_FAKE_AI': '1', 'CUPEL_FAKE_DEEPSEEK': '1', 'CUPEL_FAKE_MAIL': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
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
def mail(): return json.load(urllib.request.urlopen(BASE + '/__test/mail'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
errors = []
API_JS = """async ([method, path, body]) => { const s = JSON.parse(localStorage.getItem('cupel.session'));
  const r = await fetch('/api' + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.access_token }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() }; }"""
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
        def signup(pg, name, email, bg=None):
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card'); pg.click('button[data-mode="signup"]')
            f = 'form[data-form="signup"] '
            pg.fill(f + 'input[name="name"]', name); pg.fill(f + 'input[name="email"]', email); pg.fill(f + 'input[name="password"]', PW)
            if bg: pg.select_option(f + 'select[name="bg"]', bg)
            pg.click(f + 'button[type="submit"]'); pg.wait_for_selector('text=Check your email')
            pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)
        def apicall(pg, method, path, body=None): return pg.evaluate(API_JS, [method, path, body])

        # ===== the public pages =====
        site = person()
        site.goto(BASE + '/ai-policy'); site.wait_for_selector('h1')
        heads = site.locator('table').first.locator('thead th').all_inner_texts()
        txt = site.inner_text('main')
        check('the AI-use policy shows, per tool, what is allowed on assessments and starters and on paid work',
              heads == ['Tool or activity', 'Assessments and starter tasks', 'Paid calibration, and client work with AI help', 'Notes'] and site.locator('table').first.locator('tbody tr').count() == 9
              and 'Yes, declared' in txt and 'DeepSeek processes data in China' in txt and 'A business\'s work is never sent to DeepSeek' in txt, heads)
        site.screenshot(path=str(OUT / 'v28_ai_policy.png'), full_page=True)
        site.goto(BASE + '/check'); site.wait_for_selector('#ckWho'); site.wait_for_timeout(400)
        check('the Task Check names Claude while DeepSeek is off for it', site.inner_text('#ckWho') == "Claude (Anthropic's API)")

        # ===== the owner: Admin -> AI =====
        own = person(); signup(own, 'Peter Owner', 'admin@cupel.test')
        go(own, '#admin/ai')
        check('Admin -> AI shows both providers connected and the four switches, Task Check off',
              own.locator('[data-provider="claude"]:has-text("connected")').count() == 1 and own.locator('[data-provider="deepseek"]:has-text("connected")').count() == 1
              and own.locator('[data-switch]').count() == 4 and 'Task Check on DeepSeek: off' in own.inner_text('[data-switch="check_deepseek"]') and 'Backup when Claude fails: on' in own.inner_text('[data-switch="backup"]'))
        own.click('[data-provider="deepseek"] button[data-act="aiPing"]'); own.wait_for_selector('[data-ping="deepseek"]:has-text("answered")')
        check('the connection test reports both models', 'Quick model answered' in own.inner_text('[data-ping="deepseek"]') and 'strong model answered' in own.inner_text('[data-ping="deepseek"]'))
        own.click('[data-switch="check_deepseek"] button[data-act="aiSet"]'); own.wait_for_selector('#toast:has-text("Task Check on DeepSeek switched on")'); settle(own)
        check('the owner switches the Task Check to DeepSeek', 'Task Check on DeepSeek: on' in own.inner_text('[data-switch="check_deepseek"]') and psql('select ai_check_deepseek from app.task_settings') == 't')
        own.screenshot(path=str(OUT / 'v28_admin_ai.png'), full_page=True)
        site.reload(); site.wait_for_selector('#ckWho'); site.wait_for_function("document.getElementById('ckWho').textContent.includes('DeepSeek')", timeout=5000)
        check('the Task Check page now tells visitors their paste goes to DeepSeek (servers in China), with Claude as backup', 'servers in China' in site.inner_text('#ckWho') and 'Claude' in site.inner_text('#ckWho'))
        site.screenshot(path=str(OUT / 'v28_check_deepseek.png'), full_page=False)

        # ===== the Email desk: send from Cupel, automatic nudges, unsubscribe =====
        nn = person(); signup(nn, 'Neema Kamau', 'neema@cupel.test', 'data')
        go(own, '#admin/email')
        check('the desk says nudges are off and offers to send from Cupel', own.locator('[data-autonudge="off"]').count() == 1 and own.locator('[data-desk-row]:has-text("neema@cupel.test") button[data-act="deskSend"]').count() == 1)
        own.locator('[data-desk-row]:has-text("neema@cupel.test") button[data-act="deskSend"]').click(); own.wait_for_selector('#toast:has-text("Sent to Neema Kamau")'); settle(own)
        m = [x for x in mail() if x['to'] == 'neema@cupel.test']
        check('the email is sent from Cupel with her best-fit role, an unsubscribe line and the one-click header', len(m) == 1 and m[0]['subject'] == 'Your next step on Cupel' and 'Hi Neema,' in m[0]['text']
              and '#start/data-analysis' in m[0]['text'] and 'Unsubscribe from these emails: ' + BASE + '/unsubscribe?u=' in m[0]['text'] and m[0]['listUnsubscribe'].startswith(BASE + '/api/unsubscribe?u='), m)
        check('it is in the log as sent by the owner', psql("select status || '|' || (sent_by is not null) from app.email_log") == 'sent|true')
        own.click('button[data-act="deskAuto"]'); own.wait_for_selector('#toast:has-text("Automatic nudges on")'); settle(own)
        check('the owner switches automatic nudges on', own.locator('[data-autonudge="on"]').count() == 1 and psql('select auto_nudge from app.task_settings') == 't')
        own.screenshot(path=str(OUT / 'v28_desk.png'), full_page=True)
        link = m[0]['text'].split('Unsubscribe from these emails: ')[1].strip()
        uns = person(390, 844); uns.goto(link); uns.wait_for_selector('#go')
        uns.click('#go'); uns.wait_for_selector('#msg:has-text("You are unsubscribed")')
        check('the unsubscribe page works from the link in the email', psql("select email_opt_out_at is not null from app.profiles where email = 'neema@cupel.test'") == 't')
        uns.screenshot(path=str(OUT / 'v28_unsubscribe.png'), full_page=True)
        go(own, '#admin/email')
        check('the desk shows she unsubscribed and offers no Send button', 'unsubscribed' in own.inner_text('[data-desk-row]:has-text("neema@cupel.test")') and own.locator('[data-desk-row]:has-text("neema@cupel.test") button[data-act="deskSend"]').count() == 0)

        # ===== an expert: payout details first, then a paid task with the declaration =====
        ex = person(); signup(ex, 'Wanjiru Kamau', 'wanjiru@cupel.test', 'software')
        uid = psql("select id from app.profiles where email = 'wanjiru@cupel.test'"); aid = psql("select id from app.profiles where email = 'admin@cupel.test'")
        psql(f"""insert into app.expert_profiles (user_id, headline, status) values ('{uid}', 'Python engineer', 'verified');
          do $$ declare a uuid; begin insert into app.assessment_assignments(template_id, expert_id, assigned_by, status) values ((select id from app.assessment_templates where code = 'code-tasks'), '{uid}', '{aid}', 'decided') returning id into a;
          insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at) values ('CP-E2E28WANJ', '{uid}', 'software-engineering', a, 3.0, 'verified', now() + interval '1 year'); end $$""")
        t = apicall(own, 'POST', '/admin/tasks', { 'domain_id': 'software-engineering', 'title': 'Total the payments in a CSV', 'summary': 'Read a CSV of payments and return totals per customer.',
            'instructions': 'Write solution.py with a function totals(path) that reads the CSV and returns a dict of customer to total. Add a README.', 'requirements': ['solution.py defines totals(path)', 'An empty file returns an empty dict', 'README.md says how to run it'],
            'deliverable': 'A zip with solution.py and README.md', 'required_files': ['solution.py', 'README.md'], 'rubric': ['Totals are correct | 50', 'Handles an empty file | 30', 'README | 20'], 'rate_cents': 2500, 'level': 'standard', 'hours_allowed': 24, 'est_minutes': 12 })
        apicall(own, 'POST', '/admin/tasks/' + t['body']['id'] + '/status', { 'status': 'open' })
        go(ex, '#tasks')
        if ex.locator('form[data-form="taskTerms"]').count():
            ex.check('form[data-form="taskTerms"] input[name="agree"]'); ex.click('form[data-form="taskTerms"] button[type="submit"]'); settle(ex)
        check('before the first paid task, "How you get paid" comes first and the claim button waits for it',
              ex.locator('#payout-details:has-text("Add this before your first paid task")').count() == 1 and ex.locator('.taskcard:has-text("Total the payments in a CSV") button[data-act="claimTask"]').count() == 0
              and ex.locator('.taskcard:has-text("Total the payments in a CSV") a[data-act="toPayout"]').count() == 1)
        ex.screenshot(path=str(OUT / 'v28_payout_first.png'), full_page=False)
        ex.fill('form[data-form="payoutDetails"] input[name="paypal"]', 'not a link'); ex.click('form[data-form="payoutDetails"] button[type="submit"]')
        ex.wait_for_selector('form[data-form="payoutDetails"] .err:has-text("paypal.me")')
        check('a PayPal entry that is neither a link nor an email is explained', True)
        ex.fill('form[data-form="payoutDetails"] input[name="paypal"]', 'paypal.me/WanjiruK'); ex.fill('form[data-form="payoutDetails"] input[name="mpesa"]', '0712 345 678')
        ex.check('form[data-form="payoutDetails"] input[name="preferred"][value="mpesa"]'); ex.click('form[data-form="payoutDetails"] button[type="submit"]')
        ex.wait_for_selector('#toast:has-text("This is where Cupel sends your pay")'); settle(ex)
        check('saved: both shown, M-PESA masked and marked default; the claim button appears', 'paypal.me/WanjiruK' in ex.inner_text('#payout-details') and 'M-PESA 0712 ••• 678 (default)' in ex.inner_text('#payout-details')
              and ex.locator('.taskcard:has-text("Total the payments in a CSV") button[data-act="claimTask"]').count() == 1, ex.inner_text('#payout-details'))
        ex.click('.taskcard:has-text("Total the payments in a CSV") button[data-act="claimTask"]'); ex.wait_for_selector('#toast:has-text("Task claimed")'); settle(ex)
        check('the claimed task says AI tools are allowed and declared, and the hand-in asks for the declaration',
              'AI tools allowed, declared at hand-in' in ex.inner_text('.slip:has(form[data-form="submitTask"])') and ex.locator('fieldset[data-tools="allowed"]').count() == 1 and ex.locator('[data-tools-yes]').is_hidden())
        ex.check('input[name="ai_used"][value="yes"]')
        check('choosing "I used AI tools" asks which, and for the confirmation', ex.locator('[data-tools-yes]').is_visible())
        f = 'form[data-form="submitTask"] '
        import zipfile
        zp = OUT / 'v28_work.zip'
        with zipfile.ZipFile(zp, 'w') as z:
            z.writestr('solution.py', 'import csv\n\ndef totals(path):\n    out = {}\n    with open(path) as fh:\n        for row in csv.DictReader(fh):\n            out[row["customer"]] = out.get(row["customer"], 0) + float(row["amount"])\n    return out\n')
            z.writestr('README.md', '# Totals\n\nRun totals on the CSV file. An empty file returns an empty dict.\n')
            z.writestr('test_totals.py', 'def test_empty():\n    assert True\n')
        ex.set_input_files(f + 'input[name="zip"]', str(zp))
        ex.click(f + 'button[value="check"]'); ex.wait_for_selector('#toast:has-text("Check done")', timeout=20000)
        ex.screenshot(path=str(OUT / 'v28_declaration.png'), full_page=True)
        ex.click(f + 'button[value="submit"]'); ex.wait_for_selector(f + '.err:has-text("Name the AI tools")')
        ex.fill(f + 'input[name="tools"]', 'Claude Code to draft totals(); I rewrote it and tested the empty file')
        ex.click(f + 'button[value="submit"]'); ex.wait_for_selector(f + '.err:has-text("Confirm that you checked")')
        ex.check(f + 'input[name="ai_checked"]'); ex.click(f + 'button[value="submit"]')
        ex.wait_for_selector('[data-reviewing], #toast', timeout=20000); ex.wait_for_timeout(1500)
        check('with the tools named and confirmed, the work is handed in and the declaration stored',
              psql(f"select ai_used || '|' || tools_used from app.task_submissions s join app.task_claims c on c.id = s.claim_id where c.worker_id = '{uid}'") == 'true|Claude Code to draft totals(); I rewrote it and tested the empty file')
        go(own, '#admin/tasks')
        check('the owner sees the declaration with the hand-in (or its decision) and which service read it', 'Claude Code to draft totals()' in own.inner_text('#main') or psql(f"select count(*) from app.task_reviews r join app.task_submissions s on s.id = r.submission_id join app.task_claims c on c.id = s.claim_id where c.worker_id = '{uid}'") == '1')

        # ===== a phone =====
        ph = person(390, 844); signup(ph, 'Juma Otieno', 'juma@cupel.test', 'software')
        juid = psql("select id from app.profiles where email = 'juma@cupel.test'")
        psql(f"""insert into app.expert_profiles (user_id, headline, status) values ('{juid}', 'Engineer', 'verified');
          do $$ declare a uuid; begin insert into app.assessment_assignments(template_id, expert_id, assigned_by, status) values ((select id from app.assessment_templates where code = 'code-tasks'), '{juid}', '{aid}', 'decided') returning id into a;
          insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at) values ('CP-E2E28JUMA0', '{juid}', 'software-engineering', a, 3.0, 'verified', now() + interval '1 year'); end $$""")
        go(ph, '#tasks')
        w = ph.evaluate('document.documentElement.scrollWidth')
        check('"How you get paid" fits a phone', ph.locator('#payout-details').count() == 1 and w <= 392, w)
        ph.screenshot(path=str(OUT / 'v28_phone_payout.png'), full_page=False)
        check('no page errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.8 BROWSER TESTS PASSED ({passed})')
raise SystemExit(1 if failed else 0)
