// Netlify Function entry for /api/* (path set in the config below). Modern (v2) handler, so Netlify Database's
// connection is available to server/db.mjs through @netlify/database (a Lambda-style handler does not get it, which is
// why /api/health/db answered "database is not configured").
//
// Who the caller is: the portal sends the Netlify Identity access token as "Authorization: Bearer <token>". This
// function asks this site's own Identity service (GET /.netlify/identity/user) whether the token is valid. Only a token
// that Identity accepts yields a user; a missing, expired or forged token simply means signed out. The Identity origin
// is fixed to this site's URL, never taken from the request. Secrets come only from environment variables.
import { getApi, identityUser } from '../../server/netlify-app.mjs';
export { identityUser };

export default async (req, context) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/\.netlify\/functions\/api/, '').replace(/^\/api(?=\/|$)/, '') || '/';
  const rawBody = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
  const headers = Object.fromEntries(req.headers);
  const user = await identityUser(req.headers.get('authorization'));
  const res = await getApi().handle({ method: req.method, path, query: Object.fromEntries(url.searchParams), headers, rawBody, user,
    // 2.10: only the published site emails people about their account and ends sign-ins; a preview works on a copy of the data, but shares Identity
    live: Boolean(context && context.deploy && context.deploy.context === 'production') });
  return new Response(JSON.stringify(res.body), {
    status: res.status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
};

export const config = { path: '/api/*' };
