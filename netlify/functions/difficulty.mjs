// The frontier difficulty test's worker (Cupel 2.9.4): a background function, because grading an attempt can take minutes. Started by the
// owner's page right after a test starts (with their sign-in token) and by the 5-minute sweep (with the sweep token). Each run steps every
// attempt that is due (send a turn, or collect it once the model has finished) and ends; the models work on their side between runs.
// Starting it twice is harmless: every attempt is leased while it is stepped.
import { getApi, identityUser } from '../../server/netlify-app.mjs';
import { sweepToken } from '../../server/sweep.mjs';

export default async (req) => {
  if (req.method !== 'POST') return;
  const t = sweepToken();
  const sweep = Boolean(t) && req.headers.get('x-cupel-sweep') === t;
  if (!sweep && !(await identityUser(req.headers.get('authorization')))) return;
  await getApi().runDifficulty({ windowMs: 12 * 60_000 });
};

export const config = { path: '/api-bg/difficulty', background: true };
