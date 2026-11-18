// Netlify Function entry for /api/* (path set in the config below). Modern (v2) handler, so Netlify Database's
// connection is available to server/db.mjs through @netlify/database (a Lambda-style handler does not get it, which is
// why /api/health/db answered "database is not configured").
//
// Who the caller is: the portal sends the Netlify Identity access token as "Authorization: Bearer <token>". This
// function asks this site's own Identity service (GET /.netlify/identity/user) whether the token is valid. Only a token
// that Identity accepts yields a user; a missing, expired or forged token simply means signed out. The Identity origin
// is fixed to this site's URL, never taken from the request. Secrets come only from environment variables.
import { createApi } from '../../server/api.mjs';
import { makeDb, pgConnector } from '../../server/db.mjs';
import { makePayPal } from '../../server/paypal.mjs';
import { makeAi } from '../../server/ai.mjs';

let api;
function getApi() {
  if (!api) {
    const env = process.env;
    api = createApi({
      db: makeDb(pgConnector()),
      // the automatic first look at paid task work: on only when ANTHROPIC_API_KEY is set in the site's environment (Functions scope)
      ai: makeAi({ apiKey: env.ANTHROPIC_API_KEY, baseUrl: env.ANTHROPIC_BASE_URL, model: env.CUPEL_AI_MODEL }),
      paypal: makePayPal({ clientId: env.PAYPAL_CLIENT_ID, secret: env.PAYPAL_CLIENT_SECRET, env: env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox', webhookId: env.PAYPAL_WEBHOOK_ID }),
      config: { adminEmails: (env.CUPEL_ADMIN_EMAILS || '').split(','), contactEmail: env.CONTACT_EMAIL || null, paypalButton: { id: env.PAYPAL_HOSTED_BUTTON_ID || 'QENTDUA933NDL', clientId: env.PAYPAL_HOSTED_CLIENT_ID || 'BAAVkpjTIJh8g6TAmcEOYiDGGM8R1DyVRzWtUjGD4ZFwZimayaQv-rs9_K9kTpihltiEhjoSHzpibcyogY' }, version: env.COMMIT_REF ? env.COMMIT_REF.slice(0, 7) : 'dev' },
    });
  }
  return api;
}

const SITE = String(process.env.URL || 'https://getcupel.netlify.app').replace(/\/+$/, '');
const IDENTITY_USER = SITE + '/.netlify/identity/user';

// Returns { sub, email, user_metadata, app_metadata } for a token Identity accepts, otherwise null.
export async function identityUser(authorization, fetchImpl = fetch) {
  const auth = String(authorization || '');
  if (!/^Bearer\s+[A-Za-z0-9._~+/=-]+$/.test(auth) || auth.length > 8000) return null;
  try {
    const r = await fetchImpl(IDENTITY_USER, { headers: { authorization: auth, accept: 'application/json' } });
    if (!r.ok) return null;
    const u = await r.json();
    if (!u || typeof u.id !== 'string' || typeof u.email !== 'string') return null;
    return { sub: u.id, email: u.email, user_metadata: u.user_metadata || {}, app_metadata: u.app_metadata || {} };
  } catch {
    return null;
  }
}

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/\.netlify\/functions\/api/, '').replace(/^\/api(?=\/|$)/, '') || '/';
  const rawBody = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
  const headers = Object.fromEntries(req.headers);
  const user = await identityUser(req.headers.get('authorization'));
  const res = await getApi().handle({ method: req.method, path, query: Object.fromEntries(url.searchParams), headers, rawBody, user });
  return new Response(JSON.stringify(res.body), {
    status: res.status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
};

export const config = { path: '/api/*' };
