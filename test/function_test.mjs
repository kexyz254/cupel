// Checks the Netlify Function wrapper: path handling, Identity user hand-off and response shape.
// The database driver is not installed in this workspace, so only routes that stop before the database are exercised here;
// the database path is covered by test/api_test.mjs through the same createApi().
delete process.env.NETLIFY_DB_URL; delete process.env.DATABASE_URL;
const { handler } = await import('../netlify/functions/api.mjs');
let failed = 0; let passed = 0;
const check = (n, c, x) => { if (c) { passed++; console.log('PASS: ' + n); } else { failed++; console.log('FAIL: ' + n + ' -> ' + JSON.stringify(x)); } };
const ev = (method, path, body) => ({ httpMethod: method, path, headers: { 'Content-Type': 'application/json' }, queryStringParameters: {}, body: body || null, isBase64Encoded: false });
let r = await handler(ev('GET', '/api/health'), {});
check('the /api/* redirect path reaches the router', r.statusCode === 200 && JSON.parse(r.body).ok === true && r.headers['cache-control'] === 'no-store', r);
r = await handler(ev('GET', '/.netlify/functions/api/health'), {});
check('the direct function path also works', r.statusCode === 200, r);
r = await handler(ev('GET', '/api/me'), { clientContext: {} });
check('no Identity user means 401', r.statusCode === 401, r);
r = await handler(ev('GET', '/api/catalog'), {});
check('with no database configured the API answers 503, not a crash', r.statusCode === 503 && /not configured/.test(JSON.parse(r.body).error), r);
r = await handler(ev('GET', '/api/health/db'), {});
check('the deploy database check reports a missing database plainly', r.statusCode === 503, r);
r = await handler({ ...ev('POST', '/api/orgs', Buffer.from('{"name":"x"}').toString('base64')), isBase64Encoded: true }, { clientContext: { user: { sub: 'bad', email: 'a@b.c' } } });
check('a malformed Identity subject is treated as signed out', r.statusCode === 401, r);
r = await handler(ev('GET', '/api/config'), {});
check('public config never exposes a PayPal secret', r.statusCode === 200 && !/secret/i.test(r.body), r);
console.log(failed === 0 ? `ALL FUNCTION TESTS PASSED (${passed})` : `${failed} FAILED`);
process.exit(failed ? 1 : 0);
