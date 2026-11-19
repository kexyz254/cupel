# Cupel 2.7.1 end to end in Chrome: new people are pointed to a role. The sign-up form asks what they know best (optional); after the
# email is confirmed the welcome guide opens on their best-fit role with a Start button; the choice is kept in the account, so another
# device opens on it too; someone who chose nothing can pick in the role finder and that is saved; the Lead sees how many signed up
# without starting, each person's field, and a Nudge button that opens a Gmail draft with their best-fit role (nothing is sent);
# someone who has started gets no nudge; a wrong area is refused; it fits a phone; no errors.
# Run: python3 test/v271_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request, urllib.parse
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8801; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e271'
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
NOT_ADMIN_JS = """async () => { const s = JSON.parse(localStorage.getItem('cupel.session')); const h = { 'content-type': 'application/json', authorization: 'Bearer ' + s.access_token };
  const r = await fetch('/api/admin/emails/log', { method: 'POST', headers: h, body: JSON.stringify({ user_ids: [s ? '00000000-0000-0000-0000-000000000001' : ''], subject: 'x' }) });
  const r2 = await fetch('/api/admin/people', { headers: h }); return r.status + ' ' + r2.status; }"""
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

        own = person(); signup(own, 'Peter Owner', 'admin@cupel.test')
        # ===== the dropdown at sign-up =====
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.wait_for_selector('.auth-card'); ph.click('button[data-mode="signup"]')
        opts = ph.locator('form[data-form="signup"] select[name="bg"] option')
        check('the sign-up form asks what you know best: "Not sure yet" plus the eleven areas', opts.count() == 12 and opts.nth(0).inner_text() == 'Not sure yet' and 'Law, contracts or compliance' in [opts.nth(i).inner_text() for i in range(12)])
        ph.screenshot(path=str(OUT / 'v271_signup.png'), full_page=True)
        signup(ph, 'Wanjiku Law', 'wanjiku@cupel.test', 'law')
        ns = ph.locator('[data-nextstep]')
        check('after confirming, the guide opens on the best-fit role with a Start button',
              ns.count() == 1 and 'For law, contracts or compliance, your best fit is' in ns.inner_text() and ns.locator('a.btn.seal').get_attribute('href').startswith('#start/') and ph.locator('.bgchip.on[data-bg="law"]').count() == 1, ns.inner_text() if ns.count() else ph.inner_text('#main')[:300])
        start_href = ns.locator('a.btn.seal').get_attribute('href')
        check('it is kept in the account', psql("select background from app.profiles where email = 'wanjiku@cupel.test'") == 'law')
        wide = ph.evaluate('document.documentElement.scrollWidth')
        check('the guide with the next step fits a phone', wide <= 392, wide)
        ph.screenshot(path=str(OUT / 'v271_nextstep.png'), full_page=True)
        ph.click('[data-nextstep] a.btn.seal'); settle(ph)
        check('Start opens that assessment', 'pfNext' in ph.content() or ph.locator('[data-act="pfNext"]').count() == 1, ph.inner_text('#main')[:200])
        # another device: nothing stored locally, the account still knows
        other = person()
        other.goto(BASE + '/app'); other.wait_for_selector('.auth-card')
        other.fill('form[data-form="signin"] input[name="email"]', 'wanjiku@cupel.test'); other.fill('form[data-form="signin"] input[name="password"]', PW)
        other.click('form[data-form="signin"] button[type="submit"]'); other.wait_for_selector('#tabrow a', timeout=10000); settle(other)
        check('another device opens on the same best-fit role', other.locator('[data-nextstep] a.btn.seal').count() == 1 and other.locator('[data-nextstep] a.btn.seal').get_attribute('href') == start_href)
        # chose nothing at sign-up: picks in the role finder, which is saved
        nn = person(); signup(nn, 'Otieno Unsure', 'otieno@cupel.test')
        check('someone who chose nothing sees no next step yet, and the role finder', nn.locator('[data-nextstep]').count() == 0 and nn.locator('.bgchip').count() == 11)
        check('nothing is stored for them yet', psql("select coalesce(background, '-') from app.profiles where email = 'otieno@cupel.test'") == '-')
        nn.click('.bgchip[data-bg="data"]'); nn.wait_for_selector('[data-nextstep]'); nn.wait_for_timeout(600)
        check('picking an area shows the next step at once and saves it', 'For data, analytics or statistics' in nn.inner_text('[data-nextstep]') and psql("select background from app.profiles where email = 'otieno@cupel.test'") == 'data')
        bad = nn.evaluate("""async () => { const s = JSON.parse(localStorage.getItem('cupel.session')); const r = await fetch('/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.access_token }, body: JSON.stringify({ background: 'astrology' }) }); return r.status + ' ' + (await r.json()).error; }""")
        check('an unknown area is refused', bad.startswith('400') and 'background must be one of' in bad, bad)
        # ===== the Lead: who has not started, and a nudge =====
        go(own, '#overview')
        check("the Lead's overview counts new sign-ups who have not started", '2 new sign-up(s) not started yet' in own.inner_text('#main'), own.inner_text('#main')[:500])
        go(own, '#admin/people')
        row = own.locator('tr:has-text("wanjiku@cupel.test")')
        check('People shows their field and that they have not started', 'Knows: Law, contracts or compliance' in row.inner_text() and 'Not started' in row.inner_text() and '2 people have signed up but not started yet' in own.inner_text('[data-notstarted]'), row.inner_text()[:300])
        href = row.locator('a[data-nudge]').get_attribute('href'); q = urllib.parse.parse_qs(urllib.parse.urlparse(href).query)
        check('Nudge opens a Gmail draft to them with their best-fit role and the start link; nothing is sent',
              href.startswith('https://mail.google.com/mail/?view=cm') and q['to'] == ['wanjiku@cupel.test'] and q['su'] == ['Your next step on Cupel'] and 'Contract' in q['body'][0] and
              'Hi Wanjiku,' in q['body'][0] and BASE + '/app' + start_href in q['body'][0] and '$25 to $70 an hour' in q['body'][0] and q['body'][0].rstrip().endswith('Peter Owner\nCupel') and
              row.locator('a[data-nudge]').get_attribute('target') == '_blank', q.get('body', [''])[0][:500])
        check('the Lead and administrators get no nudge', own.locator('tr:has-text("admin@cupel.test") a[data-nudge]').count() == 0)
        own.screenshot(path=str(OUT / 'v271_people.png'), full_page=True)
        # ===== the email desk =====
        go(own, '#admin/email')
        own.evaluate("window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }")
        desk = own.inner_text('#main')
        check('the email desk opens on people who signed up but have not started, with the "next step" email',
              own.locator('.bgchip.on[data-seg="not_started"]').inner_text() == 'Signed up, not started (2)' and own.locator('[data-desk-row]').count() == 2 and
              own.input_value('[name=deskSubject]') == 'Your next step on Cupel' and '{next_step}' in own.input_value('[name=deskBody]') and 'nothing is sent until you press Send in Gmail' in desk, desk[:600])
        check('"Everyone" leaves out the Lead writing', own.locator('.bgchip[data-seg="everyone"]').inner_text() == 'Everyone (2)')
        own.locator('[data-desk-row]:has-text("wanjiku@cupel.test") button[data-act="deskOpen"]').click(); own.wait_for_timeout(300)
        u = own.evaluate('window.__opened.pop()'); q = urllib.parse.parse_qs(urllib.parse.urlparse(u).query)
        check('"Open in Gmail" opens her own draft, filled in: name, best-fit role and start link', q['to'] == ['wanjiku@cupel.test'] and 'Hi Wanjiku,' in q['body'][0] and BASE + '/app' + start_href in q['body'][0], q)
        own.fill('[name=deskSubject]', 'Quick hello'); own.fill('[name=deskBody]', 'Hi {first_name}, a note about {field}.\n\n{my_name}')
        own.click('details:has([data-desk-preview]) summary')
        pv = own.inner_text('[data-desk-preview]')
        check('the preview follows the edits for the first person', pv.startswith('Quick hello') and 'Hi Otieno, a note about data, analytics or statistics.' in pv and pv.rstrip().endswith('Peter Owner'), pv)
        own.click('button[data-act="deskBcc"]'); own.wait_for_timeout(300)
        u = own.evaluate('window.__opened.pop()'); q = urllib.parse.parse_qs(urllib.parse.urlparse(u).query)
        check('one Bcc draft goes to everyone ticked, with the general wording', q['to'] == ['admin@cupel.test'] and sorted(q['bcc'][0].split(',')) == ['otieno@cupel.test', 'wanjiku@cupel.test'] and q['body'][0].startswith('Hi there, a note about your field.'), q)
        own.locator('[data-desk-row]:has-text("wanjiku@cupel.test") button[data-act="deskLog"]').click(); own.wait_for_selector('#toast:has-text("Recorded as emailed")'); settle(own)
        check('"Mark as sent" records it and the edits stay', 'never' not in own.locator('[data-desk-row]:has-text("wanjiku@cupel.test")').inner_text() and own.input_value('[name=deskSubject]') == 'Quick hello' and
              psql("select count(*) || '|' || min(subject) || '|' || min(template) from app.email_log") == '1|Quick hello|next_step')
        own.click('.bgchip[data-tpl="paid_tasks"]'); own.wait_for_selector('.bgchip.on[data-tpl="paid_tasks"]')
        check('templates fill the subject and message', own.input_value('[name=deskSubject]') == 'New paid tasks are open on Cupel' and '$25 to $70 an hour' in own.input_value('[name=deskBody]'))
        own.locator('[data-desk-row]:has-text("otieno@cupel.test") input[name=pick]').uncheck()
        own.click('button[data-act="deskLogAll"]'); own.wait_for_selector('#toast:has-text("Recorded as emailed: 1")'); settle(own)
        check('"Mark all ticked as sent" records only the people ticked', psql("select count(*) from app.email_log where template = 'paid_tasks'") == '1')
        own.screenshot(path=str(OUT / 'v271_desk.png'), full_page=True)
        go(own, '#admin/people')
        check('People shows when each person was last emailed', 'Last emailed' in own.locator('tr:has-text("wanjiku@cupel.test")').inner_text())
        r = nn.evaluate(NOT_ADMIN_JS)
        check('people who are not administrators cannot use the desk or see who was emailed', r == '403 403', r)
        uid = psql("select id from app.profiles where email = 'otieno@cupel.test'")
        psql(f"insert into app.expert_profiles (user_id, headline, status) values ('{uid}', 'Analyst', 'applicant')")
        go(own, '#admin/people')
        check('someone who has started gets no nudge', own.locator('tr:has-text("otieno@cupel.test") a[data-nudge]').count() == 0 and '1 person has signed up but not started yet' in own.inner_text('[data-notstarted]'))
        check('no page errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.7.1 BROWSER TESTS PASSED ({passed})')
raise SystemExit(1 if failed else 0)
