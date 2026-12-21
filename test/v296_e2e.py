# Cupel 2.9.6: Task intake end to end in Chrome. A contributor opens Task intake, reads the rule and the $75 offer, sends a task the check
# refuses (author details), then a good one; sees it New with its instructions and the evidence of the Astra attempts. Cupel's Admin -> Task
# intake shows the task with the instructions and the evidence (excerpts and whole logs), marks it In review (the contributor sees that),
# accepts it (the contributor sees Accepted and the $75 earning), and rejects a second task with a reason. It fits a phone; no errors.
# Run: python3 test/v296_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import io, json, os, pathlib, subprocess, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8806; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e296'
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
TMP = pathlib.Path('/tmp/cupel_v296'); TMP.mkdir(exist_ok=True)

# tasks built from the intake template, as the site serves it: a real probe (7 failures, 1 pass) and one log per attempt
tpl = urllib.request.urlopen(BASE + '/intake-bundle-template.zip').read()
def make(path, tweak, toml_extra=''):
    with zipfile.ZipFile(io.BytesIO(tpl)) as zin, zipfile.ZipFile(path, 'w') as z:
        for n in zin.namelist():
            data = zin.read(n)
            if n.endswith('difficulty_probe.json'):
                j = json.loads(data); j.pop('example'); j.pop('note'); j['run_date'] = '2026-12-19'; data = json.dumps(j, indent=2).encode()
            if n.endswith('instruction.md'): data = data + ('\n' + tweak + '\n').encode()
            if n.endswith('task.toml'): data = data.replace(b'[task]\n', ('[task]\n' + toml_extra).encode(), 1)
            z.writestr(n, data)
        for k in range(1, 9):
            middle = ('step ...\n' * 300 + 'MIDDLE-MARKER\n' + 'step ...\n' * 300) if k == 3 else 'step ...\n' * 40   # trial 3's log is long: its excerpt leaves out the middle
            z.writestr(f'intake-task/authoring/probe/trial-{k}.log', f'[harbor] trial {k}: gpt-6.3-astra, effort xhigh, budget 240 min\n' + middle +
                       ('FINAL reward=1 (all cases passed)\n' if k == 3 else 'FINAL reward=0 (hidden case 7: wrong rounding of the ledger total)\n'))
make(TMP / 'good.zip', 'Ledger task one.')
make(TMP / 'second.zip', 'Ledger task two.')
make(TMP / 'authors.zip', 'Ledger task three.', 'authors = [{ name = "Jane Doe" }]\n')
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

        # ===== the contributor =====
        co = person()
        signup(co, 'Amina Contributor', 'amina@cupel.test')
        check('every signed-in person has a Task intake tab', co.locator('#tabrow a[href="#intake"]').count() == 1)
        go(co, '#intake')
        t = co.inner_text('#main')
        check('the panel states the offer and the rule: $75, gpt-6.3-astra at xhigh, 4 hours, at most 3 of 8, the task only',
              '$75.00' in t and 'gpt-6.3-astra' in t and 'xhigh' in t and '4 hours' in t and 'at most 3 of 8' in t and 'No names, emails or other author details' in t and 'In review' in t, t[:800])
        f = 'form[data-form="intakeUpload"] '
        def fill_upload(path):
            co.set_input_files(f + 'input[name=zip]', str(path))
            for cb in co.locator(f + 'fieldset input[type=checkbox]').all(): cb.check()
            co.check(f + 'input[name=ai_used][value=no]')
        fill_upload(TMP / 'authors.zip')
        check('the declarations include the outright sale for the offer', '$75.00' in co.inner_text(f + 'fieldset'))
        co.click(f + 'button.btn'); co.wait_for_selector(f + '.err li', timeout=8000)
        check('a task with author details is refused on the page, saying what to remove', 'author details (task.authors)' in co.inner_text(f + '.err') and psql('select count(*) from app.intake_tasks') == '0', co.inner_text(f + '.err'))
        fill_upload(TMP / 'good.zip')
        co.click(f + 'button.btn'); co.wait_for_selector('#main h2:has-text("Your tasks")', timeout=10000); settle(co)
        go(co, '#intake')
        slip = co.locator('#main .slip').nth(1); t = slip.inner_text()
        check('the task shows as New, with its offer', 'TI-0001' in t and 'New: waiting for review' in t and 'Offer: $75.00' in t, t[:500])
        check('...its instructions and the evidence of the Astra attempts (7 failed, 1 passed)', slip.locator('details.ti-box summary:has-text("Instructions")').count() == 1 and
              'Evidence: the gpt-6.3-astra attempts' in t and '7 failed' in t and slip.locator('table.ti-ev tbody tr').count() == 8, t[:900])
        co.screenshot(path=str(OUT / 'v296_contributor.png'), full_page=True)

        # ===== Cupel =====
        ad = person()
        signup(ad, 'Peter Owner', 'admin@cupel.test')
        go(ad, '#admin/intake')
        card = ad.locator('#main .slip').filter(has_text='TI-0001').first; t = card.inner_text()
        check('the inbox shows the task with the contributor (for payment only), the decision buttons, the instructions open and the evidence',
              'amina@cupel.test' in t and '(for payment only)' in t and card.locator('button[data-act="tiReview"]').count() == 1 and card.locator('button[data-act="tiAccept"]').count() == 1 and
              card.locator('button[value="reject"]').count() == 1 and card.locator('details.ti-box[open]').count() == 1 and 'Ledger task one.' in t and card.locator('table.ti-ev tbody tr').count() == 8, t[:900])
        card.locator('table.ti-ev tbody tr').nth(0).locator('summary:has-text("Excerpt")').click()
        check('an attempt\'s excerpt shows how it ended', 'FINAL reward=0' in card.locator('table.ti-ev tbody tr').nth(0).inner_text())
        row3 = card.locator('table.ti-ev tbody tr').nth(2)
        row3.locator('summary:has-text("Excerpt")').click()
        check('a long log\'s excerpt shows its start and its end, not its middle', 'FINAL reward=1' in row3.inner_text() and 'MIDDLE-MARKER' not in row3.inner_text() and '[...]' in row3.inner_text())
        row3.locator('button[data-act="tiFile"]').click()
        for _ in range(50):
            if 'MIDDLE-MARKER' in row3.inner_text(): break
            ad.wait_for_timeout(200)
        check('"Open the whole log" shows all of it in the panel', 'MIDDLE-MARKER' in row3.inner_text() and 'FINAL reward=1' in row3.inner_text())
        ad.screenshot(path=str(OUT / 'v296_admin_inbox.png'), full_page=True)
        card.locator('button[data-act="tiReview"]').click(); ad.wait_for_timeout(600); settle(ad)
        card = ad.locator('#main .slip').filter(has_text='TI-0001').first
        check('Mark in review', 'In review' in card.inner_text() and card.locator('button[data-act="tiReview"]').count() == 0, card.inner_text()[:300])
        go(co, '#intake')
        check('the contributor sees In review', 'In review' in co.locator('#main .slip').nth(1).inner_text())
        card.locator('button[data-act="tiAccept"]').click(); ad.wait_for_timeout(600); settle(ad)
        card = ad.locator('#main .slip').filter(has_text='TI-0001').first
        check('Accept pays the offer at once', 'Accepted' in card.inner_text() and '$75.00 earned' in card.inner_text() and
              psql("select amount_cents || ' ' || status from app.task_earnings where intake_task_id is not null") == '7500 available', card.inner_text()[:300])
        go(co, '#intake')
        t = co.inner_text('#main')
        check('the contributor sees Accepted and the $75 in their earnings', 'Accepted.' in t and '$75.00 was added to your earnings' in t and 'You have earned $75.00 here.' in t, t[:600])
        # a second task, rejected with a reason
        go(co, '#intake'); fill_upload(TMP / 'second.zip'); co.click(f + 'button.btn'); co.wait_for_timeout(800); settle(co)
        go(ad, '#admin/intake')
        card = ad.locator('#main .slip').filter(has_text='TI-0002').first
        card.locator('form[data-form="tiDecideNote"] input[name=note]').fill('The verifier accepts a hard-coded total for case 3.')
        card.locator('form[data-form="tiDecideNote"] button[value="reject"]').click(); ad.wait_for_timeout(600); settle(ad)
        check('Reject with a reason', 'Rejected' in ad.locator('#main .slip').filter(has_text='TI-0002').first.inner_text())
        go(co, '#intake')
        t = co.locator('#main .slip').filter(has_text='TI-0002').first.inner_text()
        check('the contributor sees Rejected and the reason', 'Rejected' in t and 'hard-coded total' in t, t[:400])
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [co.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#intake'); ph.reload(); ph.wait_for_selector('#tabrow a', timeout=10000); settle(ph)
        w = ph.evaluate('document.documentElement.scrollWidth')
        check('Task intake fits a phone', w <= 392, w)
        ph.screenshot(path=str(OUT / 'v296_phone.png'), full_page=False)
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.6 BROWSER TESTS PASSED ({passed})')
