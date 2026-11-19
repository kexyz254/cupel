// Shared by the Netlify Functions (the API and the Test with AI background run): the configured API and the
// Identity check. Lives outside netlify/functions so Netlify does not deploy it as a function of its own.
import { createApi } from './api.mjs';
import { makeDb, pgConnector } from './db.mjs';
import { makePayPal } from './paypal.mjs';
import { makeAi } from './ai.mjs';
import { checkSalt } from './sweep.mjs';

let api;
export function getApi() {
  if (!api) {
    const env = process.env;
    api = createApi({
      db: makeDb(pgConnector()),
      // the automatic first look at paid task work: on only when ANTHROPIC_API_KEY is set in the site's environment (Functions scope)
      ai: makeAi({ apiKey: env.ANTHROPIC_API_KEY, baseUrl: env.ANTHROPIC_BASE_URL, model: env.CUPEL_AI_MODEL, testModel: env.CUPEL_AI_TEST_MODEL }),
      paypal: makePayPal({ clientId: env.PAYPAL_CLIENT_ID, secret: env.PAYPAL_CLIENT_SECRET, env: env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox', webhookId: env.PAYPAL_WEBHOOK_ID }),
      config: { adminEmails: (env.CUPEL_ADMIN_EMAILS || '').split(','), leadEmail: env.CUPEL_LEAD_EMAIL || null, checkSalt: checkSalt(env.ANTHROPIC_API_KEY), contactEmail: env.CONTACT_EMAIL || null, paypalButton: { id: env.PAYPAL_HOSTED_BUTTON_ID || 'QENTDUA933NDL', clientId: env.PAYPAL_HOSTED_CLIENT_ID || 'BAAVkpjTIJh8g6TAmcEOYiDGGM8R1DyVRzWtUjGD4ZFwZimayaQv-rs9_K9kTpihltiEhjoSHzpibcyogY' }, version: env.COMMIT_REF ? env.COMMIT_REF.slice(0, 7) : 'dev' },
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

