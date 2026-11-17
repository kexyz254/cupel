import pathlib
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path('/home/claude/skillgrid'); OUT = ROOT / 'test' / 'shots'
URL = 'file://' + str(ROOT / 'dist' / 'site.html'); errors = []
html = (ROOT / 'dist' / 'site.html').read_text()
for bad in ['double-count', 'answer key for part 1', '"key"', 'Reviewer notes']:
    assert bad.lower() not in html.lower(), 'LEAK ' + bad
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 1360, 'height': 900})
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL); pg.wait_for_timeout(500)
    pg.screenshot(path=str(OUT / 's1_top.png'))
    # pilot request
    pg.evaluate("location.hash='#pilot'"); pg.wait_for_timeout(150); pg.fill('#pf-org', 'Acme Models'); pg.fill('#pf-name', 'Pat Lee'); pg.fill('#pf-email', 'pat@example.com'); pg.fill('#pf-needs', 'PDE tasks')
    pg.click('#pilotForm button[type="submit"]'); pg.wait_for_timeout(200)
    t = pg.input_value('#pilotOut textarea'); assert 'BEGIN CUPEL PACKET' in t
    dec = pg.evaluate("t => CupelKit.packet.decode(t)", t); assert dec['org'] == 'Acme Models' and dec['__checkOk'] is True; print('pilot packet ok')
    # apply
    pg.evaluate("location.hash='#experts'"); pg.wait_for_timeout(150); pg.click('a[data-role="sci-tasks"]'); pg.wait_for_timeout(300)
    assert 'decay-chain' in pg.inner_text('#briefCol')
    pg.click('#applyForm button[type="submit"]'); print('validation:', pg.inner_text('#applyErr'))
    pg.fill('#ap-name', 'Test Expert'); pg.fill('#ap-email', 'x@example.com'); pg.fill('#ap-p1', '1. T1 uses exp(-t/T). ' * 4); pg.fill('#ap-p2', 'A diffusion task verified by limits and convergence. ' * 3)
    pg.check('#ap-ai'); pg.check('#ap-nda'); pg.check('#ap-consent'); pg.wait_for_timeout(700)
    pg.click('#applyForm button[type="submit"]'); pg.wait_for_timeout(300)
    t2 = pg.input_value('#applyOut textarea'); d2 = pg.evaluate("t => CupelKit.packet.decode(t)", t2)
    assert d2['role'] == 'sci-tasks' and d2['person']['name'] == 'Test Expert' and d2['__checkOk']; print('application packet ok', len(t2), 'chars')
    print('draft note:', pg.inner_text('#draftNote'))
    pg.screenshot(path=str(OUT / 's2_full.png'), full_page=True)
    m = b.new_page(viewport={'width': 390, 'height': 844}); m.on('pageerror', lambda e: errors.append('m ' + str(e)))
    m.goto(URL); m.wait_for_timeout(400); m.screenshot(path=str(OUT / 's3_mobile.png'), full_page=False)
    sw = m.evaluate("document.documentElement.scrollWidth"); print('mobile scrollWidth', sw)
    b.close()
print('errors', errors)
