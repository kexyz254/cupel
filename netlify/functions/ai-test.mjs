// Test with AI (Cupel 2.5): a background function, because a strong model attempting a hard task takes minutes and a
// normal function stops much sooner. The admin's browser calls it right after POST /api/admin/tasks/:id/ai-tests, with
// the same sign-in token; Netlify answers 202 at once and the run continues here for up to 15 minutes. The result is
// recorded on the test, and the admin page shows it. Only an administrator's own token starts a run, and a test runs once.
import { getApi, identityUser } from '../../server/netlify-app.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async (req) => {
  if (req.method !== 'POST') return;
  const user = await identityUser(req.headers.get('authorization'));
  if (!user) return;
  let body = {};
  try { body = JSON.parse(await req.text()); } catch { return; }
  const id = String((body && body.test_id) || '');
  if (!UUID.test(id)) return;
  await getApi().runAiTest(user, id);
};

export const config = { path: '/api-bg/ai-test', background: true };
