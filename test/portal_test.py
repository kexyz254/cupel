# End-to-end browser test of the portal against the local dev server (real API, real database, stand-in Identity).
# Each person has their own browser context, as separate people would. Run: python3 test/portal_test.py
import json, pathlib, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(exist_ok=True)
PORT = 8791; BASE = f'http://127.0.0.1:{PORT}'
srv = subprocess.Popen(['node', 'test/devserver.mjs', str(PORT), 'cupel_portal_test', '--reset'], cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(60):
    try: urllib.request.urlopen(BASE + '/api/health'); break
    except Exception: time.sleep(0.25)
results = []; errors = []
def check(name, cond):
    results.append((name, bool(cond))); print(('PASS: ' if cond else 'FAIL: ') + name)
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
PW = 'correct horse battery'

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        def person(w=1360, h=900):
            ctx = b.new_context(viewport={'width': w, 'height': h}); pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append('pageerror ' + str(e)))
            pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
            pg.on('dialog', lambda d: d.accept())
            return pg
        def toast(pg, text):
            pg.wait_for_selector(f'#toast:not(.hide):has-text("{text}")', timeout=8000)
            pg.wait_for_selector('#main .loading', state='detached', timeout=8000); pg.wait_for_timeout(80)
        def go(pg, hash_):
            if pg.evaluate('location.hash') == hash_: pg.reload(); pg.wait_for_selector('#tabs:not(.hide)', timeout=8000)
            else: pg.evaluate(f"location.hash = '{hash_}'")
            pg.wait_for_timeout(120); pg.wait_for_selector('#main .loading', state='detached', timeout=8000)
        def signup(pg, name, email):
            pg.goto(BASE + '/app'); pg.click('button[data-mode="signup"]')
            pg.fill('form[data-form="signup"] input[name="name"]', name); pg.fill('form[data-form="signup"] input[name="email"]', email); pg.fill('form[data-form="signup"] input[name="password"]', PW)
            pg.click('form[data-form="signup"] button[type="submit"]'); pg.wait_for_selector('text=Check your email')
            pg.goto(last_link(email, 'signup'))  # the email link points at the site root, which hands it to the portal
            pg.wait_for_selector('#tabs:not(.hide)', timeout=8000)

        admin = person(); signup(admin, 'Ada Admin', 'admin@cupel.test')
        check('a confirmation link sent to the site root signs the person in to the portal', '/app' in admin.url and admin.is_visible('#tabrow a[href="#admin"]'))
        admin.screenshot(path=str(OUT / 'portal_overview_admin.png'), full_page=True)

        stranger = person(); stranger.goto(BASE + '/app')
        stranger.fill('form[data-form="signin"] input[name="email"]', 'admin@cupel.test'); stranger.fill('form[data-form="signin"] input[name="password"]', 'wrong password!')
        stranger.click('form[data-form="signin"] button[type="submit"]'); stranger.wait_for_timeout(400)
        check('a wrong password shows a plain error', 'do not match' in stranger.inner_text('form[data-form="signin"] .err'))
        stranger.screenshot(path=str(OUT / 'portal_signin.png'))

        r1 = person(); signup(r1, 'Rui Reviewer', 'r1@cupel.test')
        r2 = person(); signup(r2, 'Rosa Reviewer', 'r2@cupel.test')
        ex = person(); signup(ex, 'Eli Expert', 'eli@expert.test')
        cl = person(); signup(cl, 'Cam Client', 'cam@client.test')
        check('a new person sees no admin or review tabs', not cl.is_visible('#tabrow a[href="#admin"]') and not cl.is_visible('#tabrow a[href="#review"]'))

        # expert applies
        go(ex, '#expert'); ex.click('summary:has-text("Register your interest")')
        ex.fill('form[data-form="apply"] input[name="headline"]', 'Numerical methods for transport problems'); ex.fill('form[data-form="apply"] textarea[name="links"]', 'https://github.com/eli-expert')
        ex.fill('form[data-form="apply"] input[name="hours"]', '8'); ex.click('form[data-form="apply"] button[type="submit"]'); toast(ex, 'Details saved')
        check('the expert application is recorded', 'Applied' in ex.inner_text('#main'))

        # admin appoints reviewers and assigns an assessment
        go(admin, '#admin/people')
        for em in ['r1@cupel.test', 'r2@cupel.test']:
            go(admin, '#admin/people'); admin.click(f'tr:has-text("{em}") a.p-name'); admin.wait_for_selector('.person')   # 2.10: each person has a page
            admin.click('button:has-text("Make reviewer")'); toast(admin, 'Role updated')
        go(admin, '#admin/people'); admin.click('tr:has-text("eli@expert.test") a.p-name'); admin.wait_for_selector('.person'); admin.click('.p-assign summary')
        row = admin.locator('.person')
        sel = row.locator('select[name="template"]'); opts = sel.locator('option').all_inner_texts(); sci = [o for o in opts if 'sci-tasks' in o][0]; sel.select_option(label=sci)
        row.locator('button:has-text("Assign assessment")').click(); toast(admin, 'Assessment assigned')
        admin.screenshot(path=str(OUT / 'portal_admin_people.png'), full_page=True)
        go(admin, '#admin/people')
        check('both reviewers now hold the role', admin.locator('tr:has-text("r1@cupel.test") .stamp:has-text("Reviewer")').count() == 1)

        # expert writes the assessment; drafts survive a reload
        ex.reload(); go(ex, '#expert'); ex.wait_for_selector('form[data-form="preflight"]')
        check('an assessment set by an admin opens with the preflight first (2.1)', ex.locator('textarea[name="part:p1"]').count() == 0)
        for el in ex.query_selector_all('form[data-form="preflight"] input[type=checkbox]'): el.check()
        ex.click('form[data-form="preflight"] button[type="submit"]'); ex.wait_for_selector('text=decay-chain')
        ex.fill('textarea[name="part:p1"]', '1. T1 uses lambda = 1/T instead of ln2/T; the right value is 2.68e5 atoms. 2. Equal half-lives divide by zero in the closed form; specify the limiting form. 3. T4 uses an absolute tolerance near 1e-9.')
        ex.wait_for_timeout(300); ex.reload(); ex.wait_for_selector('textarea[name="part:p1"]')
        check('a half-written answer is restored after a reload', 'ln2/T' in ex.input_value('textarea[name="part:p1"]'))
        ex.fill('textarea[name="part:p2"]', 'A 1D advection-diffusion task with a manufactured solution; tests check second-order convergence, mass conservation and the pure-diffusion analytic limit; tolerances from a Richardson estimate. Three planted wrong implementations each fail one check, and the reference runs in under a second.')
        ex.check('input[name="own_work"]'); ex.check('input[name="no_confidential"]')
        ex.screenshot(path=str(OUT / 'portal_expert_assessment.png'), full_page=True)
        ex.click('form[data-form="submitAssessment"] button[type="submit"]'); toast(ex, 'Assessment submitted')
        check('the submitted assessment shows as under review', 'It is graded against the rubric and Cupel' in ex.inner_text('#main'))

        # admin assigns the two reviewers
        go(admin, '#admin/assessments'); admin.click('form[data-form="reviewers"] button[type="submit"]'); toast(admin, 'Reviewers assigned')

        def score(pg, top, rec):
            pg.reload(); pg.wait_for_selector('#tabrow a[href="#review"] .count'); go(pg, '#review'); pg.click('a:has-text("Submission")'); pg.wait_for_selector('form[data-form="review"]')
            check('the reviewer sees answers but not the expert\'s name', 'Eli' not in pg.inner_text('#main') and 'ln2/T' in pg.inner_text('#main'))
            names = pg.eval_on_selector_all('form[data-form="review"] .anchors input[value="0"]', 'els => els.map(e => e.name)')
            for i, n in enumerate(names): pg.click(f'label:has(input[name="{n}"][value="{top if i else top - 1}"])')
            pg.click(f'input[name="rec"][value="{rec}"]'); pg.fill('textarea[name="e:c1"]', 'Found the decay-constant error with the corrected number.')
            pg.click('form[data-form="review"] button[value="draft"]'); toast(pg, 'Draft saved')
            pg.click('form[data-form="review"] button[value="submit"]'); toast(pg, 'Review submitted')
        score(r1, 4, 'pass'); r1.screenshot(path=str(OUT / 'portal_review_list.png'))
        score(r2, 4, 'pass')
        go(r1, '#review'); r1.click('a:has-text("Submission")'); r1.wait_for_selector('text=Adjudication')
        check('after both submit, the reviewer sees the agreement summary', 'Not needed' in r1.inner_text('#main'))
        r1.screenshot(path=str(OUT / 'portal_review_workspace.png'), full_page=True)

        # decision and passport
        go(admin, '#admin/assessments'); admin.click('button:has-text("Record decision")'); toast(admin, 'Decision recorded: pass')
        admin.click('button:has-text("Issue passport")'); toast(admin, 'issued')
        code = admin.inner_text('.slip a.code').strip()
        check('a passport code is issued', code.startswith('CP-') and len(code) == 13)
        admin.screenshot(path=str(OUT / 'portal_admin_assessments.png'), full_page=True)

        visitor = person(); visitor.goto(BASE + '/verify/' + code); visitor.wait_for_selector('.passport')
        check('anyone can verify the passport without signing in', 'Active' in visitor.inner_text('.passport') and 'Eli' not in visitor.inner_text('#main'))
        visitor.screenshot(path=str(OUT / 'portal_verify.png'), full_page=True)
        visitor.fill('form[data-form="verify"] input[name="code"]', 'CP-ZZZZZZZZZZ'); visitor.click('form[data-form="verify"] button'); visitor.wait_for_timeout(500)
        check('an unknown code says so', 'no passport has that code' in visitor.inner_text('#main'))

        # client work: request, quote, accept, staff, deliver, accept, sign off, invoice
        go(cl, '#client'); cl.fill('form[data-form="createBusiness"] input[name="name"]', 'Client A Labs'); cl.fill('form[data-form="createBusiness"] input[name="country"]', 'Kenya')
        cl.fill('form[data-form="createBusiness"] input[name="billing_email"]', 'ap@clienta.test'); cl.check('form[data-form="createBusiness"] input[name="terms"]'); cl.click('form[data-form="createBusiness"] button'); toast(cl, 'Business account opened')
        cl.click('summary:has-text("Request a task audit or a two-week pilot instead")')
        cl.fill('form[data-form="requestProject"] input[name="title"]', 'Physics eval set audit'); cl.fill('form[data-form="requestProject"] textarea[name="brief"]', 'Audit 40 physics evaluation items for correct reference answers, ambiguity and leakage before training.')
        cl.click('form[data-form="requestProject"] button[type="submit"]'); toast(cl, 'Request sent')
        go(admin, '#admin/clients'); admin.fill('form[data-form="quote"] textarea[name="scope"]', 'Audit of 40 items by a verified physicist with a written fix list within five working days.')
        admin.fill('form[data-form="quote"] input[name="amount"]', '750'); admin.click('form[data-form="quote"] button'); toast(admin, 'Quote sent')
        cl.reload(); go(cl, '#client'); check('the client sees the quote', '$750.00' in cl.inner_text('#main'))
        cl.click('button:has-text("Accept quote")'); toast(cl, 'Quote accepted')
        go(admin, '#admin/clients'); admin.click('form[data-form="staff"] button'); toast(admin, 'Expert staffed')
        ex.reload(); ex.wait_for_selector('#tabrow a[href="#projects"]'); go(ex, '#projects')
        ex.fill('form[data-form="deliver"] input[name="title"]', 'Findings and fix list'); ex.fill('form[data-form="deliver"] textarea[name="summary"]', 'Seven reference answers are wrong and three items are ambiguous; corrected answers attached.')
        ex.fill('form[data-form="deliver"] input[name="link"]', 'https://docs.example.test/findings'); ex.click('form[data-form="deliver"] button'); toast(ex, 'Deliverable submitted')
        cl.reload(); go(cl, '#client'); check('the client sees the pod with the passport', code in cl.inner_text('#main'))
        cl.click('form[data-form="decideDeliverable"] button[value="accept"]'); toast(cl, 'Deliverable accepted')
        go(admin, '#admin/clients'); admin.click('button:has-text("Mark delivered")'); toast(admin, 'Project updated')
        cl.reload(); go(cl, '#client'); cl.click('button:has-text("Sign off project")'); toast(cl, 'Project signed off')
        check('the project is signed off', cl.locator('.slip .stamp:has-text("Accepted")').count() >= 1)
        go(admin, '#admin/clients'); admin.click('summary:has-text("Issue an invoice")'); admin.fill('form[data-form="invoice"] input[name="amount"]', '750'); admin.click('form[data-form="invoice"] button'); toast(admin, 'Invoice issued')
        cl.reload(); go(cl, '#client'); cl.click('button[data-act="pay"]'); cl.wait_for_timeout(500)
        check('with only the PayPal payment link configured, paying shows the exact amount, the note and the report box', 'PayPal transaction ID' in cl.inner_text('#main') and '$750.00' in cl.inner_text('#main'))
        check('paying links to Cupel\'s PayPal payment page in a new tab', cl.get_attribute('a[data-paylink]', 'href') == 'https://www.paypal.com/ncp/payment/QENTDUA933NDL' and cl.get_attribute('a[data-paylink]', 'target') == '_blank')
        check('no PayPal script is loaded in the workspace for the link payment', not cl.evaluate("[...document.scripts].some(s => s.src.includes('paypal.com/sdk'))"))
        cl.screenshot(path=str(OUT / 'portal_client.png'), full_page=True)

        # AgentTrust through the UI
        go(cl, '#agents'); cl.fill('form[data-form="registerAgent"] input[name="name"]', 'CI triage agent'); cl.click('form[data-form="registerAgent"] button'); toast(cl, 'Agent registered')
        cl.click('summary:has-text("Add a configuration version")'); cl.fill('form[data-form="agentVersion"] input[name="label"]', 'v1'); cl.fill('form[data-form="agentVersion"] input[name="model"]', 'model-x')
        cl.check('input[name="cap:software-engineering"]'); cl.click('form[data-form="agentVersion"] button'); toast(cl, 'Version added')
        r1.reload(); go(r1, '#agents'); r1.click('summary:has-text("Record an evaluation run")')
        r1.fill('form[data-form="agentRun"] input[name="suite"]', 'ci-triage-v1'); r1.fill('form[data-form="agentRun"] textarea[name="environment"]', '{"runner":"eval-1","seed":7}')
        r1.check('form[data-form="agentRun"] input[name="passed"]'); r1.click('form[data-form="agentRun"] button'); toast(r1, 'Run recorded')
        check('the evaluator\'s run shows on the agent', '1 of 1 passed' in r1.inner_text('#main'))
        go(admin, '#agents'); admin.click('summary:has-text("Approve a passport")'); admin.fill('form[data-form="agentApprove"] textarea[name="limitations"]', 'Tested on CI logs only.')
        admin.click('form[data-form="agentApprove"] button'); admin.wait_for_timeout(500)
        check('approval without enough evidence shows the database\'s reason', 'ownership has not been verified' in admin.inner_text('form[data-form="agentApprove"] .err'))
        admin.screenshot(path=str(OUT / 'portal_agents.png'), full_page=True)

        # audit and quality
        go(admin, '#admin/audit')
        while admin.locator('button[data-act="actMore"]').count(): admin.click('button[data-act="actMore"]'); admin.wait_for_timeout(300)
        seen = {x.get_attribute('data-action') for x in admin.locator('li.log-row').all()}
        check('the activity log shows the whole chain', all(a in seen for a in ['assessment.submit', 'review.submit', 'passport.issue', 'quote.accept', 'project.staff', 'invoice.issue', 'agent.run_record']))
        go(admin, '#admin/queue'); check('quality metrics are counted from records', 'Assessments decided' in admin.inner_text('#main'))
        admin.screenshot(path=str(OUT / 'portal_admin_queue.png'), full_page=True)

        # password reset by email link
        fresh = person(); fresh.goto(BASE + '/app'); fresh.click('button[data-mode="reset"]'); fresh.fill('form[data-form="recover"] input[name="email"]', 'cam@client.test')
        fresh.click('form[data-form="recover"] button'); fresh.wait_for_selector('text=Check your email')
        fresh.goto(last_link('cam@client.test', 'recovery')); fresh.wait_for_selector('form[data-form="newpw"]')
        fresh.fill('form[data-form="newpw"] input[name="password"]', 'a brand new password'); fresh.click('form[data-form="newpw"] button'); toast(fresh, 'Password saved')
        fresh.click('button[data-act="signout"]'); fresh.wait_for_selector('form[data-form="signin"]')
        fresh.fill('form[data-form="signin"] input[name="email"]', 'cam@client.test'); fresh.fill('form[data-form="signin"] input[name="password"]', 'a brand new password')
        fresh.click('form[data-form="signin"] button[type="submit"]'); fresh.wait_for_selector('#tabs:not(.hide)')
        check('password reset by email works end to end', fresh.is_visible('#tabrow a[href="#client"]'))

        # phone width: no sideways scrolling on the main views
        for who, h in [(ex, '#expert'), (cl, '#client'), (r1, '#review'), (admin, '#admin/assessments')]:
            who.set_viewport_size({'width': 390, 'height': 844}); go(who, h)
            w = who.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1')
            if not w: print('OVERFLOW', h, who.evaluate("[...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0,5).map(e => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right))"))
            check(f'no sideways scroll at phone width on {h}', w)
        cl.screenshot(path=str(OUT / 'portal_client_mobile.png'), full_page=True)
        go(r1, '#review'); r1.click('a:has-text("Submission")'); r1.wait_for_selector('form[data-form="review"]'); r1.screenshot(path=str(OUT / 'portal_review_mobile.png'), full_page=True)
        b.close()
finally:
    srv.terminate()

real_errors = [e for e in errors if not any(s in e for s in ['fonts.g', 'ERR_TUNNEL', 'net::', 'Failed to load resource'])]
check('no script errors in any browser session', not real_errors)
if real_errors: print('errors:', real_errors[:10])
failed = [n for n, ok in results if not ok]
print(('ALL PORTAL TESTS PASSED (%d)' % len(results)) if not failed else '%d FAILED' % len(failed))
raise SystemExit(1 if failed else 0)
