# Cupel 2.9 end to end in Chrome, with a stand-in reviewer for frontier-task bundles.
# The public /frontier page lists the 36 briefs and live counts and links the bundle template; the template downloads and is a valid
# bundle; an expert opens Frontier tasks, filters briefs by domain, picks "Build this", uploads the template zip, sees a layout refusal for
# a broken zip, sees the review arrive; Cupel's Admin -> Frontier tasks records agent trials until the task is frontier-hard, accepts it and
# records a sale; the expert sees the sale and the earning; it fits a phone; no errors.
# Run: python3 test/v29_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import io, json, os, pathlib, subprocess, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8803; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e29'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT,
                       env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_FAKE_FRONTIER': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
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
TMP = pathlib.Path('/tmp/cupel_v29'); TMP.mkdir(exist_ok=True)
errors = []
try:
    # the template, as the site serves it
    tpl = urllib.request.urlopen(BASE + '/frontier-bundle-template.zip').read()
    names = zipfile.ZipFile(io.BytesIO(tpl)).namelist()
    check('the bundle template downloads as a zip with the full layout under one folder',
          all('frontier-task/' + f in names for f in ['instruction.md', 'task.toml', 'README.md', 'environment/Dockerfile', 'tests/test.sh', 'tests/Dockerfile', 'solution/solve.sh', 'authoring/VALIDATION.md']), names)
    (TMP / 'good.zip').write_bytes(tpl)
    bad = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(tpl)) as zin, zipfile.ZipFile(bad, 'w') as zout:
        for n in zin.namelist():
            if not n.endswith('solution/solve.sh'): zout.writestr(n, zin.read(n))
    (TMP / 'broken.zip').write_bytes(bad.getvalue())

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

        # ===== the public page =====
        site = person()
        site.goto(BASE + '/frontier'); site.wait_for_selector('h1')
        site.wait_for_function("document.getElementById('nBr').textContent === '36'", timeout=5000)
        txt = site.inner_text('main')
        check('the public page explains the offer to AI companies and experts, lists 36 briefs in 12 domains and shows live counts',
              site.locator('ul.briefs li').count() == 36 and site.locator('main h3').count() == 12 and 'For AI companies' in txt and 'For experts' in txt and '60% of every sale' in txt
              and 'claude-fable-5-2' in txt and site.locator('a[href="/frontier-bundle-template.zip"]').count() >= 1, txt[:300])
        site.locator('ul.briefs summary').first.click()
        check('a brief opens to show the problem, the deliverable, what the verifier decides and the limits',
              all(k in site.locator('ul.briefs details').first.inner_text() for k in ['The problem.', 'What the agent builds.', 'What the verifier decides.', 'Why agents fail.', 'Limits.']))
        site.screenshot(path=str(OUT / 'v29_frontier_page.png'), full_page=False)

        # ===== the expert =====
        ex = person()
        signup(ex, 'Wanjiku Expert', 'wanjiku@cupel.test')
        check('every signed-in person has a Frontier tasks tab', ex.locator('#tabrow a[href="#frontier"]').count() == 1)
        go(ex, '#frontier')
        check('the tab shows the upload form and the 36 briefs', ex.locator('form[data-form="frontierUpload"]').count() == 1 and ex.locator('#main details.slip').count() == 36)
        ex.click('#main .subnav a[href="#frontier/astronomy"]'); settle(ex)
        check('briefs filter by domain', ex.locator('#main details.slip').count() == 3 and 'FB-AST-01' in ex.inner_text('#main'))
        ex.locator('#main details.slip summary').first.click()
        ex.locator('#main details.slip button[data-act="fBuild"]').first.click(); ex.wait_for_timeout(300)
        f = '#fUpload '
        check('"Build this" fills in the domain and the brief', ex.eval_on_selector(f + 'select[name=domain]', 'e => e.value') == 'astronomy' and ex.eval_on_selector(f + 'select[name=brief_id]', 'e => e.selectedOptions[0].textContent').startswith('FB-AST-01'))
        check('only that domain\'s briefs can be chosen', ex.eval_on_selector_all(f + 'select[name=brief_id] option', 'os => os.filter(o => !o.hidden && o.value).length') == 3)
        def fill_upload(path, title):
            ex.set_input_files(f + 'input[name=zip]', str(path)); ex.fill(f + 'input[name=title]', title)
            for cb in ex.locator(f + 'fieldset input[type=checkbox]').all(): cb.check()
            ex.check(f + 'input[name=ai_used][value=no]')
        fill_upload(TMP / 'broken.zip', 'Exact ledger sums')
        ex.click(f + 'button.btn'); ex.wait_for_selector(f + '.err li', timeout=8000)
        check('a broken bundle is refused on the page with the exact list of what to fix', 'Missing solution/solve.sh.' in ex.inner_text(f + '.err') and psql('select count(*) from app.frontier_tasks') == '0', ex.inner_text(f + '.err'))
        fill_upload(TMP / 'good.zip', 'Exact ledger sums')
        ex.click(f + 'button.btn'); ex.wait_for_selector('#main h2:has-text("Your tasks")', timeout=10000); settle(ex)
        go(ex, '#frontier')
        slip = ex.locator('#main .slip').first; t = slip.inner_text()
        check('the uploaded bundle is reviewed at once (here) and shows the review and the next step', 'FT-0001: Exact ledger sums' in t and 'Review passed: agent trials' in t and 'Expert level 5 of 5' in t
              and 'A careful, well-isolated bundle.' in t and 'stand-in notes' not in t and 'FB-AST-01' in t, t[:600])
        ex.screenshot(path=str(OUT / 'v29_expert_task.png'), full_page=False)
        with ex.expect_download() as dl: slip.locator('button[data-act="fDownload"]').click()
        dpath = TMP / 'downloaded.zip'; dl.value.save_as(str(dpath))
        check('the expert downloads exactly the bundle they uploaded', dpath.read_bytes() == tpl)

        # ===== Cupel =====
        ad = person()
        signup(ad, 'Peter Owner', 'admin@cupel.test')
        go(ad, '#admin/frontier')
        t = ad.inner_text('#main')
        check('Admin -> Frontier tasks shows the task with the author, Cupel\'s notes and the cost', 'FT-0001: Exact ledger sums' in t and 'wanjiku@cupel.test' in t and 'stand-in notes for Cupel' in t and '$0.52' in t, t[t.find('FT-0001'):][:500])   # 2.9.2: Claude 50 cents + DeepSeek 2
        fm = 'form[data-form="fTrials"] '
        ad.fill(fm + 'input[name=agent]', 'terminus-2'); ad.fill(fm + 'input[name=fail]', '3'); ad.fill(fm + 'input[name=cost]', '45'); ad.fill(fm + 'input[name=minutes]', '240')
        ad.click(fm + 'button.btn'); settle(ad)
        check('three failed trials by the solver model make the task frontier-hard', 'Frontier-hard' in ad.inner_text('#main .slip >> nth=0') or 'Frontier-hard' in ad.inner_text('#main'), ad.inner_text('#main')[:800])
        ad.click('button[data-act="fDecide"][data-d="accept"]'); settle(ad)
        check('Cupel accepts it into the catalog', 'In the catalog' in ad.inner_text('#main') and psql("select status from app.frontier_tasks where code = 'FT-0001'") == 'accepted')
        fs = 'form[data-form="fSale"] '
        ad.fill(fs + 'input[name=buyer]', 'Lab A'); ad.fill(fs + 'input[name=reference]', 'PP-1'); ad.fill(fs + 'textarea[name=items]', 'FT-0001 1500')
        ad.click(fs + 'button.btn'); settle(ad)
        check('a sale is recorded and the author\'s 60% becomes an earning', 'Lab A' in ad.inner_text('#main') and psql("select amount_cents from app.task_earnings where frontier_item_id is not null") == '90000')
        ad.screenshot(path=str(OUT / 'v29_admin.png'), full_page=False)
        site.goto(BASE + '/frontier'); site.wait_for_function("document.getElementById('nAcc').textContent === '1'", timeout=5000)
        check('the public page counts the accepted task', site.inner_text('#nAcc') == '1')

        go(ex, '#frontier')
        t = ex.inner_text('#main .slip >> nth=0')
        check('the expert sees the trials, the catalog and what they earned', 'In the catalog' in t and 'terminus-2' in t and 'Sold 1 time(s).' in t and '$900.00' in t, t[:700])

        # ===== on a phone =====
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [ex.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#frontier'); ph.reload(); ph.wait_for_selector('#tabrow a', timeout=10000); settle(ph)
        w = ph.evaluate('document.documentElement.scrollWidth')
        check('Frontier tasks fits a phone', w <= 392, w)
        ph.goto(BASE + '/frontier'); ph.wait_for_selector('h1')
        check('the public page fits a phone', ph.evaluate('document.documentElement.scrollWidth') <= 392)
        ph.screenshot(path=str(OUT / 'v29_phone.png'), full_page=False)
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9 BROWSER TESTS PASSED ({passed})')
