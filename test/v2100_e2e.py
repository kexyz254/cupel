# Cupel 2.10 in Chrome: screening for a new expert and for a business, the Overview's tiles, the idea check from both sides, the control panel
# (a person's page, suspend, reactivate, write to them, delete), the activity log, a suspended person's view, phones. No browser errors.
# Run: python3 test/v2100_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8821; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e2100'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT, env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_LEAD_EMAIL': 'admin@cupel.test', 'CUPEL_FAKE_IDEA': '1', 'CUPEL_FAKE_MAIL': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(120):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:900]))
def psql(q): return subprocess.run(['psql', '-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-Atc', q], capture_output=True, text=True, check=True).stdout.strip()
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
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
        def settle(pg): pg.wait_for_timeout(250); pg.wait_for_selector('#main .loading', state='detached', timeout=15000)
        def go(pg, h):
            if pg.url == BASE + '/app' + h: pg.reload()
            else: pg.goto(BASE + '/app' + h)
            pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)
        def signup(pg, name, email):
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card'); pg.click('button[data-mode="signup"]'); f = 'form[data-form="signup"] '
            pg.fill(f + 'input[name="name"]', name); pg.fill(f + 'input[name="email"]', email); pg.fill(f + 'input[name="password"]', PW)
            pg.click(f + 'button[type="submit"]'); pg.wait_for_selector('text=Check your email'); pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)
        def toast(pg, t): pg.wait_for_selector(f'#toast:has-text("{t}")', timeout=9000); settle(pg)
        def shot(pg, n, full=True): pg.screenshot(path=str(OUT / ('v2100_' + n + '.png')), full_page=full)
        tabs = lambda pg: [x.strip() for x in pg.locator('#tabrow a').all_inner_texts()]

        ad = person(); signup(ad, 'Peter Owner', 'admin@cupel.test'); go(ad, '#overview')
        t = ad.inner_text('[data-home-admin]')
        check('the owner\'s Overview opens on eight inboxes', ad.locator('.home-tile').count() == 8 and all(x in t for x in ['Secure systems task intake', 'Idea checks', 'Support', 'New people', 'Payouts', 'Activity log']) and 'All clear' in t, t)
        old = person(); signup(old, 'Olive Old', 'olive@cupel.test'); check('with screening off, a new person goes straight in', 'Overview' in tabs(old)[0])
        go(ad, '#admin/screening'); ad.click('button[data-act="screenOn"]'); toast(ad, 'Screening is on'); check('the owner switches screening on', ad.locator('[data-screening=on]').count() == 1 and ad.locator('.sq-row').count() == 9)

        # ---- a new expert ----
        ex = person(); signup(ex, 'Amina Expert', 'amina@cupel.test')
        check('a new expert sees the questions and Support only', tabs(ex) == ['Welcome', 'Support'] and 'A few questions, then you are in' in ex.inner_text('#main'), tabs(ex))
        vis = lambda pg: pg.locator('fieldset.sq:visible').count()
        check('one question first', vis(ex) == 1); shot(ex, 'screen_first')
        ex.locator('label.sub-chip', has_text='To get work done for my business').click(); check('a business is asked two', vis(ex) == 2)
        ex.locator('label.sub-chip', has_text='To do paid work as an expert').click(); check('an expert is asked all nine', vis(ex) == 9)
        q = lambda t: ex.locator('fieldset.sq', has_text=t)
        q('Which country').locator('input').fill('Kenya'); q('What do you do now').locator('label', has_text='Freelancer').click(); q('How many years').locator('label', has_text='4 to 7').click()
        q('Which work').locator('label', has_text='Secure systems').click(); q('Which work').locator('label', has_text='Science tasks').click(); q('How many hours').locator('label', has_text='15 to 30').click()
        q('hard problem').locator('textarea').fill('A storage daemon lost writes after a crash. I traced it to a missing sync of the folder and wrote a crash test to prove the fix.')
        shot(ex, 'screen_expert')
        ex.goto(BASE + '/app#secure'); ex.wait_for_timeout(500); settle(ex); check('no other tab opens by its address, and the written answer is still there', 'A few questions' in ex.inner_text('#main') and 'storage daemon' in ex.locator('fieldset.sq textarea').input_value() if ex.locator('fieldset.sq textarea').count() else False)
        ex.locator('label.sub-chip', has_text='To do paid work as an expert').click()
        q('What do you do now').locator('label', has_text='Freelancer').click(); q('How many years').locator('label', has_text='4 to 7').click(); q('Which work').locator('label', has_text='Secure systems').click(); q('How many hours').locator('label', has_text='15 to 30').click()
        ex.click('form[data-form="screening"] button[type=submit]'); toast(ex, 'Cupel is open')
        check('Cupel opens on the page they wanted', 'Secure systems task intake' in tabs(ex) and 'Build a system' in ex.inner_text('#main'), tabs(ex))
        go(ex, '#overview'); t = ex.inner_text('[data-home]')
        check('the expert\'s Overview leads with the offers, the idea check, work, money and help', ex.locator('.home-tile').count() == 6 and all(x in t for x in ['$80 per accepted task', '$20 extra for every 3', '$100 per accepted task', 'Ask before you build', '$0.00 ready', 'Support and Chat']), t); shot(ex, 'home_expert')

        # ---- the idea check ----
        ex.click('.home-tile:has-text("Idea check")'); ex.wait_for_selector('#idea'); settle(ex)
        check('the tile opens the idea form', ex.locator('details[data-newidea][open]').count() == 1); f = 'details[data-newidea] form '
        ex.fill(f + 'input[name=title]', 'A label store shared by several teams'); ex.select_option(f + 'select[name=property]', 'confidentiality'); ex.select_option(f + 'select[name=field]', 'storage-engines')
        ex.fill(f + 'textarea[name=what]', 'Several teams keep labels for their files in one small store, and may read another team\'s labels while they were given access.'); ex.fill(f + 'textarea[name=hard]', 'The memory limit in the brief makes the simple cache run out, and most engineers write the simple cache first.')
        ex.fill(f + 'textarea[name=check]', 'A team floods the store with labels under the limit and the store must keep answering.'); ex.fill(f + 'textarea[name=source]', 'My own work on a file service. Never published.')
        shot(ex, 'idea_form'); ex.click(f + 'button.btn'); toast(ex, 'IDEA-0001 sent'); ex.wait_for_timeout(500); go(ex, '#secure/idea')
        t = ex.inner_text('#idea'); check('DeepSeek\'s first reading shows, marked as advice', 'Needs work' in t and 'plans for it' in t and 'Wait for Cupel\'s answer' in t and 'Close to other work' not in t and 'Risk of being too easy' not in t, t); shot(ex, 'idea_read')
        go(ad, '#overview'); check('the owner sees one idea waiting', '1 idea waits' in ad.inner_text('[data-home-admin]') and '1 new answer' in ad.inner_text('[data-home-admin]')); shot(ad, 'home_admin')
        go(ad, '#admin/ideas'); s = ad.locator('[data-idea-code="IDEA-0001"]'); t = s.inner_text(); check('...with the risk and the notes for the owner', 'Risk of being too easy: 5 of 5' in t and 'Stand-in note for Cupel' in t and 'Amina Expert' in t, t); shot(ad, 'admin_ideas')
        s.locator('button[value=no]').click(); ad.wait_for_timeout(400); check('a no needs a reason', 'at least 10 characters' in s.locator('.err').inner_text())
        s.locator('button[data-act="ideaUse"]').click(); check('DeepSeek\'s words can be the start', 'who shares the data' in s.locator('textarea').input_value()); s.locator('button[value=change]').click(); toast(ad, 'change asked for')
        go(ex, '#overview'); check('the expert\'s Overview says so', 'IDEA-0001: Cupel asks for a change' in ex.inner_text('#main') and '1 answer for you' in ex.inner_text('[data-home]')); go(ex, '#secure/idea')
        ex.click('.idea-again summary'); g = '.idea-again form '; check('the form starts from the last version', ex.input_value(g + 'input[name=title]').startswith('A label store') and ex.input_value(g + 'select[name=property]') == 'confidentiality')
        ex.fill(g + 'textarea[name=hard]', 'The obvious cache is keyed by label alone, so a team still reads an entry just after it lost access. It is faster and every test passes.'); ex.click(g + 'button.btn'); toast(ex, 'IDEA-0001 sent')
        go(ad, '#admin/ideas'); s = ad.locator('[data-idea-code="IDEA-0001"]'); check('version 2 reads as strong, with the earlier answer kept', 'Looks strong' in s.inner_text() and 'version 2' in s.inner_text() and s.locator('text=Earlier versions').count() == 1); s.locator('button[value=go]').click(); toast(ad, 'IDEA-0001: go')
        go(ex, '#secure/idea'); check('go reaches the expert', 'Cupel says go' in ex.inner_text('#idea') and 'Go: build it' in ex.inner_text('#idea'))
        go(ex, '#intake/idea'); check('Science ideas have their own form', ex.locator('details[data-newidea] select[name=domain] option').count() == 5 and 'What must the agent work out' in ex.inner_text('#idea'))

        # ---- a business ----
        biz = person(390, 844); signup(biz, 'Carol Client', 'carol@cupel.test'); biz.locator('label.sub-chip', has_text='To get work done').click(); shot(biz, 'screen_phone'); biz.click('form[data-form="screening"] button[type=submit]'); toast(biz, 'Cupel is open'); go(biz, '#overview')
        check('a business gets a business Overview, no assessment guide', biz.locator('.home-tile').count() == 2 and 'Get work done' in biz.inner_text('[data-home]') and biz.locator('[data-guide]').count() == 0, biz.inner_text('#main')[:400])
        go(ex, '#overview'); ex.set_viewport_size({'width': 390, 'height': 844}); ex.wait_for_timeout(300); shot(ex, 'home_phone'); check('no sideways scrolling on a phone', ex.evaluate('document.documentElement.scrollWidth') <= 390, ex.evaluate('document.documentElement.scrollWidth')); ex.set_viewport_size({'width': 1280, 'height': 900})

        # ---- the control panel ----
        go(ad, '#admin/screening'); check('new answers wait for the owner', ad.locator('[data-answer]').count() == 2 and 'Kenya' in ad.inner_text('[data-answer="Amina Expert"]')); shot(ad, 'admin_screening')
        go(ad, '#admin/people'); check('four accounts', ad.locator('tr[data-person]:visible').count() == 4); shot(ad, 'people')
        ad.fill('input[name=peopleQ]', 'amina'); check('found by name', ad.locator('tr[data-person]:visible').count() == 1); ad.fill('input[name=peopleQ]', ''); ad.click('button[data-f="new"]'); check('filtered to new answers', ad.locator('tr[data-person]:visible').count() == 2); ad.click('button[data-f="all"]')
        ad.click('a.p-name:has-text("Amina Expert")'); ad.wait_for_selector('.person'); settle(ad); t = ad.inner_text('#main')
        check('one page holds the person: answers, work, money, activity', all(x in t for x in ['amina@cupel.test', 'Freelancer or contractor', 'IDEA-0001', 'Ready to request', 'joined Cupel', 'said go to IDEA-0001']), t); shot(ad, 'person')
        ad.fill('form[data-form="accSupport"] textarea', 'Hi Amina, welcome to Cupel.'); ad.click('form[data-form="accSupport"] button'); toast(ad, 'Sent.'); go(ex, '#support'); check('a Support message reaches them', 'welcome to Cupel' in ex.inner_text('#main'))
        go(ex, '#overview'); ad.click('.p-card summary:has-text("Suspend this account")'); ad.fill('form[data-form="accSuspend"] textarea', 'Shared a task in public.'); ad.click('form[data-form="accSuspend"] button'); toast(ad, 'Suspended.')
        check('suspended, with the reason on the page', 'Shared a task in public.' in ad.inner_text('.p-card') and 'Suspended' in ad.inner_text('.head')); shot(ad, 'person_suspended')
        mail = json.load(urllib.request.urlopen(BASE + '/__test/mail')); check('...and an email with the reason', len(mail) == 1 and mail[0]['to'] == 'amina@cupel.test' and 'Shared a task in public.' in mail[0]['text'], mail)
        ex.click('#tabrow a:has-text("Secure systems")'); ex.wait_for_selector('text=Your account is suspended'); settle(ex)
        check('their open page changes at once: the reason, and Support only', tabs(ex) == ['Your account', 'Support'] and 'Shared a task in public.' in ex.inner_text('#main'), tabs(ex)); shot(ex, 'suspended')
        ex.click('a:has-text("Write to Support")'); ex.wait_for_selector('form[data-form="chatSend"]'); ex.fill('form[data-form="chatSend"] textarea', 'I took it down. Sorry.'); ex.click('form[data-form="chatSend"] button.seal'); ex.wait_for_selector('.chat-msg.mine:has-text("I took it down")'); check('they can write to Support', True)
        ad.fill('form[data-form="accReactivate"] input[name=note]', 'Thanks for taking it down.'); ad.click('form[data-form="accReactivate"] button'); toast(ad, 'Reactivated.'); go(ex, '#overview'); check('reactivated: everything is back', 'Secure systems task intake' in tabs(ex))
        go(ad, '#admin/people/' + psql("select id from app.profiles where email = 'admin@cupel.test'")); check('the Lead\'s own page offers no suspension or deletion', ad.locator('form[data-form="accSuspend"], form[data-form="accDelete"], button[data-act="role"]').count() == 0 and 'your own account' in ad.inner_text('.person'))

        # ---- the activity log ----
        go(ad, '#admin/audit'); t = ad.inner_text('#actBox'); check('the log reads in plain words', all(x in t for x in ['Peter Owner suspended Amina Expert', '"Shared a task in public."', 'Amina Expert sent the idea IDEA-0001', 'answered the screening questions']) and 'account.suspend' not in t, t[:900]); shot(ad, 'activity')
        words = subprocess.run(['node', '-e', "const fs=require('fs');const s=fs.readFileSync('app/portal.js','utf8');const t=s.slice(s.indexOf('const ACT_TEXT'),s.indexOf('const ACT_SELF'));const have=new Set([...t.matchAll(/'([a-z_]+\\.[a-z_]+)':/g)].map(m=>m[1]));const acts=new Set();for(const f of fs.readdirSync('db/migrations')){const x=fs.readFileSync('db/migrations/'+f,'utf8');for(const m of x.matchAll(/app\\.log\\('([a-z_]+\\.[a-z_]+)'/g))acts.add(m[1]);for(const m of x.matchAll(/then '([a-z_]+\\.[a-z_]+)' else '([a-z_]+\\.[a-z_]+)'/g)){acts.add(m[1]);acts.add(m[2]);}}console.log([...acts].filter(a=>!have.has(a)&&!a.endsWith('_')).join(' '))"], cwd=ROOT, capture_output=True, text=True)
        check('every action Cupel records has a plain sentence', words.returncode == 0 and words.stdout.strip() == '', words.stdout + words.stderr)
        ad.fill('.act-f input[name=q]', 'in public'); ad.click('.act-f button.btn'); ad.wait_for_timeout(500); settle(ad); check('words find one entry', ad.locator('li.log-row').count() == 1)
        ad.click('button[data-act="actClear"]'); ad.wait_for_timeout(400); settle(ad); ad.select_option('.act-f select[name=area]', 'intake'); ad.click('.act-f button.btn'); ad.wait_for_timeout(500); settle(ad); check('an area shows only its own', ad.locator('li.log-row').count() >= 4 and ad.locator('li.log-row:not(.a-intake)').count() == 0)
        ad.click('button[data-act="actClear"]'); ad.wait_for_timeout(400); settle(ad); n = ad.locator('li.log-row').count()
        ad.goto(BASE + '/app#admin/audit/' + psql("select id from app.profiles where email = 'carol@cupel.test'")); ad.wait_for_timeout(600); settle(ad); m = ad.locator('li.log-row').count(); check('a person\'s own log opens from their page', 0 < m < n and 'Carol' in ad.inner_text('#actBox') and 'Amina' not in ad.inner_text('#actBox'), (m, n))

        # ---- questions, delete ----
        go(ad, '#admin/screening'); ad.click('details:has(> summary:has-text("Add a question")) > summary'); f = 'form[data-form="screenQ"]:not([data-id]) '; ad.fill(f + 'input[name=label]', 'Which editor do you use?'); ad.fill(f + 'textarea[name=options]', 'Vim\nEmacs'); ad.click(f + 'button.btn'); toast(ad, 'Question added'); check('a question is added', ad.locator('.sq-row').count() == 10)
        r = ad.locator('.sq-row', has_text='Which editor'); r.locator('summary').click(); r.locator('button[data-act="screenDrop"]').click(); toast(ad, 'Question removed'); check('...and removed', ad.locator('.sq-row').count() == 9)
        cid = psql("select id from app.profiles where email = 'carol@cupel.test'"); go(ad, '#admin/people/' + cid); ad.click('.p-danger summary'); f = 'form[data-form="accDelete"] '; ad.fill(f + 'textarea', 'Asked us to close the account.'); ad.fill(f + 'input[name=confirm]', 'delete'); shot(ad, 'delete'); ad.click(f + 'button'); ad.wait_for_timeout(400); check('"delete" in small letters is not enough', psql(f"select status from app.accounts where user_id = '{cid}'") == 'active')
        ad.fill(f + 'input[name=confirm]', 'DELETE'); ad.click(f + 'button'); toast(ad, 'Account deleted'); check('deleted: the name is gone, the page says so', 'Deleted account' in ad.inner_text('h1') and 'Closed' in ad.inner_text('.person') and psql(f"select full_name || coalesce(email, '') from app.profiles where id = '{cid}'") == 'Deleted account'); shot(ad, 'deleted')
        go(biz, '#overview') if False else biz.goto(BASE + '/app'); biz.wait_for_selector('text=This account was closed'); check('they find a closed account', biz.locator('#tabs.hide').count() == 1 and biz.locator('button:has-text("Sign out")').count() >= 1); shot(biz, 'closed')
        go(ad, '#admin/people'); check('deleted accounts leave the list, but can be shown', ad.locator('tr[data-person]:visible').count() == 3); ad.click('button[data-f="deleted"]'); check('...under Deleted', ad.locator('tr[data-person]:visible').count() == 1)
        ad.set_viewport_size({'width': 390, 'height': 844}); go(ad, '#admin/people/' + psql("select id from app.profiles where email = 'amina@cupel.test'")); shot(ad, 'person_phone'); w = ad.evaluate('document.documentElement.scrollWidth'); check('a person\'s page fits a phone', w <= 390, w); go(ad, '#admin/audit'); w = ad.evaluate('document.documentElement.scrollWidth'); check('so does the log', w <= 390, w)
        check('no page errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'\n{passed} passed, {failed} failed'); raise SystemExit(1 if failed else 0)
