// The shared secret the 5-minute sweep uses to start the review queue: derived from the Anthropic key, so it needs no setting of its
// own and is never the key itself. Kept tiny so the scheduled function does not bundle the whole API.
import { createHash } from 'node:crypto';
export const sweepToken = (key = process.env.ANTHROPIC_API_KEY) => (key ? createHash('sha256').update(String(key) + ':cupel-review-sweep').digest('hex') : null);
// 2.7: the secret salt for the Task Check (visitor hashes and the per-check start token), also derived from the key and never the key itself
export const checkSalt = (key = process.env.ANTHROPIC_API_KEY) => (key ? createHash('sha256').update(String(key) + ':cupel-task-check').digest('hex') : 'cupel-task-check-dev');
// 2.8: the secret that signs unsubscribe links in Cupel's emails (CUPEL_MAIL_SECRET overrides it), derived the same way
export const mailSalt = (key = process.env.ANTHROPIC_API_KEY) => (key ? createHash('sha256').update(String(key) + ':cupel-mail').digest('hex') : 'cupel-mail-dev');
