// Renames the level line on the five published courses without re-seeding the
// catalog, the same reason set-course-price.mjs exists: seed.js rewrites every
// field of every course, including the Bunny keys that come from the environment.
//
//   node scripts/set-course-levels.mjs --dry
//   node scripts/set-course-levels.mjs
//
// The level is the small line the cards and the course pages show under the
// title, so it is the ladder a buyer reads: Beginners, Beginners Plus,
// Advanced, Advanced Plus, Ultimate Advanced.
import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/db.js';
import { Course } from '../src/models/index.js';

const levels = [
  ['10-part-consciousness-accelerator', 'Beginners'],
  ['the-mind-life-transformation-collection', 'Beginners Plus'],
  ['spiritual-awakening-1', 'Advanced'],
  ['spiritual-awakening-2', 'Advanced Plus'],
  ['the-complete-awakening-consciousness-transformation-program', 'Ultimate Advanced'],
];

export const run = async () => {
  const dry = process.argv.includes('--dry');
  for (const [slug, level] of levels) {
    const found = await Course.findOne({ slug });
    if (!found) {
      const all = await Course.find({}).sort({ title: 1 }).select('slug title level');
      console.log(`No course with slug "${slug}". These are in the catalog:`);
      all.forEach((c) => console.log(`  - ${c.slug} | ${c.title} | ${JSON.stringify(c.level)}`));
      throw new Error('Nothing changed.');
    }
    console.log(`${found.title}\n   before: ${JSON.stringify(found.level)}\n   after:  ${JSON.stringify(level)}`);
    if (found.level === level) {
      console.log('   already there.');
      continue;
    }
    if (dry) {
      console.log('   --dry: nothing written.');
      continue;
    }
    found.level = level;
    await found.save();
    const check = await Course.findOne({ slug }).select('level');
    console.log(check.level === level ? '   saved.' : `   WARNING: came back as ${JSON.stringify(check.level)}.`);
  }
  if (!dry) console.log('\nThe public pages and the dashboard read this from the database, so no rebuild is needed.');
};

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await connectDatabase();
  run()
    .then(disconnectDatabase)
    .catch(async (err) => {
      console.error('[set-course-levels] failed:', err.message);
      await disconnectDatabase().catch(() => {});
      process.exit(1);
    });
}
