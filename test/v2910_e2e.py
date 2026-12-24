# Cupel 2.9.10: the new offer in Chrome. The guide and the Task intake tab show $80 per accepted task, the $20 bonus for every 3, both
# probe models (GPT-6.3 Astra or Claude Opus 5.6 at xhigh) and at most 4 of 8; the guide hides the bonus when it is off. A contributor
# sends a task probed with Claude Opus 5.6 (4 passes of 8) and two more; Cupel's trial form for it starts from Opus; each acceptance moves
# the bonus progress, and the third brings the bonus: on its Paid step, in the bar and in Cupel's inbox. Cupel changes the models and the
# bonus in Settings and the tab follows. It fits a phone; no browser errors.
# Run: python3 test/v2910_e2e.py   (needs the cluster on port 5433 and python3 build.py)
import io, json, os, pathlib, subprocess, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'test' / 'shots'; OUT.mkdir(parents=True, exist_ok=True)
PORT = 8812; BASE = f'http://127.0.0.1:{PORT}'; PW = 'correct horse battery'; DB = 'cupel_e2e2910'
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
def psql(q): return subprocess.run(['psql', '-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-Atc', q], capture_output=True, text=True, check=True).stdout.strip()
def emails(): return json.load(urllib.request.urlopen(BASE + '/__test/emails'))
def last_link(to, kind): return BASE + [e for e in emails() if e['to'] == to and e['type'] == kind][-1]['link']
def track(loc): return [x.get_attribute('class') for x in loc.locator('ol.ti-track li').all()]
TMP = pathlib.Path('/tmp/cupel_v2910'); TMP.mkdir(exist_ok=True)
tpl = urllib.request.urlopen(BASE + '/intake-bundle-template.zip').read()
def make(path, tweak, model='gpt-6.3-astra', passes=(3,)):
    with zipfile.ZipFile(io.BytesIO(tpl)) as zin, zipfile.ZipFile(path, 'w') as z:
        for n in zin.namelist():
            data = zin.read(n)
            if n.endswith('difficulty_probe.json'):
                j = json.loads(data); j.pop('example'); j.pop('note'); j['run_date'] = '2026-12-21'; j['model'] = model
                j['trials'] = [{'outcome': 'pass' if k in passes else 'fail', 'minutes': 150 if k in passes else 240, 'log': f'authoring/evidence/probe/trial-{k}.log'} for k in range(1, 9)]
                data = json.dumps(j, indent=2).encode()
            if n.endswith('instruction.md'): data = data + ('\n' + tweak + '\n').encode()
            z.writestr(n, data)
        for k in range(1, 9): z.writestr(f'intake-task/authoring/evidence/probe/trial-{k}.log', f'trial {k}\nFINAL reward={1 if k in passes else 0}\n')
make(TMP / 'opus.zip', 'Probed with Claude Opus 5.6.', model='claude-opus-5.6', passes=(1, 3, 5, 7))
make(TMP / 'two.zip', 'The second task.')
make(TMP / 'three.zip', 'The third task.')
make(TMP / 'too-easy.zip', 'Five passes.', model='claude-opus-5-6', passes=(1, 2, 3, 4, 5))
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        def person(w=1280, h=900):
            ctx = b.new_context(viewport={'width': w, 'height': h}); pg = ctx.new_page()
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
        def upload(pg, path):
            f = 'form[data-form="intakeUpload"]:not([data-task]) '
            pg.check(f + 'input[name=domain][value="Astrophysics"]', force=True); pg.fill(f + 'input[name=name]', 'decay-dead-time')
            pg.set_input_files(f + 'input[name=zip]', str(path))
            for cb in pg.locator(f + 'fieldset input[type=checkbox]').all(): cb.check()
            pg.check(f + 'input[name=ai_used][value=no]')
            pg.click(f + 'button.btn'); pg.wait_for_timeout(1200); settle(pg)
        def slip_of(pg, code): return pg.locator('#main .slip').filter(has_text=code).first

        # ===== the guide =====
        gd = person(); gd.goto(BASE + '/intake'); gd.wait_for_timeout(800)
        tiles = gd.inner_text('.tiles'); t = gd.inner_text('main')
        check('the guide\'s tiles: $80, +$20 for every 3 accepted, GPT-6.3 Astra or Claude Opus 5.6 at xhigh, 4 of 8', all(x in tiles for x in ['$80', '+$20', 'every 3 accepted', 'GPT-6.3 Astra or Claude Opus 5.6', 'at xhigh effort, your choice', '4 of 8']), tiles)
        check('the guide names both API ids and when the bonus comes (3rd, 6th, 9th)', 'claude-opus-5-6' in t and 'gpt-6.3-astra or claude-opus-5-6' in t and '3rd, 6th, 9th' in t and
              'plus a $20 bonus for every 3 accepted tasks' in t and 'that model passes at most 4' in t and 'Astra passes' not in t, t[:900])
        check('the five tiles sit on one row on a laptop', len({round(x['y']) for x in gd.evaluate("[...document.querySelectorAll('.tiles > div')].map(d => d.getBoundingClientRect())")}) == 1)
        gd.screenshot(path=str(OUT / 'v2910_guide.png'), full_page=False)
        psql('update app.task_settings set intake_bonus_every = 0 where id')
        gd.reload(); gd.wait_for_timeout(800)
        check('with the bonus off, the guide says nothing of it', 'bonus' not in gd.inner_text('main').lower() and '+$20' not in gd.inner_text('.tiles'), gd.inner_text('.tiles'))
        psql('update app.task_settings set intake_bonus_every = 3 where id')

        # ===== the contributor =====
        co = person(); signup(co, 'Amina Contributor', 'amina@cupel.test')
        go(co, '#intake')
        tiles = co.inner_text('#main .ti-tiles'); t = co.inner_text('#main')
        check('the tab\'s tiles: $80.00, +$20.00 for every 3 accepted, GPT-6.3 Astra or Claude Opus 5.6 at xhigh, 4 of 8',
              all(x in tiles for x in ['$80.00', '+$20.00', 'every 3 accepted', 'GPT-6.3 Astra or Claude Opus 5.6', 'at xhigh effort, your choice', '4 of 8']), tiles)
        check('the offer says the bonus, and the checklist names both models by their API ids', 'plus a $20.00 bonus for every 3 accepted tasks' in t and
              'claude-opus-5-6, xhigh effort' in co.inner_text('#main .ti-check') and 'gpt-6.3-astra, xhigh effort' in co.inner_text('#main .ti-check'), t[:700])
        upload(co, TMP / 'too-easy.zip')
        check('a probe where Claude Opus 5.6 passes 5 of 8 is refused before anything is sent', 'Claude Opus 5.6 passed 5 of 8 trials' in co.inner_text('#main') and
              co.locator('#main .slip').filter(has_text='TI-0001').count() == 0, co.inner_text('#main')[:600])
        go(co, '#intake')
        upload(co, TMP / 'opus.zip'); upload(co, TMP / 'two.zip'); upload(co, TMP / 'three.zip')
        s1 = slip_of(co, 'TI-0001')
        check('the Opus task (4 passes of 8) is taken, and its evidence names the model', s1.count() == 1 and 'Offer: $80.00' in s1.inner_text() and 'claude-opus-5-6' in s1.inner_text(), s1.inner_text()[:500])
        check('no progress line before a first acceptance... (0 of 3)', co.locator('#main .ti-bonus').count() == 1 and '3 more accepted tasks to your next $20.00 bonus' in co.inner_text('#main .ti-bonus'), co.inner_text('#main')[:400])

        # ===== Cupel =====
        ad = person(); signup(ad, 'Peter Owner', 'admin@cupel.test')
        go(ad, '#admin/intake')
        card = slip_of(ad, 'TI-0001')
        card.locator('summary:has-text("Record Cupel")').click()
        check('the trial form for the Opus task starts from claude-opus-5-6 at xhigh', card.locator('form[data-form="tiTrials"] input[name=model]').input_value() == 'claude-opus-5-6' and
              card.locator('form[data-form="tiTrials"] select[name=effort]').input_value() == 'xhigh', card.locator('form[data-form="tiTrials"] input[name=model]').input_value())
        check('...and a GPT-probed task\'s from gpt-6.3-astra', slip_of(ad, 'TI-0002').locator('form[data-form="tiTrials"] input[name=model]').input_value() == 'gpt-6.3-astra')
        msgs = []
        for code in ['TI-0001', 'TI-0002', 'TI-0003']:
            slip_of(ad, code).locator('button[data-act="tiAccept"]').click(); ad.wait_for_timeout(900); settle(ad)
            msgs.append(ad.inner_text('#toast'))
            if code == 'TI-0001':
                go(co, '#intake')
                check('after the first acceptance: one dot of three, 2 more to the next $20.00 bonus', co.locator('#main .ti-dots i.on').count() == 1 and
                      '2 more accepted tasks to your next $20.00 bonus' in co.inner_text('#main .ti-bonus'), co.inner_text('#main .ti-bonus'))
        check('Cupel\'s message for the third acceptance says the bonus', any('TI-0003 accepted: $80.00 and a $20.00 bonus added' in m for m in msgs), msgs)
        line = ad.inner_text('#main')
        check('the inbox counts the bonus in what Task intake paid, and states the bonus rule', 'in all: $260.00, of which bonuses $20.00' in line and 'Bonus: $20.00 bonus for every 3 accepted tasks' in line, line[:900])
        go(co, '#intake')
        s3 = slip_of(co, 'TI-0003')
        check('the third task\'s Paid step: $80.00 + $20.00 bonus', track(s3)[-1] == 'now' and '$80.00 + $20.00 bonus in your earnings' in s3.locator('ol.ti-track').inner_text(), s3.locator('ol.ti-track').inner_text())
        check('the bar: 3 accepted, $260.00 earned; the progress line: bonus earned, 3 more to the next', co.inner_text('#main .ti-bar div.ok b >> nth=0') == '3' and
              co.inner_text('#main .ti-bar div.ok b >> nth=1') == '$260.00' and 'Bonus earned. 3 more accepted tasks to your next $20.00 bonus. Bonuses so far: $20.00.' in co.inner_text('#main .ti-bonus'),
              co.inner_text('#main .ti-bonus'))
        co.screenshot(path=str(OUT / 'v2910_contributor.png'), full_page=True)

        # ===== the settings =====
        go(ad, '#admin/intake')
        ad.locator('details.slip summary:has-text("Settings")').click()
        f = 'form[data-form="tiSettings"] '
        check('Settings list the probe models one per line, and the bonus', ad.input_value(f + 'textarea[name=models]') == 'gpt-6.3-astra, xhigh, GPT-6.3 Astra\nclaude-opus-5-6, xhigh, Claude Opus 5.6' and
              ad.input_value(f + 'input[name=bonus]') == '20.00' and ad.input_value(f + 'input[name=bonus_every]') == '3', ad.input_value(f + 'textarea[name=models]'))
        ad.fill(f + 'textarea[name=models]', 'gpt-6.3-astra, xhigh, GPT-6.3 Astra\nclaude-opus-5.6, max, Claude Opus 5.6')
        ad.fill(f + 'input[name=bonus]', '25'); ad.fill(f + 'input[name=bonus_every]', '4')
        ad.click(f + 'button.btn'); ad.wait_for_timeout(900); settle(ad)
        check('Cupel saves new models and a new bonus', psql("select intake_models -> 1 ->> 'model' || ' ' || (intake_models -> 1 ->> 'effort') || ' ' || intake_bonus_cents || ' ' || intake_bonus_every from app.task_settings") == 'claude-opus-5-6 max 2500 4',
              psql('select intake_models, intake_bonus_cents from app.task_settings'))
        go(co, '#intake')
        tiles = co.inner_text('#main .ti-tiles')
        check('...and the tab follows: each model at its own effort, +$25.00 for every 4', 'each at its own effort' in tiles and '+$25.00' in tiles and 'every 4 accepted' in tiles and
              '1 more accepted task to your next $25.00 bonus' in co.inner_text('#main .ti-bonus'), (tiles, co.inner_text('#main .ti-bonus')))
        ad.locator('details.slip summary:has-text("Settings")').click()
        ad.fill(f + 'textarea[name=models]', 'gpt-6.3-astra, extreme, GPT-6.3 Astra')
        ad.click(f + 'button.btn'); ad.wait_for_timeout(700)
        check('a wrong effort is refused with a message, nothing saved', 'must be one of: high, xhigh, max' in ad.inner_text(f + '.err') and psql("select jsonb_array_length(intake_models) from app.task_settings") == '2', ad.inner_text(f + '.err'))

        ph = person(390, 844)
        ph.goto(BASE + '/app'); ph.evaluate("([s]) => localStorage.setItem('cupel.session', s)", [co.evaluate("localStorage.getItem('cupel.session')")])
        ph.goto(BASE + '/app#intake'); ph.reload(); ph.wait_for_selector('#tabrow a', timeout=10000); settle(ph)
        check('the tab with the bonus tile and the progress line fits a phone', ph.evaluate('document.documentElement.scrollWidth') <= 392, ph.evaluate('document.documentElement.scrollWidth'))
        ph.screenshot(path=str(OUT / 'v2910_phone.png'), full_page=False)
        gp = person(390, 844); gp.goto(BASE + '/intake'); gp.wait_for_timeout(600)
        check('...and so does the guide', gp.evaluate('document.documentElement.scrollWidth') <= 392, gp.evaluate('document.documentElement.scrollWidth'))
        b.close()
    check('no browser errors', not errors, errors[:5])
finally:
    srv.terminate()
print(f'{failed} FAILED, {passed} passed' if failed else f'ALL 2.9.10 BROWSER TESTS PASSED ({passed})')
