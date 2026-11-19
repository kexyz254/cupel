# Cupel 2.2 end to end in Chrome, against test/devserver.mjs (the real API on a fresh local database, a stand-in Identity
# and a stand-in first look). Covers: the owner writes and publishes a task; someone without a passport sees the pool but
# cannot claim; a passport holder accepts the terms, claims, runs the checks on a zip that misses a file, submits a good zip
# and gets the first look; the owner reviews with the full first look and accepts; the worker sees the decision and asks
# for an M-PESA payout; the owner records it as paid; the public passport check shows the task; phone width; script errors.
# Run: python3 test/v22_e2e.py   (needs the local cluster on port 5433 and python3 build.py done)
import io, json, os, pathlib, subprocess, sys, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8792; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e22'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), DB, '--reset'], cwd=ROOT, env={**os.environ, 'CUPEL_ADMIN_EMAILS': 'admin@cupel.test', 'CUPEL_FAKE_AI': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(80):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
passed = failed = 0
def check(name, ok, extra=None):
    global passed, failed
    if ok: passed += 1; print('PASS: ' + name)
    else: failed += 1; print('FAIL: ' + name + ('' if extra is None else ' -> ' + str(extra)[:300]))
def psql(sql): return subprocess.check_output(['psql', '-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1', '-Atqc', sql]).decode().strip()
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
def make_zip(path, files):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for n, t in files.items(): z.writestr(n, t)
    return str(path)
bad_zip = make_zip('/tmp/e2e_bad.zip', {'work/solution.py': 'print(1)\n'})
good_zip = make_zip('/tmp/e2e_good.zip', {'work/solution.py': 'import csv\ndef totals(p):\n    out = {}\n    for r in csv.DictReader(open(p)):\n        out[r["customer"]] = out.get(r["customer"], 0) + float(r["amount"])\n    return out\n',
                                          'work/README.md': '# Totals\nRun python solution.py payments.csv\n'})
open('/tmp/e2e_payments.csv', 'w').write('customer,amount\nA,10\nB,5\n')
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
        def signup(pg, name, email):
            pg.goto(BASE + '/app'); pg.wait_for_selector('.auth-card')
            pg.click('button[data-mode="signup"]')
            pg.fill('form[data-form="signup"] input[name="name"]', name); pg.fill('form[data-form="signup"] input[name="email"]', email); pg.fill('form[data-form="signup"] input[name="password"]', PW)
            pg.click('form[data-form="signup"] button[type="submit"]'); pg.wait_for_selector('text=Check your email')
            pg.goto(last_link(email, 'signup')); pg.wait_for_selector('#tabrow a', timeout=10000); settle(pg)

        # ---- the owner writes and publishes a task ----
        own = person(); signup(own, 'Peter Owner', 'admin@cupel.test')
        own.goto(BASE + '/app#admin/tasks'); settle(own)
        check('the owner has an Expert work admin page with the budget and the first look switched on', 'Expert work' in own.inner_text('h1') and '$100.00' in own.inner_text('.facts') and 'on' in own.inner_text('#main'))
        own.click('summary:has-text("Write a new task")')
        f = 'details[open] > .slip form[data-form="saveTask"] '
        own.select_option(f + 'select[name="domain_id"]', 'software-engineering')
        own.fill(f + 'input[name="title"]', 'Total the payments in a CSV'); own.fill(f + 'input[name="summary"]', 'Read a CSV of payments and return the total per customer.')
        own.fill(f + 'textarea[name="instructions"]', 'Write solution.py with totals(path) that reads the CSV and returns a dict of customer to total. Explain how to run it in README.md.')
        own.fill(f + 'textarea[name="context"]', 'The finance team exports payments as CSV every night.')
        own.fill(f + 'textarea[name="requirements"]', 'solution.py defines totals(path) returning a dict of customer to total\nAn empty CSV returns an empty dict\nREADME.md shows the command to run it')
        own.fill(f + 'textarea[name="examples"]', 'payments.csv:\ncustomer,amount\nA,10\nB,5\n\ntotals("payments.csv") == {"A": 10.0, "B": 5.0}')
        own.fill(f + 'textarea[name="constraints"]', 'Python 3.10+, standard library only.')
        own.fill(f + 'textarea[name="reviewer_notes"]', 'Try an empty file and a missing amount by hand.')
        own.fill(f + 'textarea[name="deliverable"]', 'A zip with solution.py and README.md'); own.fill(f + 'textarea[name="files"]', 'solution.py\nREADME.md')
        own.fill(f + 'textarea[name="rubric"]', 'Totals are correct on the sample file | 50\nHandles an empty file | 30\nREADME explains how to run it | 20')
        own.fill(f + 'input[name="rate"]', '25'); own.fill(f + 'input[name="hours"]', '24'); own.fill(f + 'input[name="minutes"]', '12')
        check('2.6.2: the form shows the pay as the rate times the minutes', own.inner_text(f + '[data-paypreview]') == 'Pays $5: $25 an hour for 12 minutes.', own.inner_text(f + '[data-paypreview]'))
        own.set_input_files(f + 'input[name="starter"]', '/tmp/e2e_payments.csv')
        own.click(f + 'button[type="submit"]'); own.wait_for_selector('text=saved as a draft'); settle(own)
        check('the task is saved as a draft with its starter file', 'Draft' in own.inner_text('#main') and 'e2e_payments.csv' in own.inner_text('#main'))
        mine = own.locator('.slip:has-text("Total the payments in a CSV")')
        mine.locator('summary:has-text("Preview as a worker sees it")').click()
        pv = mine.locator('.brief').inner_text()
        check('the preview shows the benchmark layout: requirements R1 to R3, examples, constraints, weighted criteria and the private notes', 'R1' in pv and 'R3' in pv and 'totals("payments.csv")' in pv and '50%' in pv and 'Try an empty file' in pv, pv[:400])
        own.screenshot(path=str(OUT / 'v22_admin_preview.png'), full_page=True)
        mine.locator('button[data-act="taskStatus"][data-status="open"]').click(); own.wait_for_selector('text=Task published'); settle(own)
        check('the owner publishes it', own.locator('.slip:has-text("Total the payments in a CSV") .stamp:has-text("Open")').count() == 1)
        check('the four hard calibration drafts are waiting for the owner, unpublished, and the prototypes are retired out of the way', own.locator('.slip:has-text("C-0004") .stamp:has-text("Draft")').count() == 1 and own.locator('.slip:has-text("Natural sort with Unicode")').count() == 1 and own.locator('summary:has-text("Retired prototype tasks (19)")').count() == 1)
        own.screenshot(path=str(OUT / 'v22_admin_tasks.png'), full_page=True)

        # ---- someone without a passport ----
        nob = person(); signup(nob, 'Nia Newcomer', 'nia@cupel.test')
        check('everyone sees an Expert work tab', nob.locator('#tabrow a[href="#tasks"]').count() == 1)
        nob.goto(BASE + '/app#tasks'); settle(nob)
        check('the page opens with the pitch, the numbers and how it works', 'held to a written standard' in nob.inner_text('.hero') and '$5' in nob.inner_text('.hero') and nob.locator('.howsteps li').count() == 4, nob.inner_text('.hero')[:300])
        check('without a passport the pool shows the task and the way to unlock it, with no claim button',
              'passport holders' in nob.inner_text('.notice') and 'Total the payments' in nob.inner_text('#main') and nob.locator('button[data-act="claimTask"]').count() == 0)
        nob.screenshot(path=str(OUT / 'v22_tasks_locked.png'), full_page=True)

        # ---- a passport holder ----
        wk = person(); signup(wk, 'Wanjiru Worker', 'wanjiru@cupel.test')
        uid = psql("select id from app.profiles where email = 'wanjiru@cupel.test'")
        psql(f"""insert into app.expert_profiles(user_id, headline) values ('{uid}', 'Python developer') on conflict do nothing;
          with a as (insert into app.assessment_assignments(template_id, expert_id, assigned_by, status) select id, '{uid}', '{uid}', 'decided' from app.assessment_templates where code = 'code-tasks' returning id)
          insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at) select 'CP-E2E22TASK1', '{uid}', 'software-engineering', id, 3.1, 'verified', now() + interval '1 year' from a""")
        psql(f"insert into app.payout_details (user_id, paypal, mpesa, preferred) values ('{uid}', 'wanjiru@cupel.test', '0712345678', 'paypal')")   # 2.8: paid work needs payout details
        wk.goto(BASE + '/app#overview'); wk.reload(); settle(wk)
        check('the overview tells a passport holder that paid tasks are open', 'Expert work is open to you' in wk.inner_text('#main'))
        wk.goto(BASE + '/app#tasks'); settle(wk)
        check('the terms come first, with the first-look and ownership rules', wk.locator('form[data-form="taskTerms"]').count() == 1 and 'Anthropic' in wk.inner_text('#main') and 'Cupel owns it' in wk.inner_text('#main'))
        wk.check('form[data-form="taskTerms"] input[name="agree"]'); wk.click('form[data-form="taskTerms"] button[type="submit"]'); wk.wait_for_selector('text=Terms accepted'); settle(wk)
        wk.click('button[data-act="claimTask"]'); wk.wait_for_selector('text=Task claimed'); settle(wk)
        check('after claiming, the task shows the deadline, the timeline and the upload form', 'hours left' in wk.inner_text('#main') and wk.locator('.pfbar li.cur').count() == 1 and wk.locator('form[data-form="submitTask"]').count() == 1)
        with wk.expect_download() as dl: wk.click('button[data-act="download"][data-kind="starter"]')
        check('the worker downloads the starter file', dl.value.suggested_filename == 'e2e_payments.csv')
        check('the claimed task shows the requirements and the three hand-in steps', 'R2' in wk.inner_text('.brief') and wk.locator('ol.howto li').count() == 3)
        check('Submit for review shows but stays locked before the full check', wk.locator('button[data-submit]').is_visible() and wk.locator('button[data-submit]').is_disabled())
        wk.set_input_files('form[data-form="submitTask"] input[type=file]', bad_zip)
        wk.click('form[data-form="submitTask"] button[value="check"]'); wk.wait_for_selector('.checks .ck-hard')
        check('the full check stops at the file checks when README.md is missing', 'README.md' in wk.inner_text('#main') and wk.locator('button[data-submit]').is_disabled())
        wk.set_input_files('form[data-form="submitTask"] input[type=file]', good_zip)
        wk.click('form[data-form="submitTask"] button[value="check"]'); wk.wait_for_selector('textarea[name="ov:R2"]', timeout=20000)
        txt = wk.inner_text('#main'); low = txt.lower()
        check('the full check reads every requirement and asks to fix or explain R2', 'automatic reading of the requirements' in low and 'An empty CSV returns an empty dict' in txt and 'No test shows the empty-file case' in txt and wk.locator('button[data-submit]').is_enabled(), txt[:700])
        check('the worker does not see the owner-only score suggestion or notes', 'suggests 4' not in low and 'Run it on the sample file' not in txt and 'Try an empty file' not in txt)
        wk.screenshot(path=str(OUT / 'v22_worker_fullcheck.png'), full_page=True)
        wk.fill('form[data-form="submitTask"] textarea[name="note"]', 'Used the csv module. No AI help.')
        psql("update app.task_settings set paid_auto_review = false")   # 2.5.3 decides calibration work itself; this test covers Cupel's own review (the switch off)
        wk.click('form[data-form="submitTask"] button[value="submit"]'); wk.wait_for_timeout(400)
        check('submitting without explaining R2 is stopped', 'Explain why R2' in wk.inner_text('form[data-form="submitTask"] .err'))
        wk.fill('textarea[name="ov:R2"]', 'csv.DictReader on an empty file yields no rows, so totals returns {} (line 4).')
        wk.click('form[data-form="submitTask"] button[value="submit"]'); wk.wait_for_selector('text=Submitted. Cupel will review it', timeout=20000); settle(wk)
        txt = wk.inner_text('#main')
        check('after submitting, the reading and the explanation stay with the work', 'automatic reading at submission' in txt.lower() and 'csv.DictReader on an empty file' in txt)
        check('the timeline is at "In review"', wk.inner_text('.pfbar li.cur').endswith('In review'))
        wk.screenshot(path=str(OUT / 'v22_worker_submitted.png'), full_page=True)

        # ---- the owner reviews ----
        own.goto(BASE + '/app#overview'); own.reload(); settle(own)
        check('the owner\'s overview lists the submission to review', 'expert work submission(s) to review' in own.inner_text('#main'))
        own.goto(BASE + '/app#admin/tasks'); settle(own)
        rv = own.inner_text('#main'); rvl = rv.lower()
        check('the review shows the worker, passport, note, the explanation for R2, checks and the full reading', 'Wanjiru Worker' in rv and 'CP-E2E22TASK1' in rv and 'Used the csv module' in rv and 'csv.DictReader on an empty file' in rv and 'suggests 4 of 5' in rvl and 'Run it on the sample file' in rv)
        with own.expect_download() as dl: own.click('button[data-act="download"][data-kind="submission"]')
        check('the owner downloads the zip', dl.value.suggested_filename == 'e2e_good.zip')
        check('the score picker starts at the first look\'s suggestion', own.input_value('form[data-form="taskReview"] select[name="score"]') == '4')
        own.select_option('form[data-form="taskReview"] select[name="score"]', '5')
        own.fill('form[data-form="taskReview"] textarea[name="feedback"]', 'Correct totals and a clear README. Next time handle an empty file.')
        own.screenshot(path=str(OUT / 'v22_admin_review.png'), full_page=True)
        own.click('form[data-form="taskReview"] button[type="submit"]'); own.wait_for_selector('text=Decision recorded'); settle(own)
        check('after accepting, the task is done and $5 is owed', own.locator('.slip .stamp:has-text("Done")').count() == 1 and '$5.00' in own.inner_text('.facts'))
        own.click('summary:has-text("Budget and payout settings")'); own.fill('form[data-form="taskSettings"] input[name="min"]', '5')
        own.click('form[data-form="taskSettings"] button[type="submit"]'); own.wait_for_selector('text=Settings saved'); settle(own)

        # ---- the worker is paid ----
        wk.reload(); settle(wk)
        check('the worker sees "Accepted, score 5 of 5" with the feedback and a $5 balance', 'Accepted, score 5 of 5' in wk.inner_text('#main') and 'handle an empty file' in wk.inner_text('#main') and '$5.00' in wk.inner_text('#main'))
        wk.select_option('form[data-form="taskPayout"] select[name="method"]', 'mpesa')   # 2.8: the saved details, M-PESA picked
        wk.click('form[data-form="taskPayout"] button[type="submit"]'); wk.wait_for_selector('text=Payout requested'); settle(wk)
        check('the payout request shows as waiting', 'M-PESA to 0712345678' in wk.inner_text('#main'))
        own.reload(); settle(own)
        check('the owner sees the payout to send, with the number', '0712345678' in own.inner_text('#main') and '$5.00 to Wanjiru Worker' in own.inner_text('#main'))
        own.fill('form[data-form="taskPaid"] input[name="reference"]', 'SKL4ABC123'); own.click('form[data-form="taskPaid"] button[type="submit"]'); own.wait_for_selector('text=recorded as paid')
        wk.reload(); settle(wk)
        check('the worker sees the payout paid with the M-PESA code, and the timeline complete', 'SKL4ABC123' in wk.inner_text('#main') and wk.locator('.pfbar li.done').count() >= 4)
        wk.screenshot(path=str(OUT / 'v22_worker_paid.png'), full_page=True)

        # ---- the passport ----
        pub = person(); pub.goto(BASE + '/verify/CP-E2E22TASK1'); pub.wait_for_selector('.passport', timeout=10000)
        check('the public passport check shows 1 accepted paid task, average 5', '1 accepted' in pub.inner_text('.passport') and '5' in pub.inner_text('.passport'), pub.inner_text('.passport'))
        pub.screenshot(path=str(OUT / 'v22_passport.png'), full_page=False)
        pub.goto(BASE + '/#expertwork'); pub.wait_for_timeout(800)
        check('the public site shows the expert work section with live numbers', 'held to a written standard' in pub.inner_text('#expertwork') and pub.inner_text('#ws-open').isdigit() and pub.inner_text('#ws-done') == '1', pub.inner_text('#workStats'))
        pub.screenshot(path=str(OUT / 'v22_site_expertwork.png'), full_page=False)

        # ---- client project work (outsourcing) ----
        psql(f"""insert into app.organizations(id, name, created_by) select '00000000-0000-4000-8000-0000000c2201', 'Acme Labs', id from app.profiles where email = 'admin@cupel.test';
          insert into app.projects(org_id, title, kind, status) values ('00000000-0000-4000-8000-0000000c2201', 'Audit of 20 coding tasks', 'audit', 'active')""")
        own.goto(BASE + '/app#admin/tasks'); own.reload(); settle(own)
        own.click('summary:has-text("Write a new task")')
        f = 'details[open] > .slip form[data-form="saveTask"] '
        own.select_option(f + 'select[name="kind"]', 'project'); own.select_option(f + 'select[name="domain_id"]', 'software-engineering')
        own.select_option(f + 'select[name="project_id"]', label='Acme Labs: Audit of 20 coding tasks')
        own.check(f + 'input[name="confidential"]')
        own.fill(f + 'input[name="title"]', 'Review five client coding tasks for broken tests'); own.fill(f + 'input[name="summary"]', 'Read five coding tasks and their tests, run them, and report every weak or broken test.')
        own.fill(f + 'textarea[name="instructions"]', 'For each of the five tasks in the starter zip, run the tests from clean, try two shortcut solutions, and write findings.')
        own.fill(f + 'textarea[name="requirements"]', 'findings.csv has one row per finding with task id, severity, evidence and fix\nEvery task is covered, including ones with no findings\nEach finding names the exact test or line')
        own.fill(f + 'textarea[name="deliverable"]', 'A zip with findings.csv and notes.md'); own.fill(f + 'textarea[name="files"]', 'findings.csv\nnotes.md')
        own.fill(f + 'textarea[name="rubric"]', 'Findings are real and reproducible | 60\nEvery fix is exact | 40')
        own.fill(f + 'input[name="rate"]', '50'); own.fill(f + 'input[name="hours"]', '336'); own.fill(f + 'input[name="minutes"]', '180')
        own.click(f + 'button[type="submit"]'); own.wait_for_selector('text=saved as a draft'); settle(own)
        check('the owner writes client project work at $150, linked to the Acme project', 'Client work, confidential for Acme Labs: Audit of 20 coding tasks' in own.inner_text('#main') and '$150.00' in own.inner_text('#main'))
        own.locator('.slip:has-text("Review five client coding tasks") button[data-act="taskStatus"][data-status="open"]').click(); own.wait_for_selector('text=Task published')
        wk.goto(BASE + '/app#tasks'); wk.reload(); settle(wk)
        card = wk.locator('.taskcard').first
        check('the worker sees it first, tagged as confidential client project work, without the client\'s name', 'Client work, confidential' in card.inner_text() and '$150.00' in card.inner_text() and 'Acme' not in wk.inner_text('#main'))
        wk.screenshot(path=str(OUT / 'v22_project_task.png'), full_page=True)
        card.locator('button[type="submit"]').click(); wk.wait_for_timeout(300)
        check('claiming needs the confidentiality confirmation', card.locator('input[name="ack"]:invalid').count() == 1 or 'Confirm' in card.inner_text())
        card.locator('input[name="ack"]').check(); card.locator('button[type="submit"]').click(); wk.wait_for_selector('text=Keep it confidential'); settle(wk)
        check('with the confirmation the worker holds the project task, with 14 days', 'Review five client coding tasks' in wk.inner_text('.slip') and 'days left' in wk.inner_text('.slip'))

        # ---- phone width ----
        ph = person(390, 844); signup(ph, 'Phone Person', 'phone@cupel.test'); ph.goto(BASE + '/app#tasks'); settle(ph)
        check('no sideways scrolling on Paid tasks at phone width', ph.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
        ph.screenshot(path=str(OUT / 'v22_tasks_phone.png'), full_page=True)
        b.close()
finally:
    srv.terminate()
check('no script errors anywhere', not errors, errors[:5])
print(('ALL 2.2 BROWSER TESTS PASSED (%d)' % passed) if not failed else '%d FAILED, %d passed' % (failed, passed))
sys.exit(1 if failed else 0)
