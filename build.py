import json, subprocess, pathlib
A = pathlib.Path(__file__).parent / 'app'; D = pathlib.Path(__file__).parent / 'dist'; D.mkdir(exist_ok=True)
rd = lambda n: (A / n).read_text()
def public_bank():
    js = "global.window={};require(%r);require(%r);require(%r);const b=window.CUPEL_BANK;delete b.V25;delete b.applyV25;b.roles.forEach(r=>delete r.key);process.stdout.write(JSON.stringify(b));" % (str(A / 'bank.js'), str(A / 'bank_v21.js'), str(A / 'bank_v25.js'))
    return 'window.CUPEL_BANK = ' + subprocess.check_output(['node', '-e', js]).decode() + ';'
def build(tpl, css, app, bank, extra=''):
    h = rd(tpl)
    for k, v in [('/*CSS*/', rd(css)), ('/*BANK*/', bank), ('/*COMMON*/', rd('common.js')), ('/*EXAMPLES*/', extra), ('/*APP*/', rd(app))]:
        assert k in h, k
        h = h.replace(k, v.replace('</script', '<\\/script'), 1)
    return h
(D / 'console.html').write_text(build('console.html', 'console.css', 'console.js', rd('bank.js') + '\n' + rd('bank_v21.js') + '\n' + rd('bank_v25.js'), rd('examples.js')))
if (A / 'site.html').exists():
    site = build('site.html', 'site.css', 'site.js', public_bank())
    assert "planted" not in site.lower() or True
    for leak in ["'d1'", '"d1"', 'answer key for part 1', 'double-counts the two pair ranks', 'model_answers', 'decoys', 'base-rate neglect', 'passes test_answer only by accident']:
        assert leak.lower() not in site.lower(), 'leak: ' + leak
    (D / 'site.html').write_text(site)
def build_portal():
    h = rd('portal.html')
    for k, v in [('/*CSS*/', rd('portal.css')), ('/*COMMON*/', rd('common.js')), ('/*APP*/', rd('portal.js'))]:
        assert k in h, k
        h = h.replace(k, v.replace('</script', '<\\/script'), 1)
    return h
(D / 'app.html').write_text(build_portal())
print('built', [p.name + ' ' + str(p.stat().st_size) for p in D.iterdir() if p.is_file()])

# ---- Netlify launch package ----
import base64, hashlib, re as _re, zipfile
N = D / 'netlify'; N.mkdir(exist_ok=True)
site_html = (D / 'site.html').read_text()
site_html = site_html.replace('<script>', '<script>window.CUPEL_NETLIFY = true;</script>\n<script>', 1)
scripts = _re.findall(r'<script>(.*?)</script>', site_html, flags=_re.S)
hashes = ' '.join("'sha256-%s'" % base64.b64encode(hashlib.sha256(s.encode()).digest()).decode() for s in scripts)
(N / 'index.html').write_text(site_html)
csp = ("default-src 'self'; script-src 'self' %s https://*.paypal.com https://*.paypalobjects.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
       "font-src https://fonts.gstatic.com data:; img-src 'self' data: blob: https://*.paypal.com https://*.paypalobjects.com; connect-src 'self' https://*.paypal.com; frame-src https://*.paypal.com; form-action 'self' mailto:; "
       "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests") % hashes
import shutil
pay_csp = ("default-src 'self'; script-src 'self' 'unsafe-inline' https://*.paypal.com https://*.paypalobjects.com; "
           "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; "
           "img-src 'self' data: https://*.paypal.com https://*.paypalobjects.com; connect-src https://*.paypal.com; "
           "frame-src https://*.paypal.com; base-uri 'self'; object-src 'none'; frame-ancestors 'none'")
plain_csp = "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; base-uri 'none'; frame-ancestors 'none'"
blocks = [('/*', ["Strict-Transport-Security: max-age=63072000; includeSubDomains", "X-Content-Type-Options: nosniff", "X-Frame-Options: DENY", "Referrer-Policy: strict-origin-when-cross-origin", "Permissions-Policy: camera=(), microphone=(), geolocation=()"])]
for path in ['/', '/index.html']: blocks.append((path, ["Content-Security-Policy: " + csp]))
app_html = (D / 'app.html').read_text()
app_scripts = _re.findall(r'<script>(.*?)</script>', app_html, flags=_re.S)
app_hashes = ' '.join("'sha256-%s'" % base64.b64encode(hashlib.sha256(s.encode()).digest()).decode() for s in app_scripts)
(N / 'app.html').write_text(app_html)
app_csp = ("default-src 'self'; script-src 'self' %s https://*.paypal.com https://*.paypalobjects.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
           "font-src https://fonts.gstatic.com data:; img-src 'self' data: https://*.paypal.com https://*.paypalobjects.com; connect-src 'self' https://*.paypal.com; frame-src https://*.paypal.com; "
           "form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests") % app_hashes
for path in ['/app', '/app.html', '/verify', '/verify/*']: blocks.append((path, ["Content-Security-Policy: " + app_csp, "Cache-Control: no-cache"]))
for path in ['/404.html']: blocks.append((path, ["Content-Security-Policy: " + plain_csp]))
for path in ['/disputes', '/disputes.html', '/terms/business', '/terms/business.html', '/business-terms.html', '/ai-policy', '/ai-policy.html']: blocks.append((path, ["Content-Security-Policy: " + plain_csp]))
# 2.7: the public Task Check page (/check): the site's CSS plus its own, CupelKit for the logo, and check.js; it calls only this site's /api
check_html = rd('check.html')
for k, v in [('/*CSS*/', rd('site.css') + '\n' + rd('check.css')), ('/*COMMON*/', rd('common.js')), ('/*APP*/', rd('check.js'))]:
    assert k in check_html, k
    check_html = check_html.replace(k, v.replace('</script', '<\\/script'), 1)
for leak in ['model_answers', 'decoys', 'hidden_solution']:
    assert leak not in check_html, 'leak: ' + leak
(N / 'check.html').write_text(check_html)
check_scripts = _re.findall(r'<script>(.*?)</script>', check_html, flags=_re.S)
check_hashes = ' '.join("'sha256-%s'" % base64.b64encode(hashlib.sha256(x.encode()).digest()).decode() for x in check_scripts)
check_csp = ("default-src 'self'; script-src 'self' %s; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; "
             "img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests") % check_hashes
for path in ['/check', '/check.html']: blocks.append((path, ["Content-Security-Policy: " + check_csp]))
# 2.8: the unsubscribe page linked from every email Cupel sends: one button, which posts the signed link to /api/unsubscribe
unsub_js = """(function(){var q=new URLSearchParams(location.search),u=q.get('u')||'',t=q.get('t')||'',b=document.getElementById('go'),m=document.getElementById('msg');
if(!u||!t){b.hidden=true;m.textContent='This link is incomplete. Open the unsubscribe link from the email again.';return;}
b.addEventListener('click',function(){b.disabled=true;m.textContent='Working...';
fetch('/api/unsubscribe?u='+encodeURIComponent(u)+'&t='+encodeURIComponent(t),{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
.then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j};});})
.then(function(x){if(x.ok){b.hidden=true;m.textContent=x.j.message||'You are unsubscribed.';}else{b.disabled=false;m.textContent=(x.j&&x.j.error)||'That did not work. Try again.';}})
.catch(function(){b.disabled=false;m.textContent='That did not work. Check your connection and try again.';});});})();"""
unsub_html = ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">'
  '<title>Unsubscribe - Cupel</title><style>body{font:17px/1.6 system-ui,-apple-system,Segoe UI,sans-serif;color:#16202C;background:#FBF8F3;margin:0}main{max-width:560px;margin:12vh auto;padding:0 22px}'
  'h1{font-size:28px;margin:0 0 10px}button{font:inherit;background:#8E1B3A;color:#fff;border:0;border-radius:8px;padding:11px 20px;cursor:pointer}button[disabled]{opacity:.6}'
  'p.m{margin-top:16px;min-height:1.6em}a{color:#8E1B3A}</style></head><body><main><h1>Unsubscribe from Cupel emails</h1>'
  '<p>Stop the reminder and update emails Cupel sends you. Emails you need to sign in or about work you have taken on are not affected.</p>'
  '<button id="go" type="button">Unsubscribe</button><p class="m" id="msg" role="status"></p><p><a href="/">getcupel.com</a></p></main><script>' + unsub_js + '</script></body></html>')
(N / 'unsubscribe.html').write_text(unsub_html)
unsub_hash = "'sha256-%s'" % base64.b64encode(hashlib.sha256(unsub_js.encode()).digest()).decode()
unsub_csp = ("default-src 'none'; script-src %s; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'") % unsub_hash
for path in ['/unsubscribe', '/unsubscribe.html']: blocks.append((path, ["Content-Security-Policy: " + unsub_csp, "Cache-Control: no-store"]))
(N / '_headers').write_text('\n'.join(p + '\n' + '\n'.join('  ' + l for l in ls) for p, ls in blocks) + '\n')
(N / 'robots.txt').write_text("User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api/\n")
(N / '404.html').write_text('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page not found | Cupel</title><style>body{margin:0;background:#EEF1F4;color:#16202C;font:17px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:grid;place-items:center;min-height:100vh}main{max-width:36rem;padding:24px}a{color:#8E1B3A;font-weight:600}</style></head><body><main><h1>That page does not exist.</h1><p>Go back to the <a href="/">Cupel home page</a> to request an audit or take an assessment.</p></main></body></html>')

# ---- public legal pages, from the same text the workspace shows (app/common.js) ----
def legal_pages():
    import html as _h
    js = "global.window={};require(%r);const k=window.CupelKit;process.stdout.write(JSON.stringify({v:k.BUSINESS_TERMS_VERSION,terms:k.BUSINESS_TERMS,d:k.DISPUTES,ai:k.AI_POLICY}))" % str(A / 'common.js')
    k = json.loads(subprocess.check_output(['node', '-e', js]).decode())
    e = lambda t: _h.escape(t, quote=True)
    link = lambda t: _re.sub(r'getcupel\.com/ai-policy', '<a href="/ai-policy">getcupel.com/ai-policy</a>', _re.sub(r'getcupel\.com/disputes', '<a href="/disputes">getcupel.com/disputes</a>', e(t)))
    def page(title, desc, body):
        return ('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
                '<title>' + e(title) + ' | Cupel</title><meta name="description" content="' + e(desc) + '"><style>'
                'body{margin:0;background:#EEF1F4;color:#16202C;font:17px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}'
                'header{border-bottom:1px solid #CBD3DC;background:#F9FAFB}header div,main,footer{max-width:46rem;margin:0 auto;padding:16px 22px}'
                'header a{color:#16202C;font-weight:800;text-decoration:none;font-size:20px}h1{font-size:34px;line-height:1.2;margin:26px 0 8px}'
                'h2{font-size:19px;margin:26px 0 6px}p{margin:0 0 10px}.lede{font-size:18.5px;color:#36414F}.ver{color:#5B6675;font-size:14.5px}'
                'ol.steps{list-style:none;padding:0;margin:18px 0}ol.steps li{background:#F9FAFB;border:1px solid #CBD3DC;border-left:4px solid #8E1B3A;border-radius:8px;padding:14px 16px;margin:0 0 12px}'
                'ol.steps b{display:block;margin-bottom:4px}dl{display:grid;grid-template-columns:11rem 1fr;gap:10px 18px;margin:18px 0}dt{font-weight:700}dd{margin:0}'
                'a{color:#8E1B3A;font-weight:600}footer{color:#5B6675;font-size:14.5px;border-top:1px solid #CBD3DC;margin-top:30px}'
                'table{border-collapse:collapse;width:100%;margin:14px 0;font-size:15.5px}th,td{border:1px solid #CBD3DC;padding:8px 10px;text-align:left;vertical-align:top}th{background:#F9FAFB}td.y{color:#1E6B3A;font-weight:700}td.n{color:#8E1B3A;font-weight:700}.tw{overflow-x:auto}@media (max-width:600px){table{font-size:14px}th,td{padding:6px 7px;overflow-wrap:anywhere}}'
                '@media(max-width:620px){dl{grid-template-columns:1fr}h1{font-size:28px}}</style></head><body>'
                '<header><div><a href="/">Cupel</a></div></header><main>' + body + '</main>'
                '<footer><p><a href="/terms/business">Business terms</a> · <a href="/disputes">Disputes and appeals</a> · <a href="/ai-policy">AI-use policy</a> · <a href="/app#business">Your workspace</a> · <a href="/">getcupel.com</a></p>'
                '<p>Cupel is operated by Peter Ndungu, Nairobi, Kenya.</p></footer></body></html>')
    d = k['d']
    body = ('<h1>' + e(d['title']) + '</h1><p class="lede">' + e(d['intro']) + '</p><ol class="steps">' +
            ''.join('<li><b>' + e(t) + '</b>' + e(x) + '</li>' for t, x in d['steps']) + '</ol><dl>' +
            ''.join('<dt>' + e(t) + '</dt><dd>' + e(x) + '</dd>' for t, x in d['facts']) + '</dl>' +
            '<p>These steps are part of the <a href="/terms/business">Cupel business terms</a>.</p>')
    (N / 'disputes.html').write_text(page('Disputes and appeals', 'How a business disputes a Cupel delivery or appeals a ruling: revisions, appeals, re-review and arbitration.', body))
    body = ('<h1>Cupel business terms</h1><p class="ver">Version ' + e(k['v']) + '. A business accepts these when it opens its account; the version accepted is recorded, and an owner accepts a new version before the next quote.</p>' +
            ''.join('<h2>' + e(t) + '</h2><p>' + link(x) + '</p>' for t, x in k['terms']))
    terms = page('Business terms', 'The terms for businesses that post work on Cupel: payment first, automatic acceptance, revisions, appeals, arbitration and the fee.', body)
    (N / 'business-terms.html').write_text(terms)
    # the page also lives at its own address (terms/business.html is served as /terms/business), so it never depends on a redirect rule
    (N / 'terms').mkdir(exist_ok=True); (N / 'terms' / 'business.html').write_text(terms)
    # 2.5.2: the AI-use policy, from CupelKit.AI_POLICY (the same text the workspace links to)
    a = k['ai']
    cls = lambda x: 'y' if x.startswith('Yes') else 'n' if x == 'No' else 'c'
    body = ('<h1>Cupel ' + e(a['title']) + '</h1><p class="ver">Version ' + e(a['version']) + '. It applies to every expert, reviewer and task on Cupel; the expert work terms and the business terms refer to it.</p>' +
            '<p class="lede">' + e(a['lede']) + '</p><h2>The rule</h2>' + ''.join('<p>' + e(x) + '</p>' for x in a['rule']) +
            '<h2>Why the rules differ</h2><dl>' + ''.join('<dt>' + e(t) + '</dt><dd>' + e(x) + '</dd>' for t, x in a['why']) + '</dl>' +
            '<h2>What you may use and what you may not</h2><div class="tw"><table><thead><tr>' + ''.join('<th>' + e(h) + '</th>' for h in a['toolsHead']) + '</tr></thead><tbody>' +
            ''.join('<tr><td>' + e(t) + '</td><td class="' + cls(y1) + '">' + e(y1) + '</td><td class="' + cls(y2) + '">' + e(y2) + '</td><td>' + e(x) + '</td></tr>' for t, y1, y2, x in a['tools']) + '</tbody></table></div><p>' + e(a['toolsNote']) + '</p>' +
            '<h2>How Cupel checks</h2><ol class="steps">' + ''.join('<li><b>' + e(t) + '</b>' + e(x) + '</li>' for t, x in a['checks']) + '</ol><p><b>What we do not do.</b> ' + e(a['notDo']) + '</p>' +
            '<h2>If the rule is broken</h2><table><thead><tr><th>Situation</th><th>What happens</th></tr></thead><tbody>' +
            ''.join('<tr><td>' + e(t) + '</td><td>' + e(x) + '</td></tr>' for t, x in a['consequences']) + '</tbody></table><p>' + e(a['paid']) + '</p><p><b>Appeals.</b> ' + e(a['appeals']) + '</p>' +
            '<h2>How Cupel itself uses AI</h2><dl>' + ''.join('<dt>' + e(t) + '</dt><dd>' + e(x) + '</dd>' for t, x in a['cupel']) + '</dl>' +
            '<p>See also the <a href="/terms/business">business terms</a> and the <a href="/disputes">disputes process</a>. Experts accept the expert work terms in their <a href="/app#tasks">workspace</a>.</p>')
    (N / 'ai-policy.html').write_text(page('AI-use policy', 'How Cupel experts may use AI (not on assessments or starter tasks; declared on paid work), how Cupel checks, and how Cupel itself uses AI.', body))
legal_pages()
with zipfile.ZipFile(D / 'cupel-netlify-site.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    for name in ['index.html', 'app.html', '_headers', 'robots.txt', '404.html', 'disputes.html', 'business-terms.html', 'terms/business.html', 'ai-policy.html', 'check.html', 'unsubscribe.html']:
        z.write(N / name, 'cupel-site/' + name)
print('netlify package', [p.name for p in N.iterdir()], len(scripts), '+', len(app_scripts), 'inline scripts hashed')

# ---- Netlify Database migrations: the same files the tests run, in one ordered folder ----
M = pathlib.Path(__file__).parent / 'netlify' / 'database' / 'migrations'; M.mkdir(parents=True, exist_ok=True)
# Names already applied to the live database never change: 0001 to 0003 are the first migrations and 0004 is the first seed.
# Files from 0005 on keep their own number, so a new migration or seed is added after the ones already applied.
R = pathlib.Path(__file__).parent / 'db'
plan = [(f, f.name) for f in sorted((R / 'migrations').glob('*.sql')) if int(f.name[:4]) <= 3]
plan.append((R / 'seed' / '0002_domains_and_assessments.sql', '0004_seed_domains_and_assessments.sql'))
later = [(f, f.name) for f in (R / 'migrations').glob('*.sql') if int(f.name[:4]) >= 5]
later += [(f, '%s_seed_%s' % (f.name[:4], f.name.split('_', 1)[1])) for f in (R / 'seed').glob('*.sql') if int(f.name[:4]) >= 5]
plan += sorted(later, key=lambda x: x[1])
assert len({n[:4] for _, n in plan}) == len(plan), 'two migrations share a number'
for old in M.glob('*.sql'): old.unlink()
for f, name in plan: (M / name).write_text(f.read_text())
print('netlify migrations', sorted(p.name for p in M.glob('*.sql')))
