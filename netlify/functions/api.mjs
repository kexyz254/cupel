// Netlify Function entry for /api/* (see netlify.toml). Lambda-style handler on purpose: for this handler type
// Netlify verifies the Identity token in the Authorization header and passes the user in context.clientContext.user.
// An invalid or missing token simply means no user. Secrets come only from environment variables.
import { createApi } from '../../server/api.mjs';
import { makeDb, pgConnector } from '../../server/db.mjs';
import { makePayPal } from '../../server/paypal.mjs';

let api;
function getApi() {
  if (!api) {
    const env = process.env;
    api = createApi({
      db: makeDb(pgConnector()),
      paypal: makePayPal({ clientId: env.PAYPAL_CLIENT_ID, secret: env.PAYPAL_CLIENT_SECRET, env: env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox', webhookId: env.PAYPAL_WEBHOOK_ID }),
      config: { adminEmails: (env.CUPEL_ADMIN_EMAILS || '').split(','), contactEmail: env.CONTACT_EMAIL || null, version: env.COMMIT_REF ? env.COMMIT_REF.slice(0, 7) : 'dev' },
    });
  }
  return api;
}

export const handler = async (event, context) => {
  const path = String(event.path || '/').replace(/^\/\.netlify\/functions\/api/, '').replace(/^\/api(?=\/|$)/, '') || '/';
  const rawBody = event.body ? (event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body) : '';
  const user = (context && context.clientContext && context.clientContext.user) || null;
  const res = await getApi().handle({ method: event.httpMethod, path, query: event.queryStringParameters || {}, headers: event.headers || {}, rawBody, user });
  return {
    statusCode: res.status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    body: JSON.stringify(res.body),
  };
};
