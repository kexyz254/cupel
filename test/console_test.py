import json, sys, pathlib
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path('/home/claude/skillgrid'); OUT = ROOT / 'test' / 'shots'; OUT.mkdir(exist_ok=True)
URL = 'file://' + str(ROOT / 'dist' / 'console.html')
mock = (ROOT / 'test' / 'mock_runtime.js').read_text()
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1360, 'height': 900})
    ctx.add_init_script(mock)
    ctx.add_init_script("document.addEventListener('DOMContentLoaded',()=>{ if(window.CUPEL_EXAMPLES) window.__seed(window.CUPEL_EXAMPLES); });")
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
    pg.goto(URL); pg.wait_for_timeout(700)
    step = lambda name: print('OK', name)
    assert 'Needs you now' in pg.inner_text('#main'); step('dashboard')
    pg.screenshot(path=str(OUT / 'c1_dashboard.png'), full_page=True)
    # experts + drawer
    pg.click('nav a[href="#candidates"]'); pg.wait_for_timeout(200)
    pg.click('tr[data-id="c-ex-a"]'); pg.wait_for_timeout(200)
    assert 'Example candidate A' in pg.inner_text('.drawer'); step('drawer')
    pg.screenshot(path=str(OUT / 'c2_drawer.png'))
    # open review from drawer
    pg.click('.drawer button[data-a="review"]'); pg.wait_for_timeout(300)
    assert pg.query_selector('form[data-form="review"]'), 'review form'
    pg.click('button[data-a="aiDraft"]'); pg.wait_for_timeout(300)
    assert pg.is_checked('input[name="s-c1"][value="3"]'), 'ai draft scores'
    pg.screenshot(path=str(OUT / 'c3_review.png'), full_page=True)
    pg.click('form[data-form="review"] button[type="submit"]'); pg.wait_for_timeout(300)
    n_reviews = pg.evaluate("window.__store.reviews.size"); assert n_reviews == 4, n_reviews; step('review saved')
    # calibration + decide
    pg.click('nav a[href="#review"]'); pg.wait_for_timeout(150)
    pg.click('button[data-v="cal"]'); pg.wait_for_timeout(150)
    assert 'S-X7A2' in pg.inner_text('#main'); step('calibration')
    # import packet
    pkt = pg.evaluate("""CupelKit.packet.encode({v:1,kind:'application',at:new Date().toISOString(),role:'eval-items',bankVersion:'1.0',person:{name:'Test Person',email:'t@example.com',domains:'algebra',links:['https://example.com/x']},answers:{p1:'Q1 ambiguous rate',p2:'Two questions'},links:['https://example.com/y'],ai:'none',minutes:120,consent:true}, 'Application summary')""")
    pg.click('nav a[href="#candidates"]'); pg.wait_for_timeout(150)
    pg.click('button[data-a="import"]'); pg.fill('form[data-form="import"] textarea', '> quoted reply\n' + pkt.replace('\n', '\n> ')); pg.click('form[data-form="import"] button[type="submit"]'); pg.wait_for_timeout(300)
    assert 'Test Person' in pg.inner_text('.drawer'), 'import'; step('import application')
    pg.keyboard.press('Escape')
    # buyer packet
    bp = pg.evaluate("CupelKit.packet.encode({v:1,kind:'pilot-request',at:new Date().toISOString(),org:'Acme Models',contactName:'Pat',contactEmail:'pat@example.com',workType:'Scientific-computing tasks',volume:'30 tasks',timing:'next month',needs:'PDE tasks',security:'NDA'})")
    pg.click('nav a[href="#buyers"]'); pg.wait_for_timeout(150)
    pg.click('button[data-a="importBuyer"]'); pg.fill('form[data-form="import"] textarea', bp); pg.click('form[data-form="import"] button[type="submit"]'); pg.wait_for_timeout(300)
    assert 'Acme Models' in pg.inner_text('.drawer'); step('import buyer')
    pg.click('.drawer button[data-a="outreach"]'); pg.wait_for_timeout(200)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(100)
    pg.screenshot(path=str(OUT / 'c4_buyers.png'))
    # passport
    pg.click('nav a[href="#passports"]'); pg.wait_for_timeout(150)
    pg.click('tr[data-id="pp-ex-b"]'); pg.wait_for_timeout(300)
    pg.screenshot(path=str(OUT / 'c5_passport.png'))
    pg.click('button[data-a="dlPassport"]'); pg.wait_for_timeout(200)
    pg.keyboard.press('Escape')
    # pilot
    pg.click('nav a[href="#pilots"]'); pg.wait_for_timeout(150)
    pg.click('tr[data-id="p-ex-1"]'); pg.wait_for_timeout(200)
    pg.fill('#dl-ref', 'SC-005'); pg.fill('#dl-hours', '3'); pg.select_option('#dl-qa', 'accepted'); pg.click('form[data-form="delivery"] button[type="submit"]'); pg.wait_for_timeout(300)
    assert pg.evaluate("window.__store.deliveries.size") == 5; step('delivery logged')
    pg.click('button[data-a="dlDoc"][data-v="pod"]'); pg.click('button[data-a="dlDoc"][data-v="proposal"]'); pg.wait_for_timeout(200)
    pg.screenshot(path=str(OUT / 'c6_pilot.png'), full_page=True)
    # economics
    pg.click('nav a[href="#economics"]'); pg.wait_for_timeout(150)
    pg.fill('#ec-experts', '6'); pg.wait_for_timeout(100)
    assert 'Gross margin' in pg.inner_text('#main'); step('economics')
    pg.screenshot(path=str(OUT / 'c7_econ.png'))
    # assessments
    pg.click('nav a[href="#assessments"]'); pg.wait_for_timeout(150)
    pg.click('button[data-a="role"][data-v="output-review"]'); pg.wait_for_timeout(100)
    assert '12,367' in pg.inner_text('#main'); step('assessments')
    # workspace: save + clear examples
    pg.click('nav a[href="#workspace"]'); pg.wait_for_timeout(150)
    pg.fill('#workspace-siteUrl', 'https://claude.ai/artifact/example'); pg.click('form[data-form="workspace"] button[type="submit"]'); pg.wait_for_timeout(200)
    assert pg.evaluate("window.__store.workspace && window.__store.workspace.get('main').siteUrl") == 'https://claude.ai/artifact/example'; step('workspace saved')
    pg.click('button[data-a="clearEx"]'); pg.click('button[data-a="confirmYes"]'); pg.wait_for_timeout(800)
    left = pg.evaluate("Object.fromEntries(Object.entries(window.__store).map(([k,v])=>[k,v.size]))"); print('after clear', left)
    print('saved files', pg.evaluate("window.__saved"))
    # mobile + dark
    m = b.new_context(viewport={'width': 390, 'height': 844}, color_scheme='dark'); m.add_init_script(mock); m.add_init_script("document.addEventListener('DOMContentLoaded',()=>{ if(window.CUPEL_EXAMPLES) window.__seed(window.CUPEL_EXAMPLES); });")
    mp = m.new_page(); mp.on('pageerror', lambda e: errors.append('mobile pageerror: ' + str(e)))
    mp.goto(URL + '#dashboard'); mp.wait_for_timeout(600); mp.screenshot(path=str(OUT / 'c8_mobile_dark.png'), full_page=True)
    # demo mode (no runtime)
    d = b.new_context(viewport={'width': 1200, 'height': 800}); dp = d.new_page(); dp.on('pageerror', lambda e: errors.append('demo pageerror: ' + str(e)))
    dp.goto(URL); dp.wait_for_timeout(400); assert 'Example mode' in dp.inner_text('body'); step('demo mode')
    b.close()
print('ERRORS' if errors else 'no errors', errors[:10])
