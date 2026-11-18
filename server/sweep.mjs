// The shared secret the 5-minute sweep uses to start the review queue: derived from the Anthropic key, so it needs no setting of its
// own and is never the key itself. Kept tiny so the scheduled function does not bundle the whole API.
import { createHash } from 'node:crypto';
export const sweepToken = (key = process.env.ANTHROPIC_API_KEY) => (key ? createHash('sha256').update(String(key) + ':cupel-review-sweep').digest('hex') : null);
