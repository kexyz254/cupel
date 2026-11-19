// The automatic review queue (Cupel 2.5.3): a background function, because reading hard work against its hidden solution (and a second
// reading by the strong model when needed) takes longer than a normal function may run. Started by the workspace right after a hand-in
// (with the person's sign-in token) and by the 5-minute sweep (with the sweep token). It reviews queued starter and calibration work one
// item at a time for up to 13 minutes and records each decision; the workspace shows it. Starting it twice is harmless.
import { getApi, identityUser } from '../../server/netlify-app.mjs';
import { sweepToken } from '../../server/sweep.mjs';

export default async (req) => {
  if (req.method !== 'POST') return;
  const t = sweepToken();
  const sweep = Boolean(t) && req.headers.get('x-cupel-sweep') === t;
  if (!sweep && !(await identityUser(req.headers.get('authorization')))) return;
  if (sweep) await getApi().runNudges({ max: 25 });   // 2.8: automatic nudge emails (quick; only from the sweep)
  await getApi().runReviewQueue({ max: 40, budgetMs: 13 * 60_000 });
};

export const config = { path: '/api-bg/review-queue', background: true };
