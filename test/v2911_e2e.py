# Cupel 2.9.11: the chat's replies, likes, emoji, edits and tags, and Support, in Chrome with three people at once. Brian answers Amina with
# Reply (his message quotes hers; the quote leads back to it), likes her message and she sees the count arrive; she reacts with an emoji from
# the box; Brian puts an emoji in his message from the box; Amina edits her message (marked edited; Brian's quote follows). Brian tags Amina by
# typing "@Am" and picking her name; her message list marks it, and the team's tag of her puts an @ on her Chat tab. Brian writes to Support;
# the team's Support tab counts it, the inbox shows it waiting, the team answers quoting him and he sees it arrive; the team marks it done.
# On a phone (touch) the message actions show without hovering and nothing is wider than the screen. No browser errors.
# Run: python3 test/v2911_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8813; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e2911'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT,
                       env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(120):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:600]))
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        def person(w=1280, h=900, phone=False):
            ctx = b.new_context(viewport={'width': w, 'height': h}, is_mobile=phone, has_touch=phone); pg = ctx.new_page()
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
        def send(pg, text): pg.fill('#chatBody', text); pg.press('#chatBody', 'Enter'); pg.wait_for_timeout(500)
        def msg(pg, text): return pg.locator('.chat-msg').filter(has_text=text).first
        def wait_for(pg, sel, text, secs=12):
            for _ in range(secs * 4):
                try:
                    if text in pg.inner_text(sel, timeout=500): return True
                except Exception: pass
                pg.wait_for_timeout(250)
            return False
        def wait_until(fn, secs=12, pg=None):
            for _ in range(secs * 4):
                try:
                    if fn(): return True
                except Exception: pass
                time.sleep(0.25)
            return False

        am = person(); signup(am, 'Amina Otieno', 'amina@cupel.test')
        br = person(); signup(br, 'Brian Kim', 'brian@cupel.test')
        ad = person(); signup(ad, 'Peter Owner', 'admin@cupel.test')
        check('everyone has a Support tab next to Chat', all(pg.locator('#tabrow a[href="#support"]').count() == 1 for pg in (am, br, ad)))

        # ===== reply, like, react, emoji, edit =====
        go(am, '#chat'); send(am, 'Which model should I use for the probe?')
        go(br, '#chat')
        check('Brian sees Amina\'s message', wait_for(br, '#chatList', 'Which model should I use'))
        msg(br, 'Which model should I use').hover(); msg(br, 'Which model should I use').locator('button[data-act="chatReply"]').click()
        check('Reply shows who he answers above the box', not br.locator('#chatReplyBar').is_hidden() and 'Replying to Amina Otieno' in br.inner_text('#chatReplyBar'), br.inner_text('#chatReplyBar'))
        send(br, 'Either GPT-6.3 Astra or Claude Opus 5.6, at xhigh.')
        mine = msg(br, 'Either GPT-6.3 Astra')
        check('his message quotes hers, and the reply bar closes', mine.locator('.chat-quote').count() == 1 and 'Amina Otieno' in mine.locator('.chat-quote').inner_text() and
              'Which model should I use' in mine.locator('.chat-quote').inner_text() and br.locator('#chatReplyBar').is_hidden(), mine.inner_html()[:400])
        mine.locator('.chat-quote').click(); br.wait_for_timeout(200)
        check('the quote leads back to her message (it flashes)', 'flash' in (msg(br, 'Which model should I use').get_attribute('class') or ''))
        msg(br, 'Which model should I use').hover(); msg(br, 'Which model should I use').locator('button[data-act="chatReact"][data-emoji="👍"]').click(); br.wait_for_timeout(500)
        check('Brian likes it: a 👍 1 chip, marked his, and the button says Liked', msg(br, 'Which model should I use').locator('.chat-react.mine').count() == 1 and
              '1' in msg(br, 'Which model should I use').locator('.chat-react').first.inner_text() and 'Liked' in msg(br, 'Which model should I use').locator('.chat-acts').inner_text())
        check('Amina sees the like arrive without a reload', wait_until(lambda: msg(am, 'Which model should I use').locator('.chat-react').count() == 1))
        check('...and his answer, with its quote', wait_for(am, '#chatList', 'Either GPT-6.3 Astra') and msg(am, 'Either GPT-6.3 Astra').locator('.chat-quote').count() == 1)
        a = msg(am, 'Either GPT-6.3 Astra'); a.hover(); a.locator('button[data-act="chatEmojiOpen"]').click(); am.wait_for_timeout(200)
        check('React opens a box of ten emoji', not am.locator('#chatEmoji').is_hidden() and am.locator('#chatEmoji button').count() == 10)
        am.locator('#chatEmoji button[data-emoji="🎉"]').click(); am.wait_for_timeout(500)
        check('she reacts with 🎉; the box closes', msg(am, 'Either GPT-6.3 Astra').locator('.chat-react[data-emoji="🎉"]').count() == 1 and am.locator('#chatEmoji').is_hidden())
        br.click('#chatBody'); br.click('.chat-emoji-btn'); br.wait_for_timeout(200)
        check('the box\'s 😊 button opens more emoji to write with', not br.locator('#chatEmoji').is_hidden() and br.locator('#chatEmoji button').count() >= 40)
        br.locator('#chatEmoji button[data-emoji="🚀"]').click()
        check('an emoji goes into the message box', '🚀' in br.input_value('#chatBody') and br.locator('#chatEmoji').is_hidden(), br.input_value('#chatBody'))
        br.fill('#chatBody', '')
        q = msg(am, 'Which model should I use'); q.hover(); q.locator('button[data-act="chatEdit"]').click(); am.wait_for_timeout(200)
        ed = am.locator('textarea[data-edit]')
        check('Edit opens her text for editing', ed.count() == 1 and ed.input_value() == 'Which model should I use for the probe?')
        ed.fill('Which model should I use for the difficulty probe?'); ed.press('Enter'); am.wait_for_timeout(600)
        q = msg(am, 'Which model should I use for the difficulty probe?')
        check('Enter saves: the new text, marked edited', q.count() == 1 and q.locator('.chat-edited').count() == 1 and am.locator('textarea[data-edit]').count() == 0)
        check('Brian sees the edit, and his quote follows it', wait_until(lambda: msg(br, 'for the difficulty probe?').locator('.chat-edited').count() == 1) and
              wait_until(lambda: 'difficulty probe' in msg(br, 'Either GPT-6.3 Astra').locator('.chat-quote').inner_text()))
        q = msg(am, 'for the difficulty probe?'); q.hover(); q.locator('button[data-act="chatEdit"]').click(); am.wait_for_timeout(200)
        am.locator('textarea[data-edit]').press('Escape'); am.wait_for_timeout(200)
        check('Esc leaves an edit unchanged', am.locator('textarea[data-edit]').count() == 0 and msg(am, 'for the difficulty probe?').count() == 1)
        check('nobody else is offered Edit on her message', msg(br, 'for the difficulty probe?').locator('button[data-act="chatEdit"]').count() == 0)

        # ===== tags =====
        br.click('#chatBody'); br.type('#chatBody', 'Thanks @Am')
        check('typing "@Am" offers Amina Otieno', wait_until(lambda: not br.locator('#chatTags').is_hidden() and 'Amina Otieno' in br.inner_text('#chatTags')), br.inner_html('#chatTags'))
        br.press('#chatBody', 'Enter')
        check('Enter picks the name (it does not send)', br.input_value('#chatBody') == 'Thanks @Amina Otieno ' and br.locator('#chatTags').is_hidden(), br.input_value('#chatBody'))
        br.type('#chatBody', 'that helps.'); br.press('#chatBody', 'Enter'); br.wait_for_timeout(600)
        t = msg(br, 'that helps.')
        check('the sent message marks the tag', t.locator('.mention').count() == 1 and t.locator('.mention').inner_text() == '@Amina Otieno')
        check('Amina sees she was tagged', wait_until(lambda: 'tagged' in (msg(am, 'that helps.').get_attribute('class') or '')) and
              msg(am, 'that helps.').locator('.mention.me').count() == 1 and 'tagged you' in msg(am, 'that helps.').inner_text())
        go(am, '#overview')
        go(ad, '#chat'); send(ad, 'Welcome @Amina Otieno, glad you are here.')
        am.reload(); am.wait_for_selector('#tabrow a', timeout=10000); settle(am)
        check('a tag while she is elsewhere puts an @ on her Chat tab', am.locator('#tabrow a[href="#chat"] .count.at').count() == 1, am.inner_html('#tabrow a[href="#chat"]'))
        go(am, '#chat')
        check('...which goes once she opens the chat', am.locator('#tabrow a[href="#chat"] .count').count() == 0)
        am.screenshot(path=str(OUT / 'v2911_chat.png'), full_page=False)

        # ===== support =====
        go(br, '#support')
        check('Brian\'s Support tab: a private conversation with the team, empty at first', 'Talk to Cupel\'s team' in br.inner_text('#main') and 'Only you and Cupel' in br.inner_text('#main') and
              'No messages yet' in br.inner_text('#chatList'))
        send(br, 'Hello, my December payout has not arrived.')
        check('his message shows in it', msg(br, 'December payout').count() == 1)
        ad.reload(); ad.wait_for_selector('#tabrow a', timeout=10000); settle(ad)
        check('the team\'s Support tab counts 1 waiting', ad.locator('#tabrow a[href="#support"] .count').inner_text() == '1', ad.inner_html('#tabrow a[href="#support"]'))
        go(ad, '#support')
        row = ad.locator('.sup-row').first
        check('the inbox lists it waiting and new, with his name, email and message', 'Brian Kim' in row.inner_text() and 'brian@cupel.test' in row.inner_text() and 'December payout' in row.inner_text() and
              'Waiting' in row.inner_text() and 'New' in row.inner_text(), row.inner_text())
        row.click(); ad.wait_for_selector('#chatList', timeout=10000); settle(ad)
        check('the team opens it: his name, email and the message', 'Brian Kim' in ad.inner_text('#main h1') and 'brian@cupel.test' in ad.inner_text('#main') and msg(ad, 'December payout').count() == 1)
        m = msg(ad, 'December payout'); m.hover(); m.locator('button[data-act="chatReply"]').click()
        send(ad, 'Hi Brian, payouts go out on Friday. It is on its way.')
        check('the team answers, quoting him; the conversation is no longer waiting', msg(ad, 'payouts go out on Friday').locator('.chat-quote').count() == 1 and
              wait_for(ad, '#supHeadActs', 'Answered'), ad.inner_text('#supHeadActs'))
        check('Brian sees the answer arrive without a reload, marked as the team', wait_for(br, '#chatList', 'payouts go out on Friday') and
              msg(br, 'payouts go out on Friday').locator('.chat-badge').inner_text() == 'Cupel team')
        go(br, '#overview')
        ad.locator('#chatBody').fill('One more note: check your PayPal email.'); ad.press('#chatBody', 'Enter'); ad.wait_for_timeout(500)
        br.reload(); br.wait_for_selector('#tabrow a', timeout=10000); settle(br)
        check('an answer while he is elsewhere counts on his Support tab', br.locator('#tabrow a[href="#support"] .count').inner_text() == '1', br.inner_html('#tabrow a[href="#support"]'))
        go(br, '#support')
        check('...and opening Support clears it', br.locator('#tabrow a[href="#support"] .count').count() == 0)
        ad.locator('button[data-act="supDone"]').click(); ad.wait_for_timeout(500)
        check('the team marks it done', 'Done' in ad.inner_text('#supHeadActs') and 'Open it again' in ad.inner_text('#supHeadActs'), ad.inner_text('#supHeadActs'))
        go(ad, '#support')
        check('the inbox shows it done', 'Done' in ad.locator('.sup-row').first.inner_text())
        ad.screenshot(path=str(OUT / 'v2911_support_inbox.png'), full_page=False)
        check('support stays out of the group chat', 'December payout' not in (go(am, '#chat') or am.inner_text('#chatList')))

        # ===== a phone =====
        ph = person(390, 844, phone=True)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [am.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#chat'); ph.reload(); ph.wait_for_selector('#chatList .chat-msg', timeout=10000); settle(ph)
        check('on a phone the actions show without hovering', ph.locator('.chat-msg .chat-acts').first.is_visible() and ph.evaluate("getComputedStyle(document.querySelector('.chat-msg .chat-acts')).opacity") == '1')
        check('the chat fits the phone', ph.evaluate('document.documentElement.scrollWidth') <= 392, ph.evaluate('document.documentElement.scrollWidth'))
        ph.locator('.chat-emoji-btn').click(); ph.wait_for_timeout(200)
        box = ph.locator('#chatEmoji').bounding_box()
        check('the emoji box fits the screen', box and box['x'] >= 0 and box['x'] + box['width'] <= 390, box)
        ph.screenshot(path=str(OUT / 'v2911_phone.png'), full_page=False)
        ph.locator('.chat-emoji-btn').click()
        ph2 = person(390, 844, phone=True)
        ph2.goto(BASE + '/app'); ph2.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [ad.evaluate("localStorage.getItem('cupel.session')")])
        ph2.goto(BASE + '/app#support'); ph2.reload(); ph2.wait_for_selector('.sup-row', timeout=10000); settle(ph2)
        check('the support inbox fits a phone', ph2.evaluate('document.documentElement.scrollWidth') <= 392, ph2.evaluate('document.documentElement.scrollWidth'))
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.11 BROWSER TESTS PASSED ({passed})')
