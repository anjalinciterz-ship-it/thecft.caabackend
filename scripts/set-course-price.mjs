// Changes one course's price without re-seeding the catalog. Running seed.js
// would rewrite every field of every course, including the Bunny keys that come
// from the environment, so a price correction is done on the one document.
//
//   node scripts/set-course-price.mjs the-mind-life-transformation-collection 229 --dry
//   node scripts/set-course-price.mjs the-mind-life-transformation-collection 229
//
// The amount is whole currency units, the same number the site shows. It is
// stored as priceMinor, in cents, which is what the storefront divides by 100.
import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/db.js';
import { Course } from '../src/models/index.js';

const report = (course) =>
  `${course.slug} | ${course.title} | ${course.currency} ${(course.priceMinor / 100).toFixed(2)} (priceMinor ${course.priceMinor})`;

export const run = async () => {
  const args = process.argv.slice(2).filter((a) => a !== '--dry');
  const dry = process.argv.includes('--dry');
  const [slug, amount] = args;
  if (!slug || !amount) throw new Error('usage: node scripts/set-course-price.mjs <course slug> <amount in whole units> [--dry]');
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) throw new Error('The amount must be a plain number like 229 or 229.99.');

  const found = await Course.findOne({ slug });
  if (!found) {
    const all = await Course.find({}).sort({ title: 1 }).select('slug title priceMinor currency');
    console.log(`No course with slug "${slug}". These are in the catalog:`);
    all.forEach((c) => console.log(`  - ${report(c)}`));
    throw new Error('Nothing changed.');
  }

  const before = found.priceMinor;
  const after = Math.round(Number(amount) * 100);
  console.log(`before: ${report(found)}`);
  if (before === after) {
    console.log('Already at that price, nothing to do.');
    return;
  }
  if (dry) {
    console.log(`--dry: would set priceMinor to ${after}.`);
    return;
  }

  found.priceMinor = after;
  await found.save();
  const check = await Course.findOne({ slug }).select('slug title priceMinor currency');
  console.log(`after:  ${report(check)}`);
  console.log(
    after !== check.priceMinor
      ? 'WARNING: the stored value did not come back as expected, re-check the document.'
      : 'Saved. The public pages read the price from this document, so no rebuild is needed.'
  );
};

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await connectDatabase();
  run()
    .then(disconnectDatabase)
    .catch(async (err) => {
      console.error('[set-course-price] failed:', err.message);
      await disconnectDatabase().catch(() => {});
      process.exit(1);
    });
}
