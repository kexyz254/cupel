// Every 5 minutes: start the review queue and the Task Check worker, so work is reviewed even when nobody's browser started it (a closed tab, a failed reading
// due for another try, work queued by Cupel). Scheduled functions run only on the published site.
import { sweepToken } from '../../server/sweep.mjs';

export default async () => {
  const t = sweepToken();
  if (!t) return;
  const site = String(process.env.URL || 'https://getcupel.com').replace(/\/+$/, '');
  try { await fetch(site + '/api-bg/review-queue', { method: 'POST', headers: { 'x-cupel-sweep': t } }); } catch { /* the next sweep tries again */ }
  // 2.7: also the Task Check worker, which picks up checks a closed page never started and clears reports older than 24 hours
  try { await fetch(site + '/api-bg/task-check', { method: 'POST', headers: { 'x-cupel-sweep': t } }); } catch { /* the next sweep tries again */ }
  // 2.9: and the frontier-task queue (bundle reviews)
  try { await fetch(site + '/api-bg/frontier-queue', { method: 'POST', headers: { 'x-cupel-sweep': t } }); } catch { /* the next sweep tries again */ }
  // 2.9.9: and Task intake (DeepSeek's review of each submission, and any review due for another try)
  try { await fetch(site + '/api-bg/intake-queue', { method: 'POST', headers: { 'x-cupel-sweep': t } }); } catch { /* the next sweep tries again */ }
  // 2.9.14: and Secure systems (DeepSeek's review of each submission, on its own queue)
  try { await fetch(site + '/api-bg/secure-queue', { method: 'POST', headers: { 'x-cupel-sweep': t } }); } catch { /* the next sweep tries again */ }
  // 2.10: and the idea check (DeepSeek's first reading of an idea)
  try { await fetch(site + '/api-bg/idea-queue', { method: 'POST', headers: { 'x-cupel-sweep': t } }); } catch { /* the next sweep tries again */ }
  // 2.9.4: and the frontier difficulty test (collects finished turns, sends the next ones, grades the work)
  try { await fetch(site + '/api-bg/difficulty', { method: 'POST', headers: { 'x-cupel-sweep': t } }); } catch { /* the next sweep tries again */ }
};

export const config = { schedule: '*/5 * * * *' };
