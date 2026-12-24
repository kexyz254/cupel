// The Secure systems queue (Cupel 2.9.14): a background function, because DeepSeek's review of a submission can take a few minutes. Started
// by the workspace right after an expert submits a task (with their sign-in token) and by the 5-minute sweep (with the sweep token). It
// reviews one task at a time and records each result; starting it twice is harmless (a task is claimed before it is reviewed).
import { getApi, identityUser } from '../../server/netlify-app.mjs';
import { sweepToken } from '../../server/sweep.mjs';

export default async (req) => {
  if (req.method !== 'POST') return;
  const t = sweepToken();
  const sweep = Boolean(t) && req.headers.get('x-cupel-sweep') === t;
  if (!sweep && !(await identityUser(req.headers.get('authorization')))) return;
  await getApi().runSecureQueue({ max: 8, windowMs: 6 * 60_000 });
};

export const config = { path: '/api-bg/secure-queue', background: true };
