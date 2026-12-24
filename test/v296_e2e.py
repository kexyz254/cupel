# Cupel 2.9.6: Task intake end to end in Chrome. The public guide (/intake) explains the offer, what Cupel looks for, the steps, the task
# instructions file by file, the probe, the review and payment, with the rule filled in from the live settings. A contributor opens Task
# intake, reads the offer tiles and the before-you-send checklist, sends a task the check
# refuses (author details), then a good one; sees it New with its instructions and the evidence of the Astra attempts. Cupel's Admin -> Task
# intake shows the task with the instructions and the evidence (excerpts and whole logs), marks it In review (the contributor sees that),
# accepts it (the contributor sees Accepted and the $80 earning), and rejects a second task with a reason. It fits a phone; no errors.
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
def track(loc): return [x.get_attribute('class') for x in loc.locator('ol.ti-track li').all()]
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
            z.writestr(f'intake-task/authoring/evidence/probe/trial-{k}.log', f'[harbor] trial {k}: gpt-6.3-astra, effort xhigh, budget 240 min\n' + middle +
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

        # ===== the public guide =====
        psql('update app.task_settings set intake_pay_cents = 9000 where id')
        gd = person()
        gd.goto(BASE + '/intake'); gd.wait_for_selector('h1')
        for _ in range(40):
            if '$90' in gd.inner_text('.tiles'): break
            gd.wait_for_timeout(100)
        t = gd.inner_text('main')
        check('the guide has every section: what Cupel looks for, the steps, the task instructions, the probe, review, payment, questions',
              all(h in t for h in ['What Cupel looks for', 'The sample task', 'How to submit a task', 'The bundle', 'task.toml', 'The difficulty probe', 'Review', 'Payment and ownership', 'Questions']), t[:400])
        check('the task instructions cover every file of the zip', gd.locator('#layout ~ .tbl-wrap tbody tr').count() == 7 and all(f in t for f in ['instruction.md', 'task.toml', 'environment/', 'tests/', 'solution/', 'authoring/']))
        check('2.9.9: the guide shows the bundle as a tree, with the controls and the methods file', 'shortcut/solve.sh' in gd.inner_text('pre.tree') and 'published-answer' in gd.inner_text('pre.tree') and '/app/METHODS.md' in t)
        check('2.9.9: task.toml lists the author fields to leave out, and the task fields to fill in', all(x in t for x in ['relevant_experience', 'conflicts_of_interest', 'research_question', 'expert_result', 'difficulty_explanation']))
        check('2.9.9: the guide offers the sample task and explains what DeepSeek checks', gd.locator('a[href="/intake-sample-task.zip"]').count() >= 3 and 'DeepSeek reads what the agent sees' in t and 'never tests/, solution/ or authoring/' in t, t[-1500:])
        sz = urllib.request.urlopen(BASE + '/intake-sample-task.zip').read()
        check('2.9.9: the sample task downloads (a zip with the full bundle)', sz[:2] == b'PK' and len(sz) > 30000 and b'lens-time-delay/solution/controls/near-copy/solve.sh' in sz, len(sz))
        check('the rule and the pay are filled in from the live settings ($90 here)', '$90' in gd.inner_text('.tiles') and 'gpt-6.3-astra' in t and 'claude-opus-5-6' in t and '4 hours' in t and '4 of 8' in gd.inner_text('.tiles') and '+$20' in gd.inner_text('.tiles'), gd.inner_text('.tiles'))
        check('2.9.7: the guide names the four domains Cupel takes for now', 'Domains for now: Scientific computing, Astronomy, Astrophysics, Physics.' in t, t[:600])
        check('the guide links the workspace and the template', gd.locator('a[href="/app#intake"]').count() >= 2 and gd.locator('a[href="/intake-bundle-template.zip"]').count() >= 2)
        gd.screenshot(path=str(OUT / 'v296_guide.png'), full_page=True)
        psql('update app.task_settings set intake_pay_cents = 8000 where id')

        # ===== the contributor =====
        co = person()
        signup(co, 'Amina Contributor', 'amina@cupel.test')
        check('every signed-in person has a Task intake tab', co.locator('#tabrow a[href="#intake"]').count() == 1)
        go(co, '#intake')
        t = co.inner_text('#main')
        tiles = co.inner_text('#main .ti-tiles')
        check('2.9.10: the panel opens with the offer as tiles: $80, +$20 bonus every 3, GPT-6.3 Astra or Claude Opus 5.6 at xhigh, 4 hours per trial, at most 4 of 8',
              all(x in tiles for x in ['$80.00', '+$20.00', 'every 3 accepted', 'GPT-6.3 Astra or Claude Opus 5.6', 'xhigh', '4 hours', '4 of 8']), tiles)
        check('...a link to the guide and the template, and the task instructions as a before-you-send checklist',
              co.locator('#main a[href="/intake"]').count() >= 1 and co.locator('#main a[href="/intake-bundle-template.zip"]').count() >= 1 and
              co.locator('#main .ti-check li').count() == 8 and 'No names, emails or other author details' in t, t[:800])
        f = 'form[data-form="intakeUpload"] '
        check('2.9.7: the tab shows the four domains, and the upload asks for one of them', co.locator('#main .ti-domains .ti-chip').count() == 4 and
              co.locator(f + 'input[name=domain]').count() == 4, co.inner_text('#main .ti-domains'))
        def fill_upload(path):
            co.check(f + 'input[name=domain][value="Astronomy"]', force=True); co.fill(f + 'input[name=name]', 'decay-dead-time')
            co.set_input_files(f + 'input[name=zip]', str(path))
            for cb in co.locator(f + 'fieldset input[type=checkbox]').all(): cb.check()
            co.check(f + 'input[name=ai_used][value=no]')
        fill_upload(TMP / 'authors.zip')
        check('the declarations include the outright sale for the offer', '$80.00' in co.inner_text(f + 'fieldset'))
        co.click(f + 'button.btn'); co.wait_for_selector(f + '.err li', timeout=8000)
        check('a task with author details is refused on the page, saying what to remove', 'author details (task.authors)' in co.inner_text(f + '.err') and psql('select count(*) from app.intake_tasks') == '0', co.inner_text(f + '.err'))
        fill_upload(TMP / 'good.zip')
        check('2.9.8: the button reads Submit task', co.inner_text(f + 'button.btn').strip() == 'Submit task', co.inner_text(f + 'button.btn'))
        co.click(f + 'button.btn'); co.wait_for_selector('#main h2:has-text("Your submitted tasks")', timeout=10000); settle(co)
        go(co, '#intake')
        slip = co.locator('#main .slip').filter(has_text='TI-0001').first; t = slip.inner_text()
        check('the task shows as New, with its offer', 'TI-0001' in t and 'New: waiting for review' in t and 'Offer: $80.00' in t and 'submitted ' in t, t[:500])
        check('2.9.8: its status bar: submitted, waiting for review, no decision yet, $80 if accepted', track(slip) == ['done', 'skip', 'now', 'todo', 'todo'] and
              'Waiting for Cupel' in slip.locator('ol.ti-track').inner_text() and '$80.00 if accepted' in slip.locator('ol.ti-track').inner_text() and slip.locator('ol.ti-track li[aria-current="step"]').count() == 1, (track(slip), slip.locator('ol.ti-track').inner_text()))
        check('2.9.8: the bar over the tasks counts one waiting for review', co.inner_text('#main .ti-bar .wait b') == '1' and co.locator('#main .ti-bar .zero').count() == 5, co.inner_text('#main .ti-bar'))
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
        check('the inbox counts tasks by status', ad.inner_text('#main .ti-stat[data-s="submitted"]').startswith('1'), ad.inner_text('#main .ti-stats'))
        check('2.9.8: the inbox shows the task\'s status bar too', track(card) == ['done', 'skip', 'now', 'todo', 'todo'] and 'submitted ' in t, track(card))
        ad.screenshot(path=str(OUT / 'v296_admin_inbox.png'), full_page=True)
        card.locator('button[data-act="tiReview"]').click(); ad.wait_for_timeout(600); settle(ad)
        card = ad.locator('#main .slip').filter(has_text='TI-0001').first
        check('Mark in review', 'In review' in card.inner_text() and card.locator('button[data-act="tiReview"]').count() == 0, card.inner_text()[:300])
        go(co, '#intake')
        slip = co.locator('#main .slip').filter(has_text='TI-0001').first
        check('the contributor sees In review', 'In review' in slip.inner_text())
        check('2.9.8: ...and the status bar says Cupel is reviewing it', track(slip) == ['done', 'skip', 'now', 'todo', 'todo'] and 'Cupel is reviewing it' in slip.locator('ol.ti-track').inner_text(), slip.locator('ol.ti-track').inner_text())
        card.locator('button[data-act="tiAccept"]').click(); ad.wait_for_timeout(600); settle(ad)
        card = ad.locator('#main .slip').filter(has_text='TI-0001').first
        check('Accept pays the offer at once', 'Accepted' in card.inner_text() and '$80.00 earned' in card.inner_text() and
              psql("select amount_cents || ' ' || status from app.task_earnings where intake_task_id is not null") == '8000 available', card.inner_text()[:300])
        go(co, '#intake')
        t = co.inner_text('#main')
        check('the contributor sees Accepted and the $80 in their earnings', 'Accepted.' in t and '$80.00 was added to your earnings' in t, t[:600])
        slip = co.locator('#main .slip').filter(has_text='TI-0001').first
        check('2.9.8: the status bar: accepted, $80 in their earnings', track(slip) == ['done', 'skip', 'done', 'done', 'now'] and '$80.00 in your earnings' in slip.locator('ol.ti-track').inner_text(), (track(slip), slip.locator('ol.ti-track').inner_text()))
        check('2.9.8: the bar over the tasks: 1 accepted, $80.00 earned', co.inner_text('#main .ti-bar div.ok b >> nth=0') == '1' and co.inner_text('#main .ti-bar div.ok b >> nth=1') == '$80.00', co.inner_text('#main .ti-bar'))
        # a second task, rejected with a reason
        go(co, '#intake'); fill_upload(TMP / 'second.zip'); co.click(f + 'button.btn'); co.wait_for_timeout(800); settle(co)
        go(ad, '#admin/intake')
        card = ad.locator('#main .slip').filter(has_text='TI-0002').first
        card.locator('form[data-form="tiDecideNote"] input[name=note]').fill('The verifier accepts a hard-coded total for case 3.')
        card.locator('form[data-form="tiDecideNote"] button[value="reject"]').click(); ad.wait_for_timeout(600); settle(ad)
        check('Reject with a reason', 'Rejected' in ad.locator('#main .slip').filter(has_text='TI-0002').first.inner_text())
        ad.click('#main .ti-stat[data-s="accepted"]')
        vis = [x for x in ad.locator('#main [data-ti-status]').all() if x.is_visible()]
        check('the status tiles filter the inbox (Accepted shows only TI-0001)', len(vis) == 1 and 'TI-0001' in vis[0].inner_text())
        ad.click('#main .ti-stat[data-s="all"]')
        check('...and All shows every task again', sum(1 for x in ad.locator('#main [data-ti-status]').all() if x.is_visible()) == 2)
        go(co, '#intake')
        t = co.locator('#main .slip').filter(has_text='TI-0002').first.inner_text()
        check('the contributor sees Rejected and the reason', 'Rejected' in t and 'hard-coded total' in t, t[:400])
        slip = co.locator('#main .slip').filter(has_text='TI-0002').first
        check('2.9.8: the status bar ends at Rejected, not paid', track(slip) == ['done', 'skip', 'done', 'bad', 'skip'] and 'Not paid' in slip.locator('ol.ti-track').inner_text(), track(slip))
        check('2.9.8: the bar over the tasks: 1 accepted, 1 rejected, none waiting', co.inner_text('#main .ti-bar .off b') == '1' and co.inner_text('#main .ti-bar .wait b') == '0', co.inner_text('#main .ti-bar'))
        co.locator('#main h2:has-text("Your submitted tasks")').scroll_into_view_if_needed(); co.screenshot(path=str(OUT / 'v298_status_bars.png'), full_page=False)
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [co.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#intake'); ph.reload(); ph.wait_for_selector('#tabrow a', timeout=10000); settle(ph)
        w = ph.evaluate('document.documentElement.scrollWidth')
        check('Task intake fits a phone', w <= 392, w)
        ph.goto(BASE + '/intake'); ph.wait_for_selector('h1')
        check('the guide fits a phone', ph.evaluate('document.documentElement.scrollWidth') <= 392, ph.evaluate('document.documentElement.scrollWidth'))
        ph.screenshot(path=str(OUT / 'v296_phone.png'), full_page=False)
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.6 BROWSER TESTS PASSED ({passed})')
