// Shared by the Netlify Functions (the API and the Test with AI background run): the configured API and the
// Identity check. Lives outside netlify/functions so Netlify does not deploy it as a function of its own.
import { createApi } from './api.mjs';
import { makeDb, pgConnector } from './db.mjs';
import { makePayPal } from './paypal.mjs';
import { makeAi } from './ai.mjs';
import { checkSalt, mailSalt } from './sweep.mjs';
import { makeMailer } from './mail.mjs';
import { makeFrontier } from './frontier.mjs';
import { makeIntakeReviewer } from './intake-review.mjs';
import { makeSecureReviewer } from './secure-review.mjs';
import { makeIdeaReviewer } from './idea-review.mjs';
import { makeDifficulty } from './difficulty.mjs';

let api;
export function getApi() {
  if (!api) {
    const env = process.env;
    api = createApi({
      db: makeDb(pgConnector()),
      // the automatic first look at paid task work: on only when ANTHROPIC_API_KEY is set in the site's environment (Functions scope)
      // 2.8: DeepSeek next to Claude, on only when DEEPSEEK_API_KEY is set; it reads expert work only (Admin -> AI has the switches)
      ai: makeAi({ apiKey: env.ANTHROPIC_API_KEY, baseUrl: env.ANTHROPIC_BASE_URL, model: env.CUPEL_AI_MODEL, testModel: env.CUPEL_AI_TEST_MODEL,
        deepseekKey: env.DEEPSEEK_API_KEY, deepseekBaseUrl: env.DEEPSEEK_BASE_URL, deepseekModel: env.DEEPSEEK_MODEL, deepseekFastModel: env.DEEPSEEK_FAST_MODEL }),
      // 2.8: email Cupel sends itself (nudges, the Email desk), on only when RESEND_API_KEY is set
      mailer: makeMailer({ apiKey: env.RESEND_API_KEY, from: env.CUPEL_MAIL_FROM, replyTo: env.CUPEL_MAIL_REPLY_TO }),
      // 2.9: frontier-task bundles: the strong model reviews each uploaded bundle (agent trials are run elsewhere and recorded in Admin)
      // 2.9.2: DeepSeek's second review of the agent-visible files, on when DEEPSEEK_API_KEY is set (and switched on in Admin -> Frontier tasks)
      frontier: makeFrontier({ apiKey: env.ANTHROPIC_API_KEY, baseUrl: env.ANTHROPIC_BASE_URL, reviewModel: env.CUPEL_FRONTIER_REVIEW_MODEL || 'claude-opus-5-5',
        deepseekKey: env.DEEPSEEK_API_KEY, deepseekBaseUrl: env.DEEPSEEK_BASE_URL, deepseekModel: env.CUPEL_FRONTIER_SECOND_MODEL || env.DEEPSEEK_MODEL || 'deepseek-v4-pro' }),
      // 2.9.9: Task intake: DeepSeek reviews each submission as soon as it arrives (what the agent sees only), on when DEEPSEEK_API_KEY is set
      intakeReviewer: makeIntakeReviewer({ deepseekKey: env.DEEPSEEK_API_KEY, deepseekBaseUrl: env.DEEPSEEK_BASE_URL, deepseekModel: env.CUPEL_INTAKE_REVIEW_MODEL || env.DEEPSEEK_MODEL || 'deepseek-v4-pro' }),
      // 2.9.14: Secure systems: DeepSeek reviews each submission on its own queue, switch and cap, on when DEEPSEEK_API_KEY is set
      secureReviewer: makeSecureReviewer({ deepseekKey: env.DEEPSEEK_API_KEY, deepseekBaseUrl: env.DEEPSEEK_BASE_URL, deepseekModel: env.CUPEL_SECURE_REVIEW_MODEL || env.DEEPSEEK_MODEL || 'deepseek-v4-pro' }),
      // 2.10: the idea check: DeepSeek reads an expert's idea before they build it, on when DEEPSEEK_API_KEY is set
      ideaReviewer: makeIdeaReviewer({ deepseekKey: env.DEEPSEEK_API_KEY, deepseekBaseUrl: env.DEEPSEEK_BASE_URL, deepseekModel: env.CUPEL_IDEA_REVIEW_MODEL || env.DEEPSEEK_MODEL || 'deepseek-v4-pro' }),
      // 2.10: deleting an account also ends its sign-in. Netlify gives the function its own admin token for this site's Identity users.
      identity: { async deleteUser(id) { const { admin } = await import('@netlify/identity'); await admin.deleteUser(id); } },
      // 2.9.4: the frontier difficulty test: Claude (ANTHROPIC_API_KEY) and GPT (OPENAI_API_KEY, optional) attempt a task as agents; Claude grades
      difficulty: makeDifficulty({ anthropicKey: env.ANTHROPIC_API_KEY, anthropicBase: env.ANTHROPIC_BASE_URL, openaiKey: env.OPENAI_API_KEY, openaiBase: env.OPENAI_BASE_URL,
        openaiTier: env.CUPEL_OPENAI_TIER || '' }),
      paypal: makePayPal({ clientId: env.PAYPAL_CLIENT_ID, secret: env.PAYPAL_CLIENT_SECRET, env: env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox', webhookId: env.PAYPAL_WEBHOOK_ID }),
      config: { adminEmails: (env.CUPEL_ADMIN_EMAILS || '').split(','), leadEmail: env.CUPEL_LEAD_EMAIL || null, checkSalt: checkSalt(env.ANTHROPIC_API_KEY), mailSecret: env.CUPEL_MAIL_SECRET || mailSalt(env.ANTHROPIC_API_KEY),
        siteUrl: env.URL || 'https://getcupel.com', mailSignature: env.CUPEL_MAIL_SIGNATURE ? env.CUPEL_MAIL_SIGNATURE.replace(/\\n/g, '\n') : null, contactEmail: env.CONTACT_EMAIL || null, paypalButton: { id: env.PAYPAL_HOSTED_BUTTON_ID || 'QENTDUA933NDL', clientId: env.PAYPAL_HOSTED_CLIENT_ID || 'BAAVkpjTIJh8g6TAmcEOYiDGGM8R1DyVRzWtUjGD4ZFwZimayaQv-rs9_K9kTpihltiEhjoSHzpibcyogY' }, version: env.COMMIT_REF ? env.COMMIT_REF.slice(0, 7) : 'dev' },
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

