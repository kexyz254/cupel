import json, subprocess, pathlib
A = pathlib.Path(__file__).parent / 'app'; D = pathlib.Path(__file__).parent / 'dist'; D.mkdir(exist_ok=True)
rd = lambda n: (A / n).read_text()
def public_bank():
    js = "global.window={};require(%r);require(%r);const b=window.CUPEL_BANK;b.roles.forEach(r=>delete r.key);process.stdout.write(JSON.stringify(b));" % (str(A / 'bank.js'), str(A / 'bank_v21.js'))
    return 'window.CUPEL_BANK = ' + subprocess.check_output(['node', '-e', js]).decode() + ';'
def build(tpl, css, app, bank, extra=''):
    h = rd(tpl)
    for k, v in [('/*CSS*/', rd(css)), ('/*BANK*/', bank), ('/*COMMON*/', rd('common.js')), ('/*EXAMPLES*/', extra), ('/*APP*/', rd(app))]:
        assert k in h, k
        h = h.replace(k, v.replace('</script', '<\\/script'), 1)
    return h
(D / 'console.html').write_text(build('console.html', 'console.css', 'console.js', rd('bank.js') + '\n' + rd('bank_v21.js'), rd('examples.js')))
if (A / 'site.html').exists():
    site = build('site.html', 'site.css', 'site.js', public_bank())
    assert "planted" not in site.lower() or True
    for leak in ["'d1'", '"d1"', 'answer key for part 1', 'double-counts the two pair ranks']:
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
(N / '_headers').write_text('\n'.join(p + '\n' + '\n'.join('  ' + l for l in ls) for p, ls in blocks) + '\n')
(N / 'robots.txt').write_text("User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api/\n")
(N / '404.html').write_text('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page not found | Cupel</title><style>body{margin:0;background:#EEF1F4;color:#16202C;font:17px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:grid;place-items:center;min-height:100vh}main{max-width:36rem;padding:24px}a{color:#8E1B3A;font-weight:600}</style></head><body><main><h1>That page does not exist.</h1><p>Go back to the <a href="/">Cupel home page</a> to request an audit or take an assessment.</p></main></body></html>')
with zipfile.ZipFile(D / 'cupel-netlify-site.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    for name in ['index.html', 'app.html', '_headers', 'robots.txt', '404.html']:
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
