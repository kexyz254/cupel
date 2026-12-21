# Cupel 2.9.7: Cupel chat end to end in Chrome, with three people at once. An expert opens Chat, sends a message with Enter (Shift+Enter makes a
# new line; links become links; markup stays text); Cupel's team sees it arrive without reloading and answers; the answer reaches the expert
# the same way. The team pins a message (everyone sees it above the chat), removes a contributor's message (shown as removed by the team) and
# mutes them (their send box closes); the unread count shows on the Chat tab. Someone with a business account has the chat too (2.9.8).
# It fits a phone; no errors.
# Run: python3 test/v297_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8807; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e297'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT,
                       env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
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
        def wait_text(pg, sel, text, secs=12):
            for _ in range(secs * 5):
                try:
                    if text in pg.inner_text(sel, timeout=1000): return True
                except Exception: pass
                pg.wait_for_timeout(200)
            return False
        def send(pg, text):
            pg.fill('#chatBody', text); pg.press('#chatBody', 'Enter'); pg.wait_for_timeout(500)

        ex = person(); signup(ex, 'Amina Expert', 'amina@cupel.test')
        check('an expert has a Chat tab', ex.locator('#tabrow a[href="#chat"]').count() == 1)
        go(ex, '#chat')
        check('the chat opens empty, inviting a first message', 'No messages yet' in ex.inner_text('#chatList') and 'Talk with Cupel' in ex.inner_text('#main'))
        ex.fill('#chatBody', 'Hello Cupel team!'); ex.press('#chatBody', 'Shift+Enter'); ex.type('#chatBody', 'Where do I start? https://getcupel.com/intake.')
        check('Shift+Enter makes a new line instead of sending', '\n' in ex.input_value('#chatBody') and ex.locator('.chat-msg').count() == 0)
        ex.press('#chatBody', 'Enter'); ex.wait_for_selector('.chat-msg', timeout=8000)
        msg = ex.locator('.chat-msg').first
        check('Enter sends: the message shows as mine, on two lines, the box empties', 'mine' in (msg.get_attribute('class') or '') and msg.locator('.chat-body br').count() == 1 and ex.input_value('#chatBody') == '')
        link = msg.locator('.chat-body a')
        check('a link becomes a link, opening safely, without the full stop', link.count() == 1 and link.get_attribute('href') == 'https://getcupel.com/intake' and
              'noopener' in (link.get_attribute('rel') or '') and link.get_attribute('target') == '_blank', link.count() and link.get_attribute('href'))
        send(ex, '<b>not bold</b> <script>alert(1)</script>')
        check('markup stays text', ex.locator('.chat-msg .chat-body b').count() == 0 and '<b>not bold</b>' in ex.inner_text('#chatList'))

        ad = person(); signup(ad, 'Peter Owner', 'admin@cupel.test')
        check('the unread count shows on the team\'s Chat tab', ad.inner_text('#tabrow a[href="#chat"]').strip().endswith('2'), ad.inner_text('#tabrow a[href="#chat"]'))
        go(ad, '#chat')
        check('the team sees the messages, with moderation tools', 'Where do I start?' in ad.inner_text('#chatList') and ad.locator('.chat-acts button[data-act="chatPin"]').count() >= 2 and ad.locator('details.chat-mod').count() == 1)
        check('opening the chat clears the unread count', ad.locator('#tabrow a[href="#chat"] .count').count() == 0)
        send(ad, 'Welcome! Start with the Task intake guide.')
        check('the team\'s answer reaches the expert without a reload', wait_text(ex, '#chatList', 'Welcome! Start with the Task intake guide.'))
        theirs = ex.locator('.chat-msg').filter(has_text='Welcome!').first
        check('...marked Cupel team', 'Cupel team' in theirs.inner_text() and 'team' in (theirs.get_attribute('class') or ''))
        ad.locator('.chat-msg').filter(has_text='Welcome!').first.locator('button[data-act="chatPin"]').click(); ad.wait_for_timeout(500)
        check('the team pins it; the expert sees it pinned above the chat', wait_text(ex, '#chatPins', 'Welcome! Start with the Task intake guide.') and 'Pinned by Cupel' in ex.inner_text('#chatPins'))

        co = person(); signup(co, 'Brian Contributor', 'brian@cupel.test')
        go(co, '#chat'); send(co, 'Selling my verified account, message me')
        check('the team sees the contributor\'s message arrive', wait_text(ad, '#chatList', 'Selling my verified account'))
        ad.locator('.chat-msg').filter(has_text='Selling my verified account').first.locator('button[data-act="chatDel"]').click(); ad.wait_for_timeout(600)
        check('the team removes it; the contributor sees it removed by the team, without its text', wait_text(co, '#chatList', 'Removed by Cupel') and 'Selling my verified account' not in co.inner_text('#chatList'))
        ad.locator('.chat-msg').filter(has_text='Removed by Cupel').first.locator('button[data-act="chatMute"]').click(); ad.wait_for_timeout(1200); settle(ad)
        check('the team mutes the contributor; the moderation box lists them', '1 muted' in ad.inner_text('details.chat-mod summary'), ad.inner_text('details.chat-mod summary'))
        check('the contributor\'s send box closes with a notice', wait_text(co, '#chatStatus', 'muted you') and co.locator('#chatBody').is_disabled())
        bz = person(); signup(bz, 'Acme Buyer', 'buyer@acme.test')
        uid = psql("select id from app.profiles where full_name = 'Acme Buyer'")
        psql(f"insert into app.organizations (id, name, created_by) values ('00000000-0000-4000-9000-000000000009', 'Acme Labs', '{uid}'); insert into app.org_members (org_id, user_id, role) values ('00000000-0000-4000-9000-000000000009', '{uid}', 'owner')")
        bz.goto(BASE + '/app#chat'); bz.reload(); bz.wait_for_selector('#tabrow a', timeout=10000); settle(bz)
        check('2.9.8: someone with a business account has the Chat tab and reads the chat', bz.locator('#tabrow a[href="#chat"]').count() == 1 and
              bz.locator('#tabrow a[aria-selected="true"]').first.inner_text().startswith('Chat') and 'Welcome! Start with the Task intake guide.' in bz.inner_text('#chatPins'), bz.inner_text('#tabrow'))
        ex.screenshot(path=str(OUT / 'v297_chat_expert.png'), full_page=False)
        ad.screenshot(path=str(OUT / 'v297_chat_team.png'), full_page=True)
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [ex.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#chat'); ph.reload(); ph.wait_for_selector('#chatList', timeout=10000); settle(ph)
        w = ph.evaluate('document.documentElement.scrollWidth')
        check('the chat fits a phone', w <= 392, w)
        ph.screenshot(path=str(OUT / 'v297_chat_phone.png'), full_page=False)
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.7 BROWSER TESTS PASSED ({passed})')
