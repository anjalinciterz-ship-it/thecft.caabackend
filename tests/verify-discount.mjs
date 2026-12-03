// Proves the private card-test code does the one job it exists for: typed into
// the checkout box it lands every course on a total of exactly one dollar, on any
// account, as many times as needed, while every other code stays refused.
// Run with: node tests/verify-discount.mjs
//
// It builds its own in-memory database and mock payment provider, so checking it
// never opens a live Stripe session and never touches the Atlas catalog.
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import memory from 'mongodb-memory-server';
import session from 'express-session';
import { useTestEnv } from './helpers/env.js';
import { paymentEvent } from './helpers/payment-simulator.js';

const PORT = Number(process.env.VERIFY_PORT || 5098);
const origin = `http://127.0.0.1:${PORT}`;
const CODE = 'CFT-TEST-ABCDEFGHJKMNPQRSTVWX';
const FOUR_DOLLAR = 4000;
const ONE_DOLLAR = 100;
const SLUGS = [
  'the-complete-awakening-consciousness-transformation-program',
  'the-mind-life-transformation-collection',
  '10-part-consciousness-accelerator',
  'spiritual-awakening-1',
  'spiritual-awakening-2'
];

const results = [];
const record = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const assert = (name, condition, detail = '') => record(name, Boolean(condition), detail);

class Jar {
  constructor(label) {
    this.label = label;
    this.cookies = new Map();
    this.csrf = null;
  }

  async call(path, { method = 'GET', body, headers = {} } = {}) {
    const cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
        ...(this.csrf && method !== 'GET' ? { 'x-csrf-token': this.csrf } : {}),
        ...headers
      },
      body: body ? JSON.stringify(body) : undefined
    });
    for (const line of response.headers.getSetCookie?.() || []) {
      const [pair] = line.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = { raw: text };
    }
    return { status: response.status, body: payload, data: payload?.data, error: payload?.error };
  }

  async withCsrf() {
    const csrf = await this.call('/api/v1/auth/csrf');
    this.csrf = csrf.data?.csrfToken || null;
    return csrf;
  }

  price(items, discountCode) {
    return this.call('/api/v1/cart/price', { method: 'POST', body: { items, ...(discountCode ? { discountCode } : {}) } });
  }

  checkout(productId, discountCode) {
    return this.call('/api/v1/cart/checkout', {
      method: 'POST',
      headers: { 'Idempotency-Key': `discount-${randomUUID()}` },
      body: { items: [{ productKind: 'course', productId }], ...(discountCode ? { discountCode } : {}) }
    });
  }
}

const mongo = await memory.MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
useTestEnv({
  MONGODB_URI: mongo.getUri('cft_discount'),
  BACKEND_URL: origin,
  BUNNY_LIBRARY_ID: '788236',
  BUNNY_API_KEY: '',
  STRIPE_API_KEY: ''
});
await mongoose.connect(process.env.MONGODB_URI);
await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

// Imported only after the test environment is written, so the API config never sees .env.
const { seedCatalog } = await import('../scripts/seed.js');
const { createApp } = await import('../src/app.js');
const { env } = await import('../src/config/env.js');
const app = createApp({ sessionStore: new session.MemoryStore() });
const server = await new Promise((resolve, reject) => {
  const listening = app.listen(PORT, '127.0.0.1', () => resolve(listening));
  listening.once('error', reject);
});
const { Course, Discount, Entitlement, Order, Payment, User } = await import('../src/models/index.js');

// A user created straight on the model, the way verify-purchase does it, because
// the code has to be proven on accounts that a signup endpoint never saw.
const signUp = async () => {
  const email = `discount.${randomUUID().slice(0, 8)}@verify.test`;
  const student = new User({ name: 'Discount Tester', email, role: 'student', emailVerified: true });
  await student.setPassword('Discount-Password-123!');
  await student.save();
  const jar = new Jar(email);
  await jar.withCsrf();
  const login = await jar.call('/api/v1/auth/login', { method: 'POST', body: { identifier: email, password: 'Discount-Password-123!' } });
  if (login.status !== 200) throw new Error(`login failed for ${email}: ${JSON.stringify(login.error)}`);
  return jar;
};

// Opens the order, pays it through the mock provider door, returns both rows.
const buyWithCode = async (jar, productId, code = CODE) => {
  const checkout = await jar.checkout(productId, code);
  const orderId = checkout.data?.order?.id;
  if (!orderId) return { checkout };
  const delivered = await fetch(`${origin}/api/v1/webhooks/mock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(paymentEvent(orderId, 'success'))
  }).then((res) => res.json());
  return { checkout, delivered, orderId, order: await Order.findById(orderId) };
};

try {
  assert('the suite runs without a live Stripe key', env.stripeConfigured === false, `provider ${env.PAYMENT_PROVIDER}`);
  await seedCatalog();

  const prices = new Map();
  for (const slug of SLUGS) {
    const course = await Course.findOne({ slug });
    if (!course) throw new Error(`the catalog has no ${slug}`);
    prices.set(slug, course.priceMinor);
  }
  console.log(SLUGS.map((s) => `course ${s} = USD ${(prices.get(s) / 100).toFixed(2)}`).join('\n'));

  // The same document scripts/create-discount.mjs writes into Atlas.
  await Discount.create({ code: CODE, priceToMinor: ONE_DOLLAR, note: 'private card-test code' });
  await Discount.create({ code: 'CFT-TEST-FOUR-DOLLARS', priceToMinor: FOUR_DOLLAR });
  await Discount.create({ code: 'CFT-TEST-REVOKED-ONE', priceToMinor: ONE_DOLLAR, active: false });
  await Discount.create({ code: 'CFT-TEST-EXPIRED-ONE', priceToMinor: ONE_DOLLAR, expiresAt: new Date(Date.now() - 60_000) });
  await Discount.create({ code: 'CFT-TEST-CAD-ONE', priceToMinor: ONE_DOLLAR, currency: 'CAD' });
  await Discount.create({ code: `CFT-TEST-${'K'.repeat(31)}`, priceToMinor: ONE_DOLLAR });

  const anon = new Jar('anon');
  await anon.withCsrf();

  for (const slug of SLUGS) {
    const priceMinor = prices.get(slug);
    const withCode = await anon.price([{ productKind: 'course', productId: slug }], CODE);
    assert(
      `${slug}: the code lands it on exactly 1.00`,
      withCode.status === 200 && withCode.data?.totalMinor === ONE_DOLLAR && withCode.data?.currency === 'USD' && withCode.data?.discountMinor === priceMinor - ONE_DOLLAR,
      `total ${withCode.data?.totalMinor} off ${withCode.data?.discountMinor} (status ${withCode.status}${withCode.error?.code ? `, ${withCode.error.code}` : ''})`
    );
    const full = await anon.price([{ productKind: 'course', productId: slug }]);
    assert(`${slug}: without the code the full ${(priceMinor / 100).toFixed(2)} stands`, full.data?.totalMinor === priceMinor, `total ${full.data?.totalMinor}`);
  }

  const secondPrice = await anon.price([{ productKind: 'course', productId: '10-part-consciousness-accelerator' }], 'CFT-TEST-FOUR-DOLLARS');
  assert('a code sets the price to whatever it names, not a fixed dollar', secondPrice.data?.totalMinor === FOUR_DOLLAR, `total ${secondPrice.data?.totalMinor}`);

  const twoCourses = await anon.price(
    [{ productKind: 'course', productId: '10-part-consciousness-accelerator' }, { productKind: 'course', productId: 'spiritual-awakening-1' }],
    CODE
  );
  assert('a cart of two courses still ends at one dollar in total', twoCourses.data?.totalMinor === ONE_DOLLAR, `subtotal ${twoCourses.data?.subtotalMinor}, total ${twoCourses.data?.totalMinor}`);

  // It gets typed, not pasted, so it has to survive autocorrect and a stray space.
  const sloppy = await anon.price([{ productKind: 'course', productId: '10-part-consciousness-accelerator' }], `  ${CODE.toLowerCase()}  `);
  assert('a lower case or padded code still lands on 1.00', sloppy.data?.totalMinor === ONE_DOLLAR, `total ${sloppy.data?.totalMinor}`);

  const longest = await anon.price([{ productKind: 'course', productId: '10-part-consciousness-accelerator' }], `CFT-TEST-${'K'.repeat(31)}`);
  assert('a code at the 40-character limit of the checkout field works', longest.data?.totalMinor === ONE_DOLLAR, `length 40, total ${longest.data?.totalMinor}`);

  const tooLong = await anon.price([{ productKind: 'course', productId: '10-part-consciousness-accelerator' }], `${'CFT-TEST-'}${'K'.repeat(32)}`);
  assert('a code longer than the checkout field can hold is refused', tooLong.status === 422 && tooLong.error?.code === 'validation_failed', `${tooLong.error?.code} at ${tooLong.status}`);

  const unknown = await anon.price([{ productKind: 'course', productId: '10-part-consciousness-accelerator' }], 'CFT-TEST-SOMETHING-ELSE');
  assert('an unknown code is refused', unknown.status === 422 && unknown.error?.code === 'invalid_discount_code', `${unknown.error?.code} at ${unknown.status}`);

  const blank = await anon.price([{ productKind: 'course', productId: '10-part-consciousness-accelerator' }], '');
  assert('an empty box is ignored rather than treated as a bad code', blank.status === 200 && blank.data?.totalMinor === prices.get('10-part-consciousness-accelerator'), `total ${blank.data?.totalMinor}`);

  const revoked = await anon.price([{ productKind: 'course', productId: '10-part-consciousness-accelerator' }], 'CFT-TEST-REVOKED-ONE');
  assert('a revoked code is refused', revoked.status === 422 && revoked.error?.code === 'invalid_discount_code', revoked.error?.code);

  const expired = await anon.price([{ productKind: 'course', productId: '10-part-consciousness-accelerator' }], 'CFT-TEST-EXPIRED-ONE');
  assert('an expired code is refused', expired.status === 422 && expired.error?.code === 'invalid_discount_code', expired.error?.code);

  const wrongCurrency = await anon.price([{ productKind: 'course', productId: '10-part-consciousness-accelerator' }], 'CFT-TEST-CAD-ONE');
  assert('a code in another currency is refused on a dollar cart', wrongCurrency.status === 422 && wrongCurrency.error?.code === 'discount_currency_mismatch', wrongCurrency.error?.code);

  // A cart that is already free must not turn into a negative order.
  await Course.create({ legacyId: 'free-fixture', title: 'Free Offering', slug: 'free-offering', isFree: true, priceMinor: 0, publicationStatus: 'published' });
  const freeWithCode = await anon.price([{ productKind: 'course', productId: 'free-offering' }], CODE);
  assert('a free course with the code stays at 0.00 and never goes negative', freeWithCode.status === 200 && freeWithCode.data?.totalMinor === 0 && freeWithCode.data?.discountMinor === 0, `total ${freeWithCode.data?.totalMinor}`);

  /* ---------- through to money actually moving ---------- */
  const acceleratorId = (await Course.findOne({ slug: '10-part-consciousness-accelerator' })).id;
  const leaver = await signUp();
  assert('the code starts with no uses', (await Discount.findOne({ code: CODE })).redemptions === 0);

  const opening = await leaver.checkout('10-part-consciousness-accelerator', CODE);
  const openingId = opening.data?.order?.id;
  const opened = openingId ? await Order.findById(openingId) : null;
  assert('an order opened with the code charges 1.00', opening.data?.status === 'pending' && opened?.totalMinor === ONE_DOLLAR, `total ${opened?.totalMinor} (status ${opening.status}${opening.error?.code ? `, ${opening.error.code}` : ''})`);
  assert('the order keeps the code that opened it', opened?.discountCode === CODE, opened?.discountCode);
  assert('the line still shows the real course price', opened?.items?.[0]?.unitPriceMinor === prices.get('10-part-consciousness-accelerator'), `unit ${opened?.items?.[0]?.unitPriceMinor}`);
  assert('an abandoned checkout does not burn a use of the code', (await Discount.findOne({ code: CODE })).redemptions === 0);

  const buyerA = await signUp();
  const first = await buyWithCode(buyerA, '10-part-consciousness-accelerator');
  assert('the paid order is fulfilled at 1.00', first.order?.paymentStatus === 'paid' && first.order?.fulfillmentStatus === 'fulfilled' && first.order?.totalMinor === ONE_DOLLAR, `${first.order?.paymentStatus} at ${first.order?.totalMinor}`);
  assert('the charge recorded is 1.00', (await Payment.findOne({ order: first.orderId }))?.amountMinor === ONE_DOLLAR);
  assert('one paid order counts as one use', (await Discount.findOne({ code: CODE })).redemptions === 1, `used ${(await Discount.findOne({ code: CODE })).redemptions}x`);
  assert('the paid course opened for the student', (await Entitlement.countDocuments({ course: acceleratorId, status: 'active' })) === 1);

  // The whole reason for the code: he uses it again on the next account, and the
  // one after that, until all five offerings have been driven through the card page.
  const buyerB = await signUp();
  const second = await buyWithCode(buyerB, 'spiritual-awakening-2');
  assert('a different account pays 1.00 for a 2000.00 course on the same code', second.order?.totalMinor === ONE_DOLLAR && second.order?.paymentStatus === 'paid', `${second.order?.orderNumber} at ${second.order?.totalMinor}`);
  assert('the code is unlimited: two paid orders, two uses', (await Discount.findOne({ code: CODE })).redemptions === 2, `used ${(await Discount.findOne({ code: CODE })).redemptions}x`);

  // The bundle is the one line that opens several courses, so a discounted order
  // still has to expand on fulfilment exactly like a full price one.
  const third = await buyWithCode(await signUp(), SLUGS[0]);
  const bundleEntitlements = third.order ? await Entitlement.countDocuments({ student: third.order.student, status: 'active' }) : 0;
  assert('a one dollar bundle still costs 1.00', third.order?.totalMinor === ONE_DOLLAR, `total ${third.order?.totalMinor}`);
  assert('a one dollar bundle still opens every course inside it', bundleEntitlements === 4, `${bundleEntitlements} entitlements`);

  const repeat = await buyerA.checkout('10-part-consciousness-accelerator', CODE);
  assert('the account that paid 1.00 for a course cannot be charged for it again', repeat.status === 409 && repeat.error?.code === 'already_owned', `${repeat.error?.code} at ${repeat.status}`);

  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  const failed = results.filter((r) => !r.pass);
  if (failed.length) {
    console.log('failures:');
    failed.forEach((f) => console.log(`  - ${f.name}${f.detail ? ` ${f.detail}` : ''}`));
    process.exitCode = 1;
  }
} catch (err) {
  console.error('[verify-discount] failed:', err);
  process.exitCode = 1;
} finally {
  server?.close();
  await mongoose.disconnect().catch(() => {});
  await mongo.stop().catch(() => {});
  process.exit(process.exitCode || 0);
}
