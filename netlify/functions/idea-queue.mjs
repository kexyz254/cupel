// The idea queue (Cupel 2.10): a background function, because DeepSeek's reading of an idea can take a minute or two. Started by the workspace
// right after an expert sends an idea (with their sign-in token) and by the 5-minute sweep (with the sweep token). Starting it twice is harmless:
// an idea is claimed before it is read.
import { getApi, identityUser } from '../../server/netlify-app.mjs';
import { sweepToken } from '../../server/sweep.mjs';

export default async (req) => {
  if (req.method !== 'POST') return;
  const t = sweepToken();
  const sweep = Boolean(t) && req.headers.get('x-cupel-sweep') === t;
  if (!sweep && !(await identityUser(req.headers.get('authorization')))) return;
  await getApi().runIdeaQueue({ max: 8, windowMs: 6 * 60_000 });
};

export const config = { path: '/api-bg/idea-queue', background: true };
