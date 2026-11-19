// Task Check (Cupel 2.7): a background function, because a careful check by the strong model takes a minute or two and a normal function
// stops much sooner. The check page calls it right after POST /api/check with the start token that call returned (no sign-in: the page is
// public); the 5-minute sweep calls it too, with the sweep token, so a closed tab never strands a check. It works through waiting checks
// for up to 13 minutes and records each report; starting it twice is harmless.
import { getApi } from '../../server/netlify-app.mjs';
import { sweepToken } from '../../server/sweep.mjs';

export default async (req) => {
  if (req.method !== 'POST') return;
  const t = sweepToken();
  let ok = Boolean(t) && req.headers.get('x-cupel-sweep') === t;
  if (!ok) {
    let body = {};
    try { body = JSON.parse(await req.text()); } catch { return; }
    ok = getApi().checkKick(body && body.id, body && body.kick);
  }
  if (!ok) return;
  await getApi().runTaskChecks({ max: 20, budgetMs: 13 * 60_000 });
};

export const config = { path: '/api-bg/task-check', background: true };
