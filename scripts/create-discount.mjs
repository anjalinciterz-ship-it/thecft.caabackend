// Mints, lists and revokes the discount codes the checkout reads.
//
//   node scripts/create-discount.mjs
//   node scripts/create-discount.mjs --to 1 --note "card test, do not share"
//   node scripts/create-discount.mjs --list
//   node scripts/create-discount.mjs --revoke CFT-TEST-XXXXXXXXXXXXXXXXXXXX
//
// A code names what the order ends up costing, in whole currency units, so the
// same code lands a $199 course and a $2,199 bundle on the same dollar. The
// random block skips the characters that look like each other (O0, I1) because
// it has to be typed into a box at least once, and it stays under the 40
// characters the checkout field accepts.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/db.js';
import { Discount } from '../src/models/index.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_CODE_LENGTH = 40;

const freshCode = (prefix = 'CFT-TEST-', block = 20) => {
  const bytes = randomBytes(block);
  let out = '';
  for (const byte of bytes) out += ALPHABET[byte % ALPHABET.length];
  return `${prefix}${out}`.slice(0, MAX_CODE_LENGTH);
};

// Only the tail is ever printed back, so a screenshot of the list does not
// hand somebody the code.
const mask = (code) => `${'*'.repeat(Math.max(code.length - 6, 0))}${code.slice(-6)}`;

const report = (row) =>
  `${mask(row.code)} | ${row.currency} ${(row.priceToMinor / 100).toFixed(2)} | ${row.active ? 'live' : 'revoked'} | used ${row.redemptions}x | ${row.note || 'no note'}${row.expiresAt ? ` | expires ${row.expiresAt.toISOString().slice(0, 10)}` : ''}`;

export const run = async () => {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => {
    const at = args.indexOf(name);
    return at === -1 ? fallback : args[at + 1];
  };

  if (args.includes('--list')) {
    const all = await Discount.find({}).sort({ createdAt: -1 });
    if (!all.length) return console.log('No discount codes exist yet.');
    console.log(`${all.length} code(s):`);
    all.forEach((row) => console.log(`  - ${report(row)}`));
    return;
  }

  if (args.includes('--revoke')) {
    const code = flag('--revoke', '').trim().toUpperCase();
    if (!code) throw new Error('usage: node scripts/create-discount.mjs --revoke <code>');
    const found = await Discount.findOneAndUpdate({ code }, { $set: { active: false } }, { new: true });
    if (!found) throw new Error(`No code "${code.slice(0, 6)}…" in the database. Nothing changed.`);
    return console.log(`Revoked: ${found.code} | ${found.redemptions} use(s). The checkout refuses it from now on.`);
  }

  const units = Number(flag('--to', '1'));
  if (!Number.isFinite(units) || units < 0) throw new Error('--to must be a plain number of whole currency units, like 1 or 199.');
  const note = flag('--note', 'private card-test code');
  const code = flag('--code', '') ? String(flag('--code')).trim().toUpperCase() : freshCode();
  if (code.length > MAX_CODE_LENGTH) throw new Error(`A code longer than ${MAX_CODE_LENGTH} characters cannot be typed into the checkout field.`);
  if (!/^[A-Z0-9_-]+$/.test(code)) throw new Error('A code may only hold letters, numbers, hyphens and underscores.');

  if (await Discount.exists({ code })) throw new Error(`That code already exists: ${code}`);

  const created = await Discount.create({ code, priceToMinor: Math.round(units * 100), note, expiresAt: flag('--expires', null) || undefined });
  console.log(`Created: ${created.code}`);
  console.log(`  every order it is used on costs ${created.currency} ${(created.priceToMinor / 100).toFixed(2)}.`);
  console.log(`  unlimited uses, active until revoked${created.expiresAt ? ` or ${created.expiresAt.toISOString()}` : ''}.`);
  console.log(`  turn it off with: node scripts/create-discount.mjs --revoke ${created.code}`);
  console.log('\nKeep this line yourself. Anyone who can type it pays one dollar for anything on the site.');
};

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await connectDatabase();
  run()
    .then(disconnectDatabase)
    .catch(async (err) => {
      console.error('[create-discount] failed:', err.message);
      await disconnectDatabase().catch(() => {});
      process.exit(1);
    });
}
