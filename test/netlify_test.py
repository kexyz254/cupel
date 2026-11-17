import http.server, threading, pathlib, urllib.parse, json
from playwright.sync_api import sync_playwright
N = pathlib.Path('/home/claude/skillgrid/dist/netlify'); posts = []
blocks = {}; cur = None
for line in (N / '_headers').read_text().splitlines():
    if line and not line.startswith(' '): cur = line.strip(); blocks[cur] = []
    elif line.strip(): blocks[cur].append(line.strip().split(': ', 1))
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(s, *a, **k): super().__init__(*a, directory=str(N), **k)
    def end_headers(s):
        for k, v in blocks.get('/*', []) + blocks.get(s.path.split('?')[0], []): s.send_header(k, v.replace('; upgrade-insecure-requests', ''))
        super().end_headers()
    def do_POST(s):
        n = int(s.headers.get('Content-Length', 0)); posts.append(urllib.parse.parse_qs(s.rfile.read(n).decode()))
        s.send_response(200); s.end_headers(); s.wfile.write(b'ok')
    def log_message(s, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8765), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
errs = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None); pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://127.0.0.1:8765/'); pg.wait_for_timeout(500)
    assert pg.evaluate('window.CUPEL_NETLIFY') is True and 'Cupel' in pg.title()
    pg.evaluate("location.hash='#pilot'"); pg.wait_for_timeout(150); pg.fill('#pf-org', 'Acme Models'); pg.fill('#pf-name', 'Pat Lee'); pg.fill('#pf-email', 'pat@example.com')
    pg.click('#pilotForm button[type="submit"]'); pg.wait_for_timeout(500)
    print('pilot:', pg.inner_text('#pilotOut h3'))
    pg.evaluate("location.hash='#experts'"); pg.wait_for_timeout(150); pg.click('a[data-role="eval-items"]'); pg.wait_for_timeout(200)
    pg.fill('#ap-name', 'Test Expert'); pg.fill('#ap-email', 'x@example.com'); pg.fill('#ap-p1', 'Q1 has nominal versus effective ambiguity and timing. ' * 2); pg.fill('#ap-p2', 'Two original questions with full solutions. ' * 3)
    pg.check('#ap-ai'); pg.check('#ap-nda'); pg.check('#ap-consent'); pg.click('#applyForm button[type="submit"]'); pg.wait_for_timeout(500)
    print('apply:', pg.inner_text('#applyOut h3'))
    b.close()
srv.shutdown()
print('posts:', [ (q.get('form-name'), sorted(k for k in q if k not in ('packet',))[:6], 'packet' in q) for q in posts ])
print('errors:', [e for e in errs if 'fonts' not in e and 'ERR_TUNNEL' not in e and 'net::' not in e])
