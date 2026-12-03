// Answers two questions without printing any secret:
//   1. Which Bunny libraries does the configured account key actually see, and
//      does the global BUNNY_LIBRARY_ID name one of them?
//   2. In Atlas, does every lesson resolve to an owner document that carries its
//      own bunnyLibraryId, or would some lessons fall back to the global value?
// A lesson that falls back embeds /embed/<global>/<guid>; if the global id is
// wrong that lesson shows Bunny's own 404 page inside the player.
import { connectDatabase, disconnectDatabase } from '../src/db.js';
import { Course, Lesson } from '../src/models/index.js';
import { env } from '../src/config/env.js';

const res = await fetch(`${env.BUNNY_STREAM_API_HOST}/Library`, {
  headers: { AccessKey: env.BUNNY_API_KEY }
});
console.log(`local BUNNY_LIBRARY_ID = ${env.BUNNY_LIBRARY_ID || '(empty)'}`);
console.log(`Bunny /Library -> HTTP ${res.status}`);
const libs = res.ok ? await res.json() : [];
if (res.ok) {
  for (const l of libs) console.log(`  library ${l.Id} | ${l.Name}`);
  console.log('  global id is one of the account libraries:', libs.some((l) => String(l.Id) === env.BUNNY_LIBRARY_ID));
} else {
  console.log('  (the key in this environment cannot list libraries)', (await res.text()).slice(0, 120));
}

await connectDatabase();
const courses = await Course.find({}).sort({ title: 1 }).select('slug title bunnyLibraryId');
console.log('\ncourses:');
for (const c of courses) console.log(`  ${c.slug.padEnd(50)} bunnyLibraryId ${c.bunnyLibraryId || '(EMPTY)'}`);

const lessons = await Lesson.find({}).select('title videoGuid course videoSource publicationStatus').populate('course videoSource');
let total = 0;
let fallback = 0;
const buckets = new Map();
for (const l of lessons) {
  if (!l.videoGuid) continue;
  total += 1;
  const owner = l.videoSource || l.course;
  const lib = owner?.bunnyLibraryId;
  if (!lib) {
    fallback += 1;
    console.log(`  FALLBACK lesson "${l.title}" of ${l.course?.slug} uses the global id`);
    continue;
  }
  buckets.set(lib, (buckets.get(lib) || 0) + 1);
}
console.log(`\nlessons with a video: ${total}, lessons that fall back to the global id: ${fallback}`);
for (const [lib, n] of [...buckets].sort()) console.log(`  library ${lib} carries ${n} lessons`);

await disconnectDatabase();
