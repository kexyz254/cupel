import http.server, threading, pathlib
from playwright.sync_api import sync_playwright
N = pathlib.Path('/home/claude/skillgrid/dist/netlify'); blocks = {}; cur = None
for line in (N / '_headers').read_text().splitlines():
    if line and not line.startswith(' '): cur = line.strip(); blocks[cur] = []
    elif line.strip(): k, v = line.strip().split(': ', 1); blocks[cur].append((k, v))
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(s, *a, **k): super().__init__(*a, directory=str(N), **k)
    def end_headers(s):
        path = s.path.split('?')[0]
        for k, v in blocks.get('/*', []) + blocks.get(path, []): s.send_header(k, v.replace('; upgrade-insecure-requests', ''))
        super().end_headers()
    def log_message(s, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8766), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
csp_errs = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(); pg.on('console', lambda m: csp_errs.append(m.text) if 'Content Security Policy' in m.text else None)
    r = pg.goto('http://127.0.0.1:8766/?paid=1'); pg.wait_for_timeout(300)
    print('paid banner:', pg.is_visible('#paidBar'), '| CSP allows PayPal:', 'paypal.com' in (r.headers.get('content-security-policy') or ''))
    pg.click('a[href="#pay"] >> nth=0'); pg.wait_for_timeout(13500)
    print('pay section fallback shown (PayPal unreachable from this workspace):', pg.is_visible('#payFallback'), '| old page links:', pg.locator('a[href="/pay.html"]').count())
    b.close()
srv.shutdown(); print('CSP violations:', csp_errs[:3])
