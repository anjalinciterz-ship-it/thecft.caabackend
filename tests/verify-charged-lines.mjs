// Proves the card page is built from the amount the buyer was quoted, not from the
// course's list price. The mock provider in the other suites ignores line items,
// which is exactly how a coupon could read USD 1.00 on the checkout page and still
// open a Stripe session for USD 229.00.
// Run with: node tests/verify-charged-lines.mjs
import useTestEnv from './helpers/env.js';

useTestEnv();
const { chargedLines } = await import('../src/services/payments/index.js');

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'ok   ' : 'FAIL '} ${name}${detail ? `  (${detail})` : ''}`);
};

const order = (items, { discountMinor = 0, currency = 'USD' } = {}) => {
  const subtotalMinor = items.reduce((sum, i) => sum + i.lineTotalMinor, 0);
  return {
    currency,
    subtotalMinor,
    discountMinor,
    totalMinor: Math.max(subtotalMinor - discountMinor, 0),
    items: items.map((i) => ({ currency, ...i }))
  };
};

const sum = (lines) => lines.reduce((total, line) => total + line.unit_amount, 0);

/* ---------- the single course the site actually sells ---------- */

for (const [title, priceMinor] of [
  ['The Mind & Life Transformation Collection', 22900],
  ['10-Part Consciousness Accelerator', 19900],
  ['Complete Awakening', 219900]
]) {
  const row = order([{ title, unitPriceMinor: priceMinor, lineTotalMinor: priceMinor }], { discountMinor: priceMinor - 100 });
  const lines = chargedLines(row);
  check(`${title}: a coupon to 1.00 reaches the card page`, sum(lines) === 100 && lines[0].unit_amount === 100,
    `charged ${sum(lines)} of ${priceMinor}`);
}

const plain = order([{ title: 'Collection', unitPriceMinor: 22900, lineTotalMinor: 22900 }]);
check('no code: the full course price is still what is charged', sum(chargedLines(plain)) === 22900,
  `charged ${sum(chargedLines(plain))}`);

/* ---------- the invariant, on every shape ---------- */

const shapes = [
  ['one line, no discount', order([{ title: 'A', unitPriceMinor: 19900, lineTotalMinor: 19900 }])],
  ['one line, coupon', order([{ title: 'A', unitPriceMinor: 19900, lineTotalMinor: 19900 }], { discountMinor: 19800 })],
  ['two lines, coupon', order([
    { title: 'A', unitPriceMinor: 1000, lineTotalMinor: 1000 },
    { title: 'B', unitPriceMinor: 19900, lineTotalMinor: 19900 }
  ], { discountMinor: 20800 })],
  ['three lines, awkward remainder', order([
    { title: 'A', unitPriceMinor: 333, lineTotalMinor: 333 },
    { title: 'B', unitPriceMinor: 777, lineTotalMinor: 777 },
    { title: 'C', unitPriceMinor: 19900, lineTotalMinor: 19900 }
  ], { discountMinor: 1001 })],
  ['coupon takes the whole price', order([{ title: 'A', unitPriceMinor: 500, lineTotalMinor: 500 }], { discountMinor: 500 })]
];

for (const [name, row] of shapes) {
  const lines = chargedLines(row);
  check(`${name}: line items add up to the quoted total`, sum(lines) === row.totalMinor,
    `lines ${sum(lines)} vs total ${row.totalMinor}`);
  check(`${name}: nothing on the card page is negative`, lines.every((line) => line.unit_amount >= 0),
    lines.map((line) => line.unit_amount).join(' + '));
}

/* ---------- the fields Stripe reads ---------- */

const multi = order([
  { title: 'A', unitPriceMinor: 1000, lineTotalMinor: 1000 },
  { title: 'B', unitPriceMinor: 19900, lineTotalMinor: 19900 }
], { discountMinor: 20800, currency: 'USD' });
const multiLines = chargedLines(multi);
check('currency is lowercased for Stripe', multiLines.every((line) => line.currency === 'usd'),
  multiLines.map((line) => line.currency).join(', '));
check('each line keeps its own title', multiLines.map((line) => line.title).join('|') === 'A|B',
  multiLines.map((line) => line.title).join('|'));

// A line priced through its quantity is the per-line total, not the unit price, so
// using the unit price here would undercharge the moment a cart allows more than one.
const quantityRow = order([{ title: 'A', unitPriceMinor: 5000, lineTotalMinor: 15000 }]);
check('the line total is what is charged, not the unit price', sum(chargedLines(quantityRow)) === 15000,
  `charged ${sum(chargedLines(quantityRow))}`);

const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} checks passed`);
if (passed !== results.length) process.exitCode = 1;
