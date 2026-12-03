// Which of the four course libraries does the single BUNNY_API_KEY in this
// environment actually unlock? The global id is only a fallback and the target of
// the health check, so the right value is whichever library the key can read.
// Prints statuses and counts only, never the key.
import { env } from '../src/config/env.js';

const ids = ['802324', '802549', '802326', '802325', '788236'];
for (const id of ids) {
  const r = await fetch(`${env.BUNNY_STREAM_API_HOST}/library/${id}/videos?page=1&pageSize=1`, {
    headers: { AccessKey: env.BUNNY_API_KEY }
  });
  let extra = '';
  if (r.ok) {
    const b = await r.json();
    extra = ` | totalItems ${b.totalItems}`;
  }
  console.log(`library ${id} -> HTTP ${r.status}${extra}`);
}
const acct = await fetch(`${env.BUNNY_STREAM_API_HOST}/Library`, { headers: { AccessKey: env.BUNNY_API_KEY } });
console.log(`account-level GET /Library -> HTTP ${acct.status}`);
console.log(`key shape: ${env.BUNNY_API_KEY ? env.BUNNY_API_KEY.slice(0, 3) + '...' : '(empty)'} of ${env.BUNNY_API_KEY.length} chars`);
