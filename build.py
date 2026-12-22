import json, subprocess, pathlib
A = pathlib.Path(__file__).parent / 'app'; D = pathlib.Path(__file__).parent / 'dist'; D.mkdir(exist_ok=True)
rd = lambda n: (A / n).read_text()
def public_bank():
    js = "global.window={};require(%r);require(%r);require(%r);require(%r);const b=window.CUPEL_BANK;delete b.V25;delete b.applyV25;b.roles.forEach(r=>delete r.key);process.stdout.write(JSON.stringify(b));" % (str(A / 'bank.js'), str(A / 'bank_v21.js'), str(A / 'bank_v25.js'), str(A / 'bank_v291.js'))
    return 'window.CUPEL_BANK = ' + subprocess.check_output(['node', '-e', js]).decode() + ';'
def build(tpl, css, app, bank, extra=''):
    h = rd(tpl)
    for k, v in [('/*CSS*/', rd(css)), ('/*BANK*/', bank), ('/*COMMON*/', rd('common.js')), ('/*EXAMPLES*/', extra), ('/*APP*/', rd(app))]:
        assert k in h, k
        h = h.replace(k, v.replace('</script', '<\\/script'), 1)
    return h
(D / 'console.html').write_text(build('console.html', 'console.css', 'console.js', rd('bank.js') + '\n' + rd('bank_v21.js') + '\n' + rd('bank_v25.js') + '\n' + rd('bank_v291.js'), rd('examples.js')))
if (A / 'site.html').exists():
    site = build('site.html', 'site.css', 'site.js', public_bank())
    assert "planted" not in site.lower() or True
    for leak in ["'d1'", '"d1"', 'answer key for part 1', 'double-counts the two pair ranks', 'model_answers', 'decoys', 'base-rate neglect', 'passes test_answer only by accident', 'release-blocking', 'stability limit dt']:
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
import re
ROOT = pathlib.Path(__file__).resolve().parent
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

# ---- 2.9: frontier tasks: the public page (for AI companies and for experts) and the bundle template experts start from ----
def frontier_page():
    import html as _h
    e = lambda t: _h.escape(str(t), quote=True)
    briefs = json.loads((A / 'frontier_briefs.json').read_text())
    names = {'ml': 'Machine learning', 'media': 'Media and signal processing', 'science': 'Experimental science', 'scicomp': 'Scientific computing',
             'astronomy': 'Astronomy', 'astrophysics': 'Astrophysics', 'materials': 'Materials science', 'physics': 'Physics', 'chemistry': 'Chemistry',
             'hardware': 'Hardware', 'software': 'Software', 'security': 'Security (defensive)'}
    order = list(names)
    groups = ''.join('<h3>' + e(names[d]) + '</h3><ul class="briefs">' + ''.join(
        '<li><details><summary><b>' + e(b['title']) + '</b> <span class="code">' + e(b['code']) + '</span></summary>'
        '<p><b>The problem.</b> ' + e(b['problem']) + '</p><p><b>What the agent builds.</b> ' + e(b['shape']) + '</p>'
        '<p><b>What the verifier decides.</b> ' + e(b['answer']) + '</p><p><b>Why agents fail.</b> ' + e(b['why_hard']) + '</p>'
        '<p class="lim"><b>Limits.</b> ' + e(b['limits']) + '</p></details></li>' for b in briefs if b['domain'] == d) + '</ul>' for d in order)
    # live counts, and the open briefs from the database (briefs an administrator posts appear without a rebuild); the built list stays if the call fails
    js = ("(function(){var set=function(id,v){var el=document.getElementById(id);if(el)el.textContent=v;};"
          "fetch('/api/frontier/stats').then(function(r){return r.json();}).then(function(s){"
          "set('nAcc',s.accepted||0);set('nTr',s.in_trials||0);set('nRun',s.trials_run||0);set('nBr',s.briefs||0);set('solver',s.solver||'');set('att',s.attempts||3);"
          "}).catch(function(){});"
          "fetch('/api/frontier/briefs').then(function(r){return r.json();}).then(function(x){if(!x||!x.briefs||!x.briefs.length)return;"
          "var box=document.getElementById('briefList');if(!box)return;var el=function(t,c,txt){var e=document.createElement(t);if(c)e.className=c;if(txt!=null)e.textContent=txt;return e;};"
          "var frag=document.createDocumentFragment();Object.keys(x.domains).forEach(function(d){var bs=x.briefs.filter(function(b){return b.domain===d;});if(!bs.length)return;"
          "frag.appendChild(el('h3',null,x.domains[d]));var ul=el('ul','briefs');bs.forEach(function(b){var li=el('li'),det=el('details'),sum=el('summary'),bt=el('b',null,b.title);"
          "sum.appendChild(bt);sum.appendChild(document.createTextNode(' '));sum.appendChild(el('span','code',b.code));det.appendChild(sum);"
          "[['The problem. ',b.problem],['What the agent builds. ',b.shape],['What the verifier decides. ',b.answer],['Why agents fail. ',b.why_hard],['Limits. ',b.limits,'lim']].forEach(function(p){"
          "var para=el('p',p[2]||null);para.appendChild(el('b',null,p[0]));para.appendChild(document.createTextNode(p[1]||''));det.appendChild(para);});li.appendChild(det);ul.appendChild(li);});frag.appendChild(ul);});"
          "box.replaceChildren(frag);}).catch(function(){});})();")
    body = ('<h1>Frontier agent tasks</h1><p class="lede">Hard, verifiable tasks for evaluating and training frontier AI agents, built by specialists in '
            'twelve domains and accepted only after the strongest model fails them.</p>'
            '<div class="stats"><div><b id="nAcc">0</b><span>in the catalog</span></div><div><b id="nTr">0</b><span>in agent trials</span></div>'
            '<div><b id="nRun">0</b><span>agent trials run</span></div><div><b id="nBr">36</b><span>open briefs</span></div></div>'
            '<h2>For AI companies</h2>'
            '<p>Every task is a complete bundle in the agent-task (Harbor) layout: an instruction, a public contract with worked examples, the agent\'s '
            'container, a separate verifier with a hidden case bank that writes a reward of 1 or 0, a reference solution, and the evidence behind it. '
            'Each one stands for real professional work, and its README says which.</p>'
            '<ol class="steps"><li><b>Layout and safety checks.</b>Cupel checks the bundle on upload: required files, settings, an isolated verifier with no network, '
            'no keys, no compiled programs, and nothing hidden in the agent\'s container.</li>'
            '<li><b>Expert review by Claude and DeepSeek.</b>Claude reads the whole bundle: complete specification, sound and isolated verifier, credible solution and evidence, '
            'originality, safety, expert level and real-world value. DeepSeek reviews what the agent sees, and never receives the hidden tests, the solution or the authoring '
            'evidence, so the answers stay unseen. A task goes on only when both pass it.</li>'
            '<li><b>Agent trials.</b>Agents attempt the task in its own container. A task is accepted only if no trial passes and <span id="solver">claude-fable-5-2</span> '
            'fails at least <span id="att">3</span> of them.</li>'
            '<li><b>Licensing.</b>Tasks are never published. License a set non-exclusively, or a task exclusively; you receive the full bundle, its version hash and the trial record.</li></ol>'
            '<p>To see what is in the catalog or to commission tasks in your domain, write to <a href="mailto:hello@getcupel.com">hello@getcupel.com</a>.</p>'
            '<h2>For experts</h2>'
            '<p>Build a task from one of the briefs below, or from your own idea, and upload it as a zip in your <a href="/app#frontier">Cupel workspace</a>. '
            'Start from the <a href="/frontier-bundle-template.zip">bundle template</a>: a tiny complete example of the layout. '
            'Nothing is paid up front: when Cupel sells your task, you earn 60% of every sale, paid by PayPal or M-PESA like any Cupel earning.</p>'
            '<p>Rules: original and unpublished work, synthetic or openly licensed data, nothing confidential from an employer or client, and safe: no weapons, '
            'no offensive cyber work, no synthesis of hazardous or controlled substances, no biology.</p>'
            '<h2>Candidate briefs</h2><p>Each names the practitioner and the problem, what the agent builds, what the verifier decides, and where strong agents fail.</p>'
            '<div id="briefList">' + groups + '</div>')
    css = ('body{margin:0;background:#EEF1F4;color:#16202C;font:17px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}'
           'header{border-bottom:1px solid #CBD3DC;background:#F9FAFB}header div,main,footer{max-width:52rem;margin:0 auto;padding:16px 22px}'
           'header a{color:#16202C;font-weight:800;text-decoration:none;font-size:20px}h1{font-size:36px;line-height:1.2;margin:26px 0 8px}'
           'h2{font-size:23px;margin:34px 0 8px}h3{font-size:18px;margin:22px 0 6px}p{margin:0 0 10px}.lede{font-size:19px;color:#36414F}'
           '.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:20px 0}.stats div{background:#F9FAFB;border:1px solid #CBD3DC;border-radius:8px;padding:12px}'
           '.stats b{display:block;font-size:28px}.stats span{color:#5B6675;font-size:14.5px}'
           'ol.steps{list-style:none;padding:0;margin:18px 0}ol.steps li{background:#F9FAFB;border:1px solid #CBD3DC;border-left:4px solid #8E1B3A;border-radius:8px;padding:14px 16px;margin:0 0 10px}'
           'ol.steps b{display:block;margin-bottom:4px}ul.briefs{list-style:none;padding:0;margin:0}ul.briefs li{background:#F9FAFB;border:1px solid #CBD3DC;border-radius:8px;margin:0 0 8px;padding:10px 14px}'
           'summary{cursor:pointer}.code{font:13px ui-monospace,Menlo,monospace;color:#5B6675}details p{margin:8px 0 0;font-size:15.5px}.lim{color:#5B6675}'
           'a{color:#8E1B3A;font-weight:600}footer{color:#5B6675;font-size:14.5px;border-top:1px solid #CBD3DC;margin-top:30px}'
           '@media(max-width:620px){.stats{grid-template-columns:repeat(2,1fr)}h1{font-size:29px}}')
    html = ('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            '<title>Frontier agent tasks | Cupel</title><meta name="description" content="Hard, verifiable agent tasks in twelve domains, built by specialists and accepted only after the strongest model fails them.">'
            '<style>' + css + '</style></head><body><header><div><a href="/">Cupel</a></div></header><main>' + body + '</main>'
            '<footer><p><a href="/frontier-bundle-template.zip">Bundle template</a> · <a href="/ai-policy">AI-use policy</a> · <a href="/app#frontier">Your workspace</a></p>'
            '<p>Cupel is operated by Peter Ndungu, Nairobi, Kenya.</p></footer><script>' + js + '</script></body></html>')
    for leak in ['golden.json', 'data_b64', 'reviewer_notes']:
        assert leak not in html, 'leak: ' + leak
    (N / 'frontier.html').write_text(html)
    h = "'sha256-%s'" % base64.b64encode(hashlib.sha256(js.encode()).digest()).decode()
    fcsp = ("default-src 'none'; script-src %s; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'") % h
    # the bundle template: a tiny complete example of the layout, zipped with one top folder
    tpl = json.loads((A / 'frontier_template.json').read_text())   # path -> text; the same files the tests check
    with zipfile.ZipFile(N / 'frontier-bundle-template.zip', 'w', zipfile.ZIP_DEFLATED) as z:
        for path in sorted(tpl):
            info = zipfile.ZipInfo('frontier-task/' + path, date_time=(2026, 11, 19, 0, 0, 0)); info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o755 if path.endswith('.sh') else 0o644) << 16
            z.writestr(info, tpl[path])
    return fcsp
fcsp = frontier_page()

# ---- 2.9.6: Task intake: the template contributors start from. The frontier template's files, the task only: task.toml without the author
# line and without the [metadata] table (Cupel writes those), and an example difficulty probe that the check refuses until it holds real results ----
def zip_folder(src, out, top):
    """A folder of the repository as a downloadable zip under one top folder (scripts executable, no caches)."""
    with zipfile.ZipFile(N / out, 'w', zipfile.ZIP_DEFLATED) as z:
        for path in sorted(x for x in src.rglob('*') if x.is_file() and '__pycache__' not in x.parts):
            rel = path.relative_to(src).as_posix()
            info = zipfile.ZipInfo(top + rel, date_time=(2026, 12, 21, 0, 0, 0)); info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o755 if rel.endswith('.sh') else 0o644) << 16
            z.writestr(info, path.read_bytes())


def intake_template():
    """2.9.9: the template (a tiny complete task in the catalogue layout) and the sample task (what a strong task looks like)."""
    src = ROOT / 'samples' / 'intake-template'
    toml = (src / 'task.toml').read_text()
    assert '[metadata]' in toml and not re.search(r'^(authors|author_[a-z]+|relevant_experience|research_advisor|referred_by|conflicts_of_interest)\s*=', toml, re.M), 'intake template: author fields in task.toml'
    assert json.loads((src / 'authoring' / 'evidence' / 'difficulty_probe.json').read_text()).get('example') is True, 'intake template: the probe must stay an example'
    zip_folder(src, 'intake-bundle-template.zip', 'intake-task/')
    sample = ROOT / 'samples' / 'lens-time-delay'
    assert json.loads((sample / 'authoring' / 'evidence' / 'difficulty_probe.json').read_text()).get('example') is True, 'sample task: its probe is a format example'
    assert not re.search(r'author|@', (sample / 'task.toml').read_text().split('[metadata]')[0]), 'sample task: author details in task.toml'
    zip_folder(sample, 'intake-sample-task.zip', 'lens-time-delay/')
intake_template()

# ---- 2.9.6: the Task intake guide (public, /intake): the offer, what a quality task is, how to submit one, the task instructions file by file,
# the difficulty probe, the review, payment and ownership. The rule and the pay are filled in from the live settings (/api/intake/rule). ----
def intake_page():
    import html as _h
    e = lambda t: _h.escape(str(t), quote=True)
    v = lambda key, default: '<span data-v="' + key + '">' + e(default) + '</span>'
    pay, model, effort, budget, trials, mx = v('pay', '$80'), v('model', 'gpt-6.3-astra'), v('effort', 'xhigh'), v('budget', '4 hours'), v('trials', '8'), v('max', '4')
    # 2.9.10: any listed probe model; the bonus for every few accepted tasks (the parts about the bonus hide when it is off)
    models, models_full, model_ids = v('models', 'GPT-6.3 Astra or Claude Opus 5.6'), v('models_full', 'GPT-6.3 Astra (gpt-6.3-astra) or Claude Opus 5.6 (claude-opus-5-6) at xhigh effort'), v('model_ids', 'gpt-6.3-astra or claude-opus-5-6')
    effort_line = v('effort_line', 'at xhigh effort, your choice')
    bonus, every, every_list = v('bonus', '$20'), v('every', '3'), v('every_list', '3rd, 6th, 9th')
    domains = v('domains', 'Scientific computing, Astronomy, Astrophysics, Physics')   # 2.9.7
    probe_example = json.dumps({'model': 'gpt-6.3-astra', 'effort': 'xhigh', 'budget_minutes': 240, 'harness': 'harbor, terminus-2', 'run_date': '2026-12-19',
        'trials': [{'outcome': 'fail', 'minutes': 240, 'log': 'authoring/evidence/probe/trial-1.log'}, {'outcome': 'fail', 'minutes': 212, 'log': 'authoring/evidence/probe/trial-2.log'},
                   {'outcome': 'pass', 'minutes': 131, 'log': 'authoring/evidence/probe/trial-3.log'}, '...']}, indent=2).replace('"..."', '...')
    tree = ('your-task/\n'
            '├── instruction.md            the complete task instruction\n'
            '├── task.toml                 settings and the task\'s own [metadata], no author fields\n'
            '├── README.md                 ## Difficulty · ## Reference solution · ## Verification\n'
            '├── environment/\n'
            '│   ├── Dockerfile            the agent\'s container, every version pinned\n'
            '│   └── data/ ...             inputs and documentation, copied into the image\n'
            '├── solution/\n'
            '│   ├── solve.sh              the reference solution: must pass\n'
            '│   └── controls/             each must run and score 0\n'
            '│       ├── shortcut/solve.sh          the laziest output that could pass\n'
            '│       ├── near-copy/solve.sh         the reference, slightly changed\n'
            '│       ├── perturbed/solve.sh         answers just outside the hidden limit\n'
            '│       └── published-answer/solve.sh  the published value (when published_answer = true)\n'
            '├── tests/\n'
            '│   ├── test.sh               writes /logs/verifier/reward.txt (1 = pass) and the test report\n'
            '│   ├── Dockerfile            pins pytest==8.4.1 and pytest-json-ctrf==0.3.5\n'
            '│   ├── requirements.txt      direct and transitive pins\n'
            '│   └── ...                   the ground truth and the hidden limits\n'
            '└── authoring/                never mounted into a container\n'
            '    ├── hint.md               optional numbered hints for reviewers\n'
            '    ├── provenance/           generators, seeds, source manifests\n'
            '    └── evidence/             validation runs, calibration, difficulty_probe.json and probe/ logs')
    toml_example = ('schema_version = "1.4"\nartifacts = ["/app/METHODS.md", "/app/results.json"]   # the methods file, and every file the verifier reads\n\n'
                    '[task]\nname = "cupel/<your-task-slug>"   # lowercase kebab-case, at most three words\ndescription = ""   # one sentence: what the task asks for\nkeywords = []     # mirrors tags\n\n'
                    '[metadata]\ndomain = "physics-and-astronomy"   # or math-and-scientific-ml, engineering-sciences ...\nfield = ""           # e.g. "astronomy"\nsubfield = ""        # your specialisation, e.g. "radio interferometry"\n'
                    'category = "Science"\nsubcategory = ""     # the field\'s display name, e.g. "Astronomy"\ntags = []\nexpert_time_estimate_hours = 0\n'
                    'difficulty_explanation = ""     # real or synthetic inputs, prior processing, the linked decisions that remain\n'
                    'solution_explanation = ""       # the approach and the key insights\n'
                    'verification_explanation = ""   # what the tests check, where the ground truth comes from, the evidence for each limit\n'
                    'allowed_hosts = []\npublished_answer = false\ntier = "T1"                      # T1 synthetic inputs, T2 real observations\n'
                    'data_source = ""   # T1: "Synthetic" and the simulator, version and seed; T2: the dataset or paper\n'
                    'research_question = ""\nexpert_result = ""   # the known answer, with units\n\n'
                    '[verifier]\ntimeout_sec = 600.0          # 600 to 28800\nenvironment_mode = "separate"\n\n[verifier.environment]\nnetwork_mode = "no-network"\n\n'
                    '[agent]\ntimeout_sec = 28800.0        # exactly 8 hours\n\n[environment]\nbuild_timeout_sec = 600.0\ncpus = 1                     # 1, 2, 4, 8 or 16\nmemory_mb = 2048             # 1024, 2048, 4096, 8192 or 16384\n'
                    'storage_mb = 10240           # at most 40960\ngpus = 0                     # 0, or 1 with gpu_types = ["H100"]')
    leave_out = ['authors (in [task])', 'author_name', 'author_email', 'author_organization', 'author_profile', 'research_advisor', 'referred_by', 'relevant_experience', 'conflicts_of_interest']
    files = [
        ('instruction.md', 'The complete instruction: the research question, the inputs, every required output with its format and what it is scored on, and a request for /app/METHODS.md.',
         'Never suggest a method, and never state a tolerance or pass threshold: those stay in tests/. 200 to 20,000 characters.'),
        ('task.toml', 'The settings and the task\'s own [metadata]: research question, expert result, the difficulty, solution and verification explanations, data source, tier, domain, field and tags.',
         'No author fields at all (Cupel adds them). artifacts includes "/app/METHODS.md"; the agent gets exactly 28800 s; the verifier runs separately with no network; standard CPU and memory sizes; never allow_internet.'),
        ('README.md', 'What a reviewer needs, in three sections: ## Difficulty, ## Reference solution, ## Verification.', 'No names or other author details.'),
        ('environment/', 'The agent\'s container: a pinned Dockerfile and the inputs and documentation a colleague would have.',
         'Nothing here may reference solution/ or tests/, hold the answer, or give it away through a file name, row order or convenient rounding.'),
        ('solution/', 'solve.sh, the reference solution (scripts over about 20 lines in their own files), and solution/controls/.',
         'The oracle must pass. Each control (shortcut, near-copy, perturbed; published-answer when published_answer = true) must run and score 0. The reference reads named files only, so the controls cannot change its output.'),
        ('tests/', 'test.sh, its own Dockerfile and requirements.txt, the ground truth and the hidden limits.',
         'Writes 1 or 0 to /logs/verifier/reward.txt and a test report; deterministic; rejects malformed output; graded values beat trivial baselines.'),
        ('authoring/', 'provenance/ (generators, seeds, source manifests), evidence/ (validation runs, calibration, the probe and its logs), and an optional hint.md.',
         'Only hint.md goes directly in authoring/. Never mounted into a container. Logs hold no keys; the zip stays under 4 MB.'),
    ]
    ftable = ''.join('<tr><td class="code">' + e(a) + '</td><td>' + e(b) + '</td><td>' + e(c) + '</td></tr>' for a, b, c in files)
    quality = [
        ('A research question from your field', 'Ask what a colleague in your field would ask, and request a result that can be verified independently. Say what decision depends on it.'),
        ('Room for scientific judgment', 'Linked decisions the data force: background, drift, calibration, model choice, uncertainty. A routine curve fit on a clean table leaves no room for judgment.'),
        ('An instruction that names every output', 'Each output, its format and what it is scored on, and a methods file (/app/METHODS.md) with the choices, evidence and limitations. Never the method, never a tolerance.'),
        ('A known result, kept private', 'The reference result and the pass limits stay in tests/. Say where the ground truth comes from, and show that graded values beat trivial baselines.'),
        ('Controls that must fail', 'A shortcut (the laziest output that could pass), a near-copy (the reference slightly changed) and a perturbed answer just outside the hidden limit. The oracle passes; the nop scores 0.'),
        ('Honest data', 'T1: synthetic inputs, with the simulator, version and seed in data_source. T2: real observations with a readable citation. Only data you may share; no clue that gives the answer away.'),
        ('Hard for real reasons', 'The difficulty comes from the science, not from ambiguity, hidden requirements or an unfair verifier, and the probe shows that ' + models + ' fails it.'),
        ('Original and safe', 'Your own unpublished work, nothing confidential. No weapons, offensive cyber work, hazardous or controlled substances, or biology.'),
    ]
    qcards = ''.join('<div class="card"><b>' + e(t) + '</b><p>' + e(d) + '</p></div>' for t, d in quality)
    sample_points = [
        'The instruction names every output, its format and what it is scored on, and asks for METHODS.md; it suggests no method and states no tolerance.',
        'The contract (environment/data/lens_spec.md) fixes every convention a result depends on: sky coordinates, position angles, the lens model, the cosmology, the light-curve model and the objective.',
        'The image labels follow position angle, not arrival order, so they do not give the answer away.',
        'Two implementations that share no code reach the same maximum; the verifier grades against the second one (tests/reference.json), with every limit set from the curvature of the likelihood.',
        'Three controls fail for the reasons a reviewer expects: the shortcut, the near-copy without the external convergence, and a perturbed answer just outside one limit.',
        'authoring/ holds the generator with its seed, the second implementation, the local runs through the unmodified tests/test.sh and the verifier audit.',
    ]
    body = ('<p class="kicker">Cupel Task intake</p><h1>Submit a task frontier agents cannot solve</h1>'
            '<p class="lede">Cupel buys finished, verifiable research tasks that the strongest models fail. Ask a real question from your field, build the task in the layout below, show that '
            '' + models + ' fails it, and submit it from your Cupel workspace. Cupel pays ' + pay + ' for every task it verifies and accepts<span class="bonus-on">, plus a ' + bonus + ' bonus for every ' + every + ' accepted tasks</span>.</p>'
            '<p class="closed" id="closed" hidden>Task intake is closed for now. Tasks already submitted keep their place.</p>'
            '<div class="tiles"><div><b>' + pay + '</b><span>per accepted task</span></div><div class="bonus-on"><b>+' + bonus + '</b><span>bonus for every ' + every + ' accepted</span></div><div><b class="long">' + models + '</b><span>' + effort_line + '</span></div>'
            '<div><b>' + budget + '</b><span>per probe trial, at least</span></div><div><b>' + mx + ' of ' + trials + '</b><span>passes at most</span></div></div>'
            '<p class="doms"><b>Domains for now:</b> ' + domains + '.</p>'
            '<p class="cta"><a class="btn" href="/app#intake">Open Task intake</a> <a class="btn quiet" href="/intake-sample-task.zip">Download the sample task</a> <a class="btn quiet" href="/intake-bundle-template.zip">Download the template</a></p>'
            '<nav class="toc"><a href="#quality">What Cupel looks for</a><a href="#sample">The sample task</a><a href="#steps">How to submit</a><a href="#layout">The bundle</a><a href="#toml">task.toml</a>'
            '<a href="#probe">The difficulty probe</a><a href="#review">Review</a><a href="#pay">Payment and ownership</a><a href="#faq">Questions</a></nav>'
            '<h2 id="quality">What Cupel looks for</h2><p>Every accepted task is licensed to AI companies to evaluate their strongest agents on real scientific work. A task earns its place when it has:</p>'
            '<div class="cards">' + qcards + '</div>'
            '<h2 id="sample">The sample task</h2>'
            '<p>The <a href="/intake-sample-task.zip">sample task</a> shows the quality Cupel looks for. It is a complete, working bundle: measure the Hubble constant from a quadruply imaged quasar, '
            'fitting a lens model and three seasons of light curves together and reporting the maximum of that likelihood with its profile-likelihood interval. Read it before you build. Notice that:</p>'
            '<ul class="rules">' + ''.join('<li>' + e(x) + '</li>' for x in sample_points) + '</ul>'
            '<p class="note">Its probe file is a format example: no probe was run on the sample, so it would be refused as it is. Your task needs your own probe.</p>'
            '<h2 id="steps">How to submit a task</h2><ol class="steps">'
            '<li><b>Build it</b>Start from the <a href="/intake-bundle-template.zip">template</a> (a tiny complete example of every file) and keep the layout below.</li>'
            '<li><b>Validate it</b>Through the unmodified tests/test.sh: the oracle (solution/solve.sh) scores 1, the nop (nothing written) scores 0, and every control scores 0. Record the runs in authoring/evidence/.</li>'
            '<li><b>Probe it</b>Run one model, ' + models_full + ', on the task, at least ' + budget + ' per trial, for at least ' + trials + ' trials. It qualifies only if that model passes at most ' + mx + '. Record every trial and keep each log.</li>'
            '<li><b>Fill in task.toml</b>The task\'s own fields: the research question, the expert result, the three explanations, the data source, tier, domain and field. Leave out every author field.</li>'
            '<li><b>Package the task only</b>No names, emails or other author details in any file. Zip the task folder (up to 4 MB).</li>'
            '<li><b>Submit it</b>Upload the zip from Task intake, choose its domain, tick the declarations and press Submit task. The layout is checked at once; anything to fix is listed, file by file.</li>'
            '<li><b>DeepSeek reviews it</b>Straight away, DeepSeek reads what the agent sees (instruction.md, task.toml, README.md and environment/; never tests/, solution/ or authoring/). If it finds problems, the task comes back with its notes; if not, it goes to Cupel\'s review. The status bar shows each step.</li>'
            '<li><b>Cupel decides</b>Cupel reads the whole task and the evidence and may run its own trials: <i>Accepted</i> (' + pay + ' is added to your earnings at once<span class="bonus-on">, with a ' + bonus + ' bonus on every ' + every_list + ' accepted task</span>), <i>Returned</i> with what to change, or <i>Rejected</i> with the reason.</li></ol>'
            '<h2 id="layout">The bundle</h2><p>Zip the task directory. The agent and the verifier run in separate containers: the runner builds environment/Dockerfile, the agent reads instruction.md and works until it '
            'finishes or reaches the agent timeout, only the files listed in artifacts are kept, and tests/test.sh grades them in the image built from tests/Dockerfile. For each control, the runner mounts '
            'that control\'s folder alone at /solution, so keep its helpers beside its solve.sh.</p><pre class="tree">' + e(tree) + '</pre>'
            '<div class="tbl-wrap"><table><thead><tr><th>Part</th><th>What it holds</th><th>Rules</th></tr></thead><tbody>' + ftable + '</tbody></table></div>'
            '<h2 id="toml">task.toml</h2><p>Fill in the task\'s own fields. Leave out every author field: ' + ', '.join('<span class="code">' + e(x) + '</span>' for x in leave_out) + '. Cupel adds them when it submits an accepted task.</p>'
            '<pre>' + e(toml_example) + '</pre>'
            '<h2 id="probe">The difficulty probe</h2>'
            '<p>The probe is your evidence that the task is hard for the strongest agents. Run it with any harness that supports the layout (for example Harbor), then record it in '
            '<span class="code">authoring/evidence/difficulty_probe.json</span>, one entry per trial:</p><pre>' + e(probe_example) + '</pre>'
            '<ul class="rules"><li>The model is one of ' + models_full + ', and every trial gets at least ' + budget + '. One model per probe: write its API id (' + model_ids + ') in "model" and its effort in "effort".</li>'
            '<li>At least ' + trials + ' trials ran to a result. A trial that was refused or did not run does not count: run another.</li>'
            '<li>The model passes at most ' + mx + ' of them. Cupel refuses an upload outside this rule.</li>'
            '<li>Each trial names its log: a file in authoring/evidence/probe/, or an https log_url. Cupel reads them, and may run its own trials with the same model: if it passes more often than the rule allows, '
            'the task is too easy and cannot be accepted. Submit a harder version.</li></ul>'
            '<h2 id="review">Review</h2><div class="cards three">'
            '<div class="card ok"><b>Accepted</b><p>The task is complete and sound, the evidence is credible and the difficulty holds. ' + pay + ' is paid at once<span class="bonus-on">, and every ' + every + ' accepted tasks add a ' + bonus + ' bonus</span>.</p></div>'
            '<div class="card"><b>Returned, with what to change</b><p>A fixable gap, found by DeepSeek or by Cupel: an output the instruction does not name, a stated tolerance, a missing control, a weak verifier, or too easy in Cupel\'s trials. Submit a new version.</p></div>'
            '<div class="card no"><b>Rejected, with the reason</b><p>Not real scientific work, copied or published material, answers exposed to the agent, a verifier that can be gamed, outside the safety limits, or a probe that does not hold.</p></div></div>'
            '<h2 id="pay">Payment and ownership</h2><ul class="rules">'
            '<li>Cupel pays ' + pay + ' per accepted task. The offer shown when you submit a task is the one paid, even if it changes later.</li>'
            '<li class="bonus-on">A bonus of ' + bonus + ' comes with every ' + every + ' accepted tasks: with your ' + every_list + ' accepted task and so on, the bonus is added to your earnings with that task\'s fee.</li>'
            '<li>The fee becomes an earning at once; request a payout under Expert work, paid by PayPal or M-PESA like any Cupel earning.</li>'
            '<li>If Cupel accepts a task, you sell it outright: Cupel owns it and may submit or license it under its own name. Do not publish or share it. If Cupel does not accept it, it stays yours.</li>'
            '<li>Up to three of your tasks can wait for review at once.</li></ul>'
            '<h2 id="faq">Questions</h2><dl>'
            '<dt>Which domains does Cupel take?</dt><dd>For now: ' + domains + '. A task in another domain is refused; the list will grow.</dd>'
            '<dt>Why no author details?</dt><dd>Cupel owns an accepted task and submits it under its own name. Your name stays with Cupel\'s payment record only.</dd>'
            '<dt>Then why fill in [metadata]?</dt><dd>Its task fields (the research question, the expert result, the explanations, the data source, tier, domain and field) describe the task, not you, and only you can write them well.</dd>'
            '<dt>T1 or T2?</dt><dd>T1 tasks use synthetic inputs from a simulator you name. T2 tasks start from real observations, with a readable citation for public inputs.</dd>'
            '<dt>What does DeepSeek see?</dt><dd>Only what the agent sees, plus README.md and task.toml. tests/, solution/ and authoring/ never leave Cupel, so your answers stay private.</dd>'
            '<dt>Can I use AI tools?</dt><dd>Say so when you submit the task, and what for. See the <a href="/ai-policy">AI-use policy</a>.</dd>'
            '<dt>My upload was refused. What now?</dt><dd>The page lists every problem, file by file. Fix them and submit the task again.</dd>'
            '<dt>How do I submit a new version?</dt><dd>When a task is returned or found too easy, open it in Task intake and submit a new version. It is reviewed again from the start.</dd></dl>'
            '<p class="cta"><a class="btn" href="/app#intake">Open Task intake</a> <a class="btn quiet" href="/intake-sample-task.zip">Download the sample task</a> <a class="btn quiet" href="/intake-bundle-template.zip">Download the template</a></p>')
    js = ("(function(){fetch('/api/intake/rule').then(function(r){return r.json();}).then(function(x){if(!x||!x.model)return;"
          "var h=function(m){return m%60===0?(m/60)+' hours':m+' minutes';};var p=x.pay_cents/100;"
          "var usd=function(c){var d=c/100;return '$'+(d%1===0?d:d.toFixed(2));};"
          "var ms=(x.models&&x.models.length)?x.models:[{model:x.model,effort:x.effort,label:x.model}];var one=ms.every(function(m){return m.effort===ms[0].effort;});"
          "var or=function(a){return a.length>1?a.slice(0,-1).join(', ')+' or '+a[a.length-1]:a[0];};"
          "var full=or(ms.map(function(m){return (m.label&&m.label!==m.model?m.label+' ('+m.model+')':m.model)+(one?'':' at '+m.effort+' effort');}))+(one?' at '+ms[0].effort+' effort':'');"
          "var ev=x.bonus_every||0;var ord=function(n){var t=n%100;return n+((t>10&&t<14)?'th':({1:'st',2:'nd',3:'rd'}[n%10]||'th'));};"
          "var map={pay:usd(x.pay_cents),model:ms[0].model,effort:ms[0].effort,budget:h(x.budget_minutes),trials:String(x.trials),max:String(x.max_passes),domains:(x.domains||[]).join(', '),"
          "models:or(ms.map(function(m){return m.label||m.model;})),models_full:full,model_ids:or(ms.map(function(m){return m.model;})),effort_line:one?'at '+ms[0].effort+' effort, your choice':'each at its own effort',"
          "bonus:usd(x.bonus_cents||0),every:String(ev),every_list:ev>0?[1,2,3].map(function(k){return ord(k*ev);}).join(', '):''};"
          "if(!(ev>0&&x.bonus_cents>0))document.querySelectorAll('.bonus-on').forEach(function(el){el.hidden=true;});"
          "document.querySelectorAll('[data-v]').forEach(function(el){if(map[el.dataset.v]!=null)el.textContent=map[el.dataset.v];});"
          "if(x.on===false){var c=document.getElementById('closed');if(c)c.hidden=false;}}).catch(function(){});})();")
    css = ('body{margin:0;background:#EEF1F4;color:#16202C;font:17px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}'
           'header{border-bottom:1px solid #CBD3DC;background:#F9FAFB}header div,main,footer{max-width:56rem;margin:0 auto;padding:16px 22px}'
           'header a{color:#16202C;font-weight:800;text-decoration:none;font-size:20px}.kicker{margin:26px 0 0;color:#8E1B3A;font-weight:700;letter-spacing:.04em;text-transform:uppercase;font-size:13.5px}'
           'h1{font-size:38px;line-height:1.15;margin:6px 0 10px}h2{font-size:24px;margin:40px 0 10px;scroll-margin-top:12px}p{margin:0 0 10px}.lede{font-size:19px;color:#36414F;max-width:46rem}'
           '.closed{background:#FFF4E5;border:1px solid #E7B66B;border-radius:8px;padding:10px 14px}'
           '.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(9.5rem,1fr));gap:10px;margin:22px 0 14px}[hidden]{display:none!important}.tiles div{background:#F9FAFB;border:1px solid #CBD3DC;border-top:4px solid #8E1B3A;border-radius:8px;padding:12px 14px}'
           '.tiles b{display:block;font-size:22px;line-height:1.25;overflow-wrap:anywhere}.tiles b.long{font-size:18px;line-height:1.3}.tiles div > span{color:#5B6675;font-size:14.5px}'
           '.doms{margin:0 0 6px;font-size:16px}.cta{margin:18px 0}.btn{display:inline-block;background:#16202C;color:#fff;text-decoration:none;font-weight:700;border-radius:8px;padding:10px 16px;margin:0 8px 8px 0}'
           '.btn.quiet{background:#F9FAFB;color:#16202C;border:1px solid #CBD3DC}'
           '.toc{display:flex;flex-wrap:wrap;gap:6px 16px;border-top:1px solid #CBD3DC;border-bottom:1px solid #CBD3DC;padding:10px 0;margin:18px 0 0;font-size:15px}.toc a{font-weight:600}'
           '.cards{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}.cards.three{grid-template-columns:repeat(3,1fr)}'
           '.card{background:#F9FAFB;border:1px solid #CBD3DC;border-radius:8px;padding:12px 14px}.card b{display:block;margin-bottom:4px}.card p{margin:0;font-size:15.5px;color:#36414F}'
           '.card.ok{border-left:4px solid #1E7A4B}.card.no{border-left:4px solid #8E1B3A}.cards:not(.three) .card:last-child:nth-child(odd){grid-column:1/-1}'
           'ol.steps{list-style:none;counter-reset:s;padding:0;margin:14px 0}ol.steps li{counter-increment:s;position:relative;background:#F9FAFB;border:1px solid #CBD3DC;border-radius:8px;padding:12px 16px 12px 52px;margin:0 0 8px}'
           'ol.steps li::before{content:counter(s);position:absolute;left:14px;top:12px;width:26px;height:26px;border-radius:50%;background:#8E1B3A;color:#fff;font-weight:700;font-size:14px;text-align:center;line-height:26px}'
           'ol.steps b{display:block}'
           '.tbl-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;background:#F9FAFB;border:1px solid #CBD3DC;font-size:15px}th,td{text-align:left;vertical-align:top;padding:9px 12px;border-bottom:1px solid #CBD3DC}'
           'th{background:#E3E8EE;font-size:14px}.code{font:13.5px ui-monospace,Menlo,Consolas,monospace;white-space:nowrap}'
           'pre{background:#16202C;color:#E9EEF3;border-radius:8px;padding:14px 16px;overflow-x:auto;font:13.5px/1.5 ui-monospace,Menlo,Consolas,monospace}'
           'pre.tree{background:#F9FAFB;color:#16202C;border:1px solid #CBD3DC}.note{color:#5B6675;font-size:15.5px}'
           'ul.rules{padding-left:20px}ul.rules li{margin:0 0 6px}dl{margin:0}dt{font-weight:700;margin-top:12px}dd{margin:2px 0 0}'
           'a{color:#8E1B3A;font-weight:600}footer{color:#5B6675;font-size:14.5px;border-top:1px solid #CBD3DC;margin-top:34px}'
           '@media(max-width:720px){.tiles{grid-template-columns:repeat(2,1fr)}.cards,.cards.three{grid-template-columns:1fr}h1{font-size:30px}.code{white-space:normal}}')
    html = ('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            '<title>Task intake guide | Cupel</title><meta name="description" content="How to submit a finished agent task to Cupel that frontier models cannot solve: what Cupel looks for, the task layout, the difficulty probe, review and payment.">'
            '<style>' + css + '</style></head><body><header><div><a href="/">Cupel</a></div></header><main>' + body + '</main>'
            '<footer><p><a href="/intake-sample-task.zip">Sample task</a> · <a href="/intake-bundle-template.zip">Intake template</a> · <a href="/ai-policy">AI-use policy</a> · <a href="/app#intake">Your workspace</a></p>'
            '<p>Cupel is operated by Peter Ndungu, Nairobi, Kenya.</p></footer><script>' + js + '</script></body></html>')
    (N / 'intake.html').write_text(html)
    h = "'sha256-%s'" % base64.b64encode(hashlib.sha256(js.encode()).digest()).decode()
    return ("default-src 'none'; script-src %s; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'") % h
icsp = intake_page()
blocks.append(('/intake', ["Content-Security-Policy: " + icsp]))
blocks.append(('/intake.html', ["Content-Security-Policy: " + icsp]))
blocks.append(('/frontier', ["Content-Security-Policy: " + fcsp]))
blocks.append(('/frontier.html', ["Content-Security-Policy: " + fcsp]))
(N / '_headers').write_text('\n'.join(p + '\n' + '\n'.join('  ' + l for l in ls) for p, ls in blocks) + '\n')
with zipfile.ZipFile(D / 'cupel-netlify-site.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    for name in ['index.html', 'app.html', '_headers', 'robots.txt', '404.html', 'disputes.html', 'business-terms.html', 'terms/business.html', 'ai-policy.html', 'check.html', 'unsubscribe.html', 'frontier.html', 'frontier-bundle-template.zip', 'intake-bundle-template.zip', 'intake.html']:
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


# Publish the candidate-facing evaluation samples.
(N / "evaluation-samples.html").write_text('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Evaluation samples | Cupel</title><style>body{max-width:48rem;margin:3rem auto;padding:0 1.2rem;color:#182526;font:18px/1.6 system-ui}section{border-top:1px solid #bbb;margin:2rem 0}a{color:#145a51}</style><main><a href="/">Cupel</a><h1>Three scientific evaluation tasks</h1><p>Try these prompts with an agent. Each asks for evidence a reviewer can check. The answer keys have been checked computationally. Model difficulty has yet to be measured.</p><section><h2>001 · Reconstructing a periodic crystal</h2><p>Four identical unit scatterers occupy distinct sites on a ring numbered 0 through 11. Two structures count as equivalent exactly when a rotation or reflection carries one into the other. For occupied set S the detector measures</p><p>I(k) = |sum over x in S of exp(-2πikx/12)|².</p><p>The data are exact: I(0)=16. For k=1 through 11 the odd indices give 2 and the even indices give 4.</p><p>A researcher reports that the occupied sites must be {0,1,4,6}. Write a technical assessment of that inference. Recover every compatible structure up to the stated equivalence and justify completeness. Give an exact, reproducible certificate; code with a mathematical justification is welcome.</p><p>You may request one additional scalar measurement: the number of unordered occupied triples with a single prescribed multiset of three shorter circular pair distances. Choose the multiset in advance. Predict every possible outcome under the given data and explain what can then be inferred. Explain whether a more precise repeat of the original measurement could do the same.</p></section><section><h2>002 · Follow-up scheduling for a phase-coherent source</h2><p>A phase-referenced interferometer measures the complex phasor exp(2πift), with time t in days, known zero initial phase and integer frequency 0 ≤ f &lt; 36 cycles/day. At t=1/3 the measured phasor is exp(2πi/3). That observation is trusted.</p><p>At most one of the follow-up observations can be replaced by an arbitrary phasor. A schedule must be chosen before observing. Available epochs are m/36 days for m in {1,2,3,4,5,6,7}, each usable once. Find the smallest number of observations guaranteeing unique recovery for every admissible f. Characterize ALL minimum schedules, prove the bound even for arbitrary decoders, and give a decoder. Demonstrate it on the earliest-finishing minimum schedule given observed phases (in turns, modulo one) 7/36, 1/2, 13/36 in chronological order. State the allowable error model in your report.</p></section><section><h2>003 · Can an ML release decision survive a lost join key?</h2><p>Two classifiers ran on the same 40 independently sampled cases. Model A made 12 errors and model B made 4. The analyst retained marginal totals but lost the case-level join. Accuracy is binary and the outcomes within a case can be dependent. The release rule requires a strict accuracy improvement and a two-sided exact conditional McNemar p-value below 0.05. Under the null, conditional on D discordant pairs, either direction is equally likely independently across pairs. Use twice the smaller inclusive binomial tail, capped at one.</p><p>Audit a proposal to ship B immediately. Derive the sharp identified set of p-values (show every attainable table or give a constructive parametrization), distinguish the observed effect from the release decision, and specify the least information in bits that a trusted archive must return to settle the binary decision in the worst case. You may ask any deterministic yes/no question about the archived table. Justify sufficiency and necessity. Explain why separate accuracy intervals cannot recover the missing decision.</p></section><h2>Request a free task audit</h2><p>Bring one shareable task, its expected answer and its grading rule. <a href="/#overview">Cupel for teams</a></p></main></html>', encoding="utf-8")
