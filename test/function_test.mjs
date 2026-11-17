// Checks the Netlify Function wrapper (Functions v2: a Request in, a Response out, routed at /api/*): path handling,
// the Identity user lookup and the response shape. The database driver is not installed in this workspace, so only
// routes that stop before the database are exercised here; the database path is covered by test/api_test.mjs.
delete process.env.NETLIFY_DB_URL; delete process.env.DATABASE_URL;
process.env.URL = 'https://cupel.test';
// Netlify Identity stand-in: the wrapper asks /.netlify/identity/user who a bearer token belongs to
const seen = [];
globalThis.fetch = async (url, init) => {
  seen.push(String(url));
  const auth = init && init.headers && init.headers.authorization;
  if (String(url) === 'https://cupel.test/.netlify/identity/user' && auth === 'Bearer good.token.value')
    return new Response(JSON.stringify({ id: '00000000-0000-4000-8000-000000000099', email: 'person@cupel.test', user_metadata: { full_name: 'P' } }), { status: 200 });
  return new Response('{"msg":"unauthorized"}', { status: 401 });
};
const mod = await import('../netlify/functions/api.mjs');
const fn = mod.default;
let failed = 0; let passed = 0;
const check = (n, c, x) => { if (c) { passed++; console.log('PASS: ' + n); } else { failed++; console.log('FAIL: ' + n + ' -> ' + JSON.stringify(x)); } };
const req = (method, path, { body, auth } = {}) => new Request('https://cupel.test' + path, { method, body, headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) } });
const json = async (r) => ({ status: r.status, cc: r.headers.get('cache-control'), body: JSON.parse(await r.text()) });

check('the function is routed at /api/*', mod.config && mod.config.path === '/api/*', mod.config);
let r = await json(await fn(req('GET', '/api/health')));
check('/api/health reaches the router with no-store', r.status === 200 && r.body.ok === true && r.cc === 'no-store', r);
r = await json(await fn(req('GET', '/.netlify/functions/api/health')));
check('the direct function path also works', r.status === 200, r);
r = await json(await fn(req('GET', '/api/me')));
check('no token means 401', r.status === 401, r);
r = await json(await fn(req('GET', '/api/me', { auth: 'Bearer wrong.token.value' })));
check('a token Identity rejects means 401', r.status === 401, r);
r = await json(await fn(req('GET', '/api/me', { auth: 'Bearer <script>' })));
check('a malformed token is refused before any lookup', r.status === 401 && !seen.some((u) => u.includes('script')), r);
r = await json(await fn(req('GET', '/api/catalog')));
check('with no database configured the API answers 503, not a crash', r.status === 503 && /not configured/.test(r.body.error), r);
r = await json(await fn(req('GET', '/api/health/db')));
check('the deploy database check reports a missing database plainly', r.status === 503, r);
r = await json(await fn(req('GET', '/api/config')));
check('public config never exposes a PayPal secret, and offers the public PayPal button', r.status === 200 && !/secret/i.test(JSON.stringify(r.body)) && r.body.paypal_button && r.body.paypal_button.id === 'QENTDUA933NDL' && r.body.paypal_link === 'https://www.paypal.com/ncp/payment/QENTDUA933NDL', r);
const u = await mod.identityUser('Bearer good.token.value');
check('a valid token resolves to the Identity user', u && u.sub === '00000000-0000-4000-8000-000000000099' && u.email === 'person@cupel.test', u);
console.log(failed === 0 ? `ALL FUNCTION TESTS PASSED (${passed})` : `${failed} FAILED`);
process.exit(failed ? 1 : 0);
