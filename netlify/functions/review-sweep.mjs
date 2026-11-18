// Every 5 minutes: start the review queue, so work is reviewed even when nobody's browser started it (a closed tab, a failed reading
// due for another try, work queued by Cupel). Scheduled functions run only on the published site.
import { sweepToken } from '../../server/sweep.mjs';

export default async () => {
  const t = sweepToken();
  if (!t) return;
  const site = String(process.env.URL || 'https://getcupel.com').replace(/\/+$/, '');
  try { await fetch(site + '/api-bg/review-queue', { method: 'POST', headers: { 'x-cupel-sweep': t } }); } catch { /* the next sweep tries again */ }
};

export const config = { schedule: '*/5 * * * *' };
