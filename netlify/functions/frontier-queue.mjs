// The frontier-task queue (Cupel 2.9): a background function, because the strong model's review of a whole bundle can take several
// minutes. Started by the workspace right after an author uploads a bundle (with their sign-in token) and by the 5-minute sweep (with the
// sweep token). It reviews one bundle at a time and records each result; it starts a review only in its first few minutes, so it ends
// inside the 15-minute limit. Starting it twice is harmless.
import { getApi, identityUser } from '../../server/netlify-app.mjs';
import { sweepToken } from '../../server/sweep.mjs';

export default async (req) => {
  if (req.method !== 'POST') return;
  const t = sweepToken();
  const sweep = Boolean(t) && req.headers.get('x-cupel-sweep') === t;
  if (!sweep && !(await identityUser(req.headers.get('authorization')))) return;
  await getApi().runFrontierQueue({ max: 6, windowMs: 4 * 60_000 });
};

export const config = { path: '/api-bg/frontier-queue', background: true };
