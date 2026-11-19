# Cupel 2.9.1 end to end in Chrome.
# Cupel's administrator posts a brief from Admin -> Frontier tasks (starting from a copy of an existing one), it appears on the public
# /frontier page at once, edits it and closes it; corrects an uploaded task's title. An expert who leads a client project sees "Post a
# brief" on the Frontier tasks tab, posts one, and can edit only their own; a pod member who is not the lead does not see the form.
# The three frontier starter tasks are listed for a new account with their bundles, and a field with fewer starter tasks than a passport
# needs says so. Everything fits a phone; no browser errors.
# Run: python3 test/v291_e2e.py   (needs the cluster on port 5433, python3 tools/gen_v291_starters.py and python3 build.py)
import json, os, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8804; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e291'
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
def public_count():
    return len(json.load(urllib.request.urlopen(BASE + '/api/frontier/briefs'))['briefs'])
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
        def uid(email): return psql(f"select id from app.profiles where email = '{email}'")

        # ===== the administrator posts, edits and closes a brief =====
        ad = person()
        signup(ad, 'Peter Owner', 'admin@cupel.test')
        go(ad, '#admin/frontier')
        ad.locator('#main details.slip:has(summary:has-text("Post a new brief")) summary').click()
        nf = '#fBriefNew '
        ad.select_option(nf + 'select[data-act-change="fBriefCopy"]', label=ad.eval_on_selector(nf + 'select[data-act-change="fBriefCopy"]', "s => [...s.options].find(o => o.textContent.startsWith('FB-HW-01')).textContent"))
        check('starting from an existing brief copies its domain and text into the form',
              ad.eval_on_selector(nf + 'select[name=domain]', 'e => e.value') == 'hardware' and len(ad.eval_on_selector(nf + 'textarea[name=shape]', 'e => e.value')) >= 200)
        ad.fill(nf + 'input[name=title]', 'Clock-domain crossing checks on a real netlist')
        ad.fill(nf + 'textarea[name=problem]', 'Too short.')
        ad.click(nf + 'button.btn'); ad.wait_for_timeout(600)
        check('a thin brief is refused on the page', ad.inner_text(nf + '.err').strip() != '' and public_count() == 36, ad.inner_text(nf + '.err'))
        ad.fill(nf + 'textarea[name=problem]', 'Design-verification engineers check every clock-domain crossing before tape-out; one missed synchroniser means a silicon respin costing months.')
        ad.click(nf + 'button.btn'); settle(ad)
        check('the administrator posts FB-HW-04 and it is public at once', 'FB-HW-04: Clock-domain crossing checks on a real netlist' in ad.inner_text('#main') and public_count() == 37)
        site = person()
        site.goto(BASE + '/frontier'); site.wait_for_function("document.getElementById('nBr').textContent === '37'", timeout=8000)
        site.wait_for_function("[...document.querySelectorAll('#briefList summary')].some(s => s.textContent.includes('FB-HW-04'))", timeout=8000)
        check('the public page lists the new brief without a rebuild', site.locator('#briefList ul.briefs li').count() == 37)
        hw = ad.locator('#main details.slip:has(summary:has-text("FB-HW-04"))')
        hw.locator('summary').click()
        hw.locator('input[name=title]').fill('Clock-domain crossing checks on real netlists'); hw.locator('form[data-form="fBrief"] button.btn').click(); settle(ad)
        check('the administrator edits it', 'FB-HW-04: Clock-domain crossing checks on real netlists' in ad.inner_text('#main'))
        ad.locator('#main details.slip:has(summary:has-text("FB-HW-04")) summary').click()
        ad.locator('#main details.slip:has(summary:has-text("FB-HW-04")) button[data-act="fBriefOpen"]').click(); settle(ad)
        check('closing it takes it off the public list', public_count() == 36 and 'Closed' in ad.inner_text('#main details.slip:has(summary:has-text("FB-HW-04")) summary'))
        ad.screenshot(path=str(OUT / 'v291_admin_briefs.png'), full_page=False)

        # ===== a project lead posts; a pod member does not see the form =====
        ld = person(); signup(ld, 'Lina Lead', 'lina@cupel.test')
        me_ = person(); signup(me_, 'Omar Member', 'omar@cupel.test')
        L, M, A = uid('lina@cupel.test'), uid('omar@cupel.test'), uid('admin@cupel.test')
        psql(f"""insert into app.expert_profiles(user_id) values ('{L}'), ('{M}') on conflict do nothing;
          insert into app.organizations(id, name, created_by) values ('00000000-0000-4000-8000-0000000002f1', 'Pod Org', '{A}');
          insert into app.projects(id, org_id, title, kind, status) values ('00000000-0000-4000-8000-0000000002f2', '00000000-0000-4000-8000-0000000002f1', 'A running pod', 'project', 'active');
          insert into app.project_members(project_id, expert_id, role, assigned_by) values ('00000000-0000-4000-8000-0000000002f2', '{L}', 'lead', '{A}'), ('00000000-0000-4000-8000-0000000002f2', '{M}', 'expert', '{A}');""")
        go(me_, '#frontier'); me_.reload(); me_.wait_for_selector('#tabrow a', timeout=10000); settle(me_)
        check('a pod member who is not the lead sees no brief form', me_.locator('#main .lead-briefs').count() == 0 and me_.locator('form[data-form="fBrief"]').count() == 0)
        go(ld, '#frontier'); ld.reload(); ld.wait_for_selector('#tabrow a', timeout=10000); settle(ld)
        check('a project lead sees "Post a brief" on the Frontier tasks tab', ld.locator('#main .lead-briefs h2:has-text("Post a brief")').count() == 1)
        ld.locator('#main .lead-briefs details.slip summary').first.click()
        ld.select_option(nf + 'select[data-act-change="fBriefCopy"]', label=ld.eval_on_selector(nf + 'select[data-act-change="fBriefCopy"]', "s => [...s.options].find(o => o.textContent.startsWith('FB-ML-01')).textContent"))
        ld.fill(nf + 'input[name=title]', 'Calibration of a ranking model under label shift')
        ld.click(nf + 'button.btn'); settle(ld)
        lt = ld.inner_text('#main .lead-briefs')
        check('the lead posts FB-ML-04, it is public, and it is listed under "Your briefs" with only their own editable', 'Your briefs' in lt and 'FB-ML-04' in lt and public_count() == 37
              and ld.locator('#main .lead-briefs form[data-form="fBrief"][data-id]').count() == 1, lt[:400])
        go(ad, '#admin/frontier')
        check('the administrator sees who posted it', 'posted by Lina Lead' in ad.inner_text('#main details.slip:has(summary:has-text("FB-ML-04")) summary'))
        ld.screenshot(path=str(OUT / 'v291_lead_brief.png'), full_page=False)

        # ===== the administrator corrects an uploaded task =====
        psql(f"insert into app.frontier_tasks(author_id, domain, title) values ('{M}', 'ml', 'tmp title')")
        go(ad, '#admin/frontier')
        slip = ad.locator('#main .slip:has-text("tmp title")').first
        slip.locator('summary:has-text("Edit the title, domain or brief")').click()
        slip.locator('form[data-form="fTaskEdit"] input[name=title]').fill('Ranking calibration under label shift')
        slip.locator('form[data-form="fTaskEdit"] button.btn').click(); settle(ad)
        check('the administrator corrects a task\'s title', psql("select count(*) from app.frontier_tasks where title = 'Ranking calibration under label shift'") == '1' and 'Ranking calibration under label shift' in ad.inner_text('#main'))

        # ===== the three frontier starter tasks =====
        go(me_, '#tasks')
        t = me_.inner_text('#main')
        check('a new account sees the three frontier starter tasks', all(c in t for c in ['S-0019', 'S-0020', 'S-0021']) and 'Harden a gameable agent-task bundle' in t, t[:300])
        check('a field with fewer starter tasks than a passport needs says so and points to an assessment', 'starter task open in this field so far' in t)
        me_.screenshot(path=str(OUT / 'v291_starters.png'), full_page=False)

        # ===== on a phone =====
        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [ld.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#frontier'); ph.reload(); ph.wait_for_selector('#tabrow a', timeout=10000); settle(ph)
        w = ph.evaluate('document.documentElement.scrollWidth')
        check('the lead\'s Frontier tab with the brief form fits a phone', w <= 392, w)
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.1 BROWSER TESTS PASSED ({passed})')
