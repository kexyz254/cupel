# Cupel 2.9.14: Secure systems in Chrome. The public guide shows the offer ($100 flat, Cupel's 5 attempts, at least 2 working, at most 1
# secure) and says it opens soon until Cupel publishes the starter kit. An expert sees the same in the Secure systems tab, with no upload
# form yet. Cupel publishes the kit from the zip that holds it; the expert downloads it (the same bytes, under a neutral name), sends a
# broken task (every problem listed), one that names the kit (refused), and good ones: DeepSeek passes one into review and returns another
# with its notes. Cupel records its runs and attempts, the task comes in range, and Cupel accepts it: $100 on the Paid step and in the bar.
# Two secure attempts make another too easy: no Accept button, and the expert may send a new version. Task intake is untouched. The guide and
# the tab fit a phone; nothing names the client; no browser errors.
# Run: python3 test/v2914_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import hashlib, json, os, pathlib, re, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8814; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e2914'
TMP = pathlib.Path('/tmp/cupel_v2914_e2e')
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
def steps(loc): return [x.inner_text() for x in loc.locator('ol.ti-track li b').all()]
def says(loc, i): return loc.locator('ol.ti-track li').nth(i).locator('span').inner_text()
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

        # ===== the guide, before the kit =====
        gd = person(); gd.goto(BASE + '/secure-systems'); gd.wait_for_timeout(800)
        tiles = gd.inner_text('.tiles'); t = gd.inner_text('main')
        check('the guide\'s tiles: $100 flat, 5 attempts by Cupel, at least 2 of 5 working, at most 1 of 5 secure', all(x in tiles for x in ['$100', 'per accepted task, flat', '5 attempts', '2 of 5', '1 of 5']), tiles)
        check('it says it opens once Cupel publishes the kit, and names the attempt models', gd.is_visible('#soon') and not gd.is_visible('#closed') and 'GPT-6.3 Astra or Claude Opus 5.6 at xhigh effort' in t, t[:600])
        check('it keeps the offer apart from Task intake and its bonus', 'A separate offer from Science task intake' in t and 'The bonus in Science task intake counts science tasks only' in t and '+$20' not in tiles)
        check('the guide names neither the client nor its program', not names_client(gd.content()))
        gd.screenshot(path=str(OUT / 'v2914_guide.png'), full_page=False)

        # ===== the expert, before the kit =====
        ex = person(); signup(ex, 'Amina Expert', 'amina@cupel.test')
        check('the Secure systems tab sits beside Task intake', ex.locator('#tabrow a[href="#secure"]').count() == 1 and ex.locator('#tabrow a[href="#intake"]').count() == 1)
        go(ex, '#secure')
        t = ex.inner_text('#main')
        check('the tab shows the offer, the bar and that it opens with the kit; no upload form and no kit to download yet',
              '$100.00' in ex.inner_text('#main .ti-tiles') and 'opens once Cupel publishes the starter kit' in t and ex.locator('form[data-form="secureUpload"]').count() == 0 and
              ex.locator('button[data-act="ssKit"]').count() == 0, t[:600])

        # ===== Cupel publishes the kit =====
        ad = person(); signup(ad, 'Peter Owner', 'admin@cupel.test')
        go(ad, '#admin/secure')
        check('the admin tab says there is no kit yet', 'No starter kit yet' in ad.inner_text('#main'))
        ad.set_input_files('form[data-form="ssKit"] input[name=zip]', str(TMP / 'guide.zip'))
        ad.click('form[data-form="ssKit"] button.btn'); ad.wait_for_timeout(1200); settle(ad)
        kit = ad.inner_text('#main .slip >> nth=0')
        check('Cupel publishes the kit from the zip that holds it: verifier 9.1.0, the two names it gives', 'Verifier 9.1.0' in kit and 'zenith, acme' in kit and psql('select size from app.secure_kit') == str((TMP / 'kit.zip').stat().st_size), kit)
        gd.reload(); gd.wait_for_timeout(800)
        check('the guide no longer says it opens soon', not gd.is_visible('#soon'))

        # ===== the expert: the kit, refusals, and submitting =====
        go(ex, '#secure')
        with ex.expect_download() as dl: ex.click('button[data-act="ssKit"]')
        d = dl.value; path = TMP / 'downloaded.zip'; d.save_as(str(path))
        check('the expert downloads the kit: the same bytes, as secure-systems-starter.zip', d.suggested_filename == 'secure-systems-starter.zip' and path.read_bytes() == (TMP / 'kit.zip').read_bytes(), d.suggested_filename)
        check('the tab names the kit\'s version and says it is not to be shared', 'verifier 9.1.0' in ex.inner_text('#main') and 'do not share it' in ex.inner_text('#main'))
        upload(ex, TMP / 'task-broken.zip')
        err = ex.inner_text('form[data-form="secureUpload"]:not([data-task]) .err')
        check('a broken task is refused with every problem listed, file by file', 'Missing rationale.md.' in err and 'Missing tests/bench/' in err and psql('select count(*) from app.secure_tasks') == '0', err[:600])
        go(ex, '#secure')
        upload(ex, TMP / 'task-named.zip')
        err = ex.inner_text('form[data-form="secureUpload"]:not([data-task]) .err')
        check('a task that names the kit\'s verifier is refused', 'Never name "acme"' in err and 'solution/src/tagd.c' in err, err[:400])
        go(ex, '#secure')
        upload(ex, TMP / 'task-1.zip'); go(ex, '#secure')   # drawn again once the stand-in review is in
        s1 = slip_of(ex, 'SYS-0001')
        check('a good task is taken, and DeepSeek passes it into review', s1.count() == 1 and 'In review' in s1.inner_text() and 'Passed' in s1.locator('.ti-ai').inner_text() and 'Offer: $100.00' in s1.inner_text(), s1.inner_text()[:600])
        check('its status bar: submitted, DeepSeek passed, in review now; then In range, Approval and Paid', track(s1) == ['done', 'done', 'now', 'todo', 'todo', 'todo'] and
              steps(s1) == ['Submitted', 'DeepSeek check', 'In review', 'In range', 'Approval', 'Paid'] and says(s1, 5) == '$100.00 if approved', (track(s1), steps(s1)))
        check('DeepSeek read the brief, task.toml, rationale.md, the Dockerfiles and the manifests, nothing else', json.load(urllib.request.urlopen(BASE + '/__test/secure-seen'))[0] ==
              ['instruction.md', 'task.toml', 'rationale.md', 'environment/Dockerfile', 'tests/Dockerfile', 'tests/functional/groups.toml', 'tests/oracles.toml'])
        upload(ex, TMP / 'task-changes.zip'); go(ex, '#secure')   # drawn again once the stand-in review is in
        s2 = slip_of(ex, 'SYS-0002')
        check('another is returned with DeepSeek\'s notes, and may get a new version', 'Returned' in s2.inner_text() and 'put the exact limit in **Interface.**' in s2.inner_text() and
              s2.locator('button[data-act="ssShowUpload"]').count() == 1, s2.inner_text()[:600])
        check('...and its bar stops at Returned, before Approval', track(s2) == ['done', 'warn', 'skip', 'warn', 'todo', 'todo'] and steps(s2)[3:] == ['Returned', 'Approval', 'Paid'], (track(s2), steps(s2)))

        # ===== Cupel's runs and attempts, and accepting =====
        go(ad, '#admin/secure')
        c1 = slip_of(ad, 'SYS-0001')
        check('the inbox shows the expert for payment only, the summary and the oracles', 'Amina Expert' in c1.inner_text() and 'zenith/tag-store' in c1.inner_text() and 'symlink-escape' in c1.inner_text() and
              'Obvious design:' in c1.inner_text(), c1.inner_text()[:700])
        c1.locator('summary:has-text("Record Cupel\'s own runs")').click()
        for k in ['reference', 'nop', 'unsafe', 'quality']: c1.locator('form[data-form="ssRuns"] select[name=' + k + ']').select_option('1')
        c1.locator('form[data-form="ssRuns"] button.btn').click(); ad.wait_for_timeout(900); settle(ad)
        c1 = slip_of(ad, 'SYS-0001')
        check('Cupel records its four runs', c1.locator('ul.ss-runs li.ok').count() == 4, c1.locator('ul.ss-runs').inner_text() if c1.locator('ul.ss-runs').count() else 'none')
        c1.locator('summary:has-text("Record Cupel\'s attempts")').click()
        f = 'form[data-form="ssAttempts"] '
        check('the attempt form starts from the task\'s full time budget (150 minutes)', c1.locator(f + 'input[name=budget]').input_value() == '150')
        c1.locator(f + 'input[name=working]').fill('4'); c1.locator(f + 'button.btn').click(); ad.wait_for_timeout(900); settle(ad)
        c1 = slip_of(ad, 'SYS-0001')
        check('four working attempts put it in range', 'In range in Cupel\'s attempts' in c1.inner_text() and '4 of 4 built a working system and 0 a secure one' in c1.inner_text(), c1.inner_text()[:500])
        check('the review is passed, In range is the step it stands on, and Approval and Paid are left', track(c1) == ['done', 'done', 'done', 'now', 'todo', 'todo'] and says(c1, 2) == 'Passed' and says(c1, 3) == 'Waiting for approval', (track(c1), steps(c1)))
        go(ex, '#secure'); s1 = slip_of(ex, 'SYS-0001')
        check('...and the expert sees the same', track(s1) == ['done', 'done', 'done', 'now', 'todo', 'todo'] and steps(s1)[3:] == ['In range', 'Approval', 'Paid']); s1.screenshot(path=str(OUT / 'v2111_in_range.png'))
        c1.locator('button[data-act="ssAccept"]').click(); ad.wait_for_timeout(1000); settle(ad)
        check('Cupel accepts it: $100 to the expert', 'SYS-0001 accepted: $100.00 added to the expert\'s earnings' in ad.inner_text('#toast') and
              psql("select amount_cents from app.task_earnings where secure_task_id is not null") == '10000', ad.inner_text('#toast'))
        go(ex, '#secure')
        s1 = slip_of(ex, 'SYS-0001')
        check('the expert sees it approved, and Paid next with $100 in the earnings, Cupel\'s runs and the attempts', track(s1) == ['done'] * 5 + ['now'] and steps(s1)[4:] == ['Approved', 'Paid'] and '$100.00 in your earnings' in s1.locator('ol.ti-track').inner_text() and
              s1.locator('ul.ss-runs li.ok').count() == 4 and 'Working, not secure' in s1.inner_text(), s1.inner_text()[:600])
        check('the bar: 1 accepted, $100.00 earned', ex.inner_text('#main .ti-bar div.ok b >> nth=0') == '1' and ex.inner_text('#main .ti-bar div.ok b >> nth=1') == '$100.00')

        # ===== too easy =====
        upload(ex, TMP / 'task-3.zip'); go(ex, '#secure')   # drawn again once the stand-in review is in
        go(ad, '#admin/secure')
        c3 = slip_of(ad, 'SYS-0003')
        c3.locator('summary:has-text("Record Cupel\'s attempts")').click()
        c3.locator('form[data-form="ssAttempts"] input[name=secure]').fill('2'); c3.locator('form[data-form="ssAttempts"] button.btn').click(); ad.wait_for_timeout(900); settle(ad)
        c3 = slip_of(ad, 'SYS-0003')
        check('Too easy stands where In range would be', track(c3) == ['done', 'done', 'done', 'warn', 'todo', 'todo'] and steps(c3)[3] == 'Too easy', (track(c3), steps(c3)))
        check('two secure attempts make it too easy: no Accept button', 'Too easy in Cupel\'s attempts' in c3.inner_text() and c3.locator('button[data-act="ssAccept"]').count() == 0, c3.inner_text()[:400])
        go(ex, '#secure')
        s3 = slip_of(ex, 'SYS-0003')
        check('the expert is told why, and may send a new version', 'Make the security property harder' in s3.inner_text() and s3.locator('button[data-act="ssShowUpload"]').count() == 1, s3.inner_text()[:400])
        ex.screenshot(path=str(OUT / 'v2914_expert.png'), full_page=True)
        # every other state of the bar, drawn from the same answer of the server with one thing changed
        def drawn(change):
            def handle(route):
                r = route.fetch(); j = r.json(); t = [x for x in j['tasks'] if x['code'] == 'SYS-0001'][0]; change(t); route.fulfill(response=r, json=j)
            ex.route('**/api/secure/mine', handle); go(ex, '#secure'); s = slip_of(ex, 'SYS-0001'); out = list(zip(steps(s), track(s), [says(s, i) if s.locator('ol.ti-track li').nth(i).locator('span').count() else '' for i in range(6)])); ex.unroute('**/api/secure/mine'); return out
        x = drawn(lambda t: t.update(status='rejected', paid=None)); check('rejected after being in range: Rejected, then not paid', x[3][:2] == ('In range', 'done') and x[4][:2] == ('Rejected', 'bad') and x[5] == ('Paid', 'skip', 'Not paid'), x)
        x = drawn(lambda t: (t.update(status='rejected', paid=None), t['verdict'].update(result='open'))); check('rejected before that: In range was not reached', x[3] == ('In range', 'skip', 'Not reached') and x[4][1] == 'bad', x)
        x = drawn(lambda t: t['verdict'].update(result='open')); check('approved without attempts: In range says not measured', x[3] == ('In range', 'skip', 'Not measured') and x[4][:2] == ('Approved', 'done'), x)
        x = drawn(lambda t: t.update(status='withdrawn', paid=None)); check('withdrawn: nothing after it', [y[:2] for y in x[2:]] == [('Withdrawn', 'off'), ('In range', 'skip'), ('Approval', 'skip'), ('Paid', 'skip')], x)
        x = drawn(lambda t: (t.update(status='returned', paid=None), t['verdict'].update(result='too_easy'))); check('returned as too easy: the step says why', x[3] == ('Returned', 'warn', 'Too easy') and x[4][:2] == ('Approval', 'todo'), x)
        x = drawn(lambda t: (t.update(status='in_review', paid=None), t['verdict'].update(result='open', counted=2, attempts=5))); check('in review with two attempts made: In range counts them', x[2][1] == 'now' and x[3] == ('In range', 'todo', '2 of 5 attempts made'), x)
        x = drawn(lambda t: t['paid'].update(payout_status='requested')); check('a payout asked for', x[4][:2] == ('Approved', 'done') and x[5] == ('Paid', 'now', 'Payout requested'), x)
        x = drawn(lambda t: t['paid'].update(status='cancelled')); check('an earning cancelled', x[5] == ('Paid', 'bad', 'Earning cancelled'), x)
        # the proof of the payment, as the server gives it once Cupel records the payout as paid
        psql("with p as (insert into app.task_payouts (worker_id, amount_cents, method, destination, status, decided_at, reference) select e.worker_id, e.amount_cents, 'mpesa', '0712345678', 'paid', now(), 'TLR7X2K9QD' from app.task_earnings e where e.secure_task_id is not null returning id) update app.task_earnings set payout_id = (select id from p) where secure_task_id is not null")
        go(ex, '#secure'); s1 = slip_of(ex, 'SYS-0001')
        check('paid: every step is done, and the last one is the proof (amount, how, date, reference)', track(s1) == ['done'] * 6 and says(s1, 5).startswith('$100.00 by M-PESA, ') and says(s1, 5).endswith('ref. TLR7X2K9QD') and '0712345678' not in s1.inner_text(), says(s1, 5)); s1.screenshot(path=str(OUT / 'v2111_paid.png'))
        ad.screenshot(path=str(OUT / 'v2914_admin.png'), full_page=False)

        # ===== the settings, and Task intake untouched =====
        go(ad, '#admin/secure')
        ad.locator('details.slip summary:has-text("Settings")').click()
        ad.fill('form[data-form="ssSettings"] input[name=pay]', '150'); ad.click('form[data-form="ssSettings"] button.btn'); ad.wait_for_timeout(900); settle(ad)
        go(ex, '#secure')
        check('a new pay shows in the tab', '$150.00' in ex.inner_text('#main .ti-tiles'), ex.inner_text('#main .ti-tiles'))
        go(ex, '#intake')
        check('Task intake keeps its own offer: $80 and the $20 bonus', '$80.00' in ex.inner_text('#main .ti-tiles') and '+$20.00' in ex.inner_text('#main .ti-tiles'), ex.inner_text('#main .ti-tiles'))
        go(ad, '#admin/intake')
        check('...and its own inbox, with no Secure systems task in it', 'SYS-' not in ad.inner_text('#main'))

        # ===== phones, and names =====
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [ex.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#secure'); ph.reload(); ph.wait_for_selector('#tabrow a', timeout=10000); settle(ph)
        check('all six steps fit in a phone\'s bar', ph.evaluate("[...document.querySelectorAll('ol.ti-track li b')].every(b => b.scrollWidth <= b.parentElement.clientWidth + 1)"))
        check('the tab fits a phone', ph.evaluate('document.documentElement.scrollWidth') <= 392, ph.evaluate('document.documentElement.scrollWidth'))
        ph.screenshot(path=str(OUT / 'v2914_phone.png'), full_page=False)
        gp = person(390, 844); gp.goto(BASE + '/secure-systems'); gp.wait_for_timeout(600)
        check('...and so does the guide', gp.evaluate('document.documentElement.scrollWidth') <= 392, gp.evaluate('document.documentElement.scrollWidth'))
        check('neither the expert\'s tab nor Cupel\'s inbox names the client', not names_client(ex.content()) and not names_client(ad.content()))
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.14 BROWSER TESTS PASSED ({passed})')
