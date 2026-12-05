// Proves what actually reaches Stripe. The mock provider in the other suites
// ignores line items, so a coupon that priced the order at 1.00 while the card
// page asked for 229.00 passed every one of them. This runs the real
// createCheckout and reads the request body it hands the Stripe SDK, so the
// numbers a buyer would see on the card page are checked without a live key.
// Run with: node tests/verify-checkout-payload.mjs
import http from 'node:http';
import https from 'node:https';
import { Buffer } from 'node:buffer';
import useTestEnv from './helpers/env.js';

const PORT = Number(process.env.PAYLOAD_PORT || 5077);

useTestEnv({ PAYMENT_PROVIDER: 'stripe', STRIPE_API_KEY: 'sk_test_local_intercepted' });

const captured = [];

// A local server stands in for api.stripe.com, so the SDK's own serialisation
// produces the body and nothing here reimplements the request.
const responder = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    if (String(req.url).includes('/checkout/sessions')) {
      captured.push(new URLSearchParams(body));
      const total = [...captured[captured.length - 1].entries()]
        .filter(([key]) => /unit_amount\]$/.test(key))
        .reduce((sum, [, value]) => sum + Number(value), 0);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'cs_test_local',
        object: 'checkout.session',
        url: 'https://checkout.stripe.com/c/pay/cs_test_local',
        amount_total: total,
        payment_intent: null
      }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
});

// The SDK asks for https against api.stripe.com; the local stand-in speaks plain
// http, so the hop is re-issued through http.request and only the body is reused.
const realRequest = https.request;
https.request = (first, second, third) => {
  const options = typeof first === 'string' ? second : first;
  const callback = typeof second === 'function' ? second : third;
  const req = http.request({
    host: '127.0.0.1',
    port: PORT,
    method: options?.method,
    path: options?.path,
    headers: options?.headers
  }, callback);
  // The SDK only writes its payload after the socket reports a TLS handshake,
  // because it believes it is talking to api.stripe.com over https. The stand-in
  // is plain http, so the local connect is announced as the event it waits for.
  req.once('socket', (socket) => {
    socket.once('connect', () => socket.emit('secureConnect'));
  });
  return req;
};

const { createCheckout } = await import('../src/services/payments/index.js');

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'ok   ' : 'FAIL '} ${name}${detail ? `  (${detail})` : ''}`);
};

const order = ({ priceMinor, discountMinor = 0, extra = [] }) => {
  const items = [
    { title: 'The Mind & Life Transformation Collection', currency: 'USD', unitPriceMinor: priceMinor, lineTotalMinor: priceMinor, quantity: 1 },
    ...extra.map((i) => ({ currency: 'USD', quantity: 1, ...i }))
  ];
  const subtotalMinor = items.reduce((sum, i) => sum + i.lineTotalMinor, 0);
  return {
    id: 'ord_local',
    orderNumber: 'MLA-LOCAL-000001',
    email: 'buyer@example.test',
    currency: 'USD',
    items,
    subtotalMinor,
    discountMinor,
    totalMinor: Math.max(subtotalMinor - discountMinor, 0),
    idempotencyKey: 'idem_local'
  };
};

const amounts = (params) =>
  [...params.entries()]
    .filter(([key]) => /unit_amount\]$/.test(key))
    .map(([, value]) => Number(value));

// A hung request here would otherwise look like a passing run that never ends.
setTimeout(() => {
  console.log(`FAIL  nothing completed inside 20s; the stand-in on ${PORT} never answered`);
  process.exit(1);
}, 20000).unref();

await new Promise((resolve, reject) => {
  responder.once('error', reject);
  responder.listen(PORT, '127.0.0.1', resolve);
}).catch((err) => {
  console.log(`FAIL  the local stand-in could not listen on ${PORT}  (${err.message})`);
  process.exit(1);
});

try {
  /* ---------- the case that was broken ---------- */
  const coupon = order({ priceMinor: 22900, discountMinor: 22800 });
  const started = await createCheckout({ order: coupon, user: { email: coupon.email } });
  const params = captured[captured.length - 1];
  check('a coupon to 1.00 opens a card page for 1.00', amounts(params).join() === '100', `unit_amount ${amounts(params).join()}`);
  check('the full 229.00 is nowhere in the request', !params.toString().includes('22900'), '');
  check('the card page currency is usd', params.get('line_items[0][price_data][currency]') === 'usd',
    String(params.get('line_items[0][price_data][currency]')));
  check('the buyer is sent to the card page', started.url === 'https://checkout.stripe.com/c/pay/cs_test_local' && started.status === 'pending', `${started.status}`);

  /* ---------- the case that already worked ---------- */
  const full = order({ priceMinor: 22900 });
  await createCheckout({ order: full, user: { email: full.email } });
  check('with no code the course price is still what is charged', amounts(captured[captured.length - 1]).join() === '22900',
    `unit_amount ${amounts(captured[captured.length - 1]).join()}`);

  /* ---------- several courses, one code ---------- */
  const bundle = order({ priceMinor: 19900, discountMinor: 20800, extra: [{ title: 'Spiritual Awakening 1', unitPriceMinor: 1000, lineTotalMinor: 1000 }] });
  await createCheckout({ order: bundle, user: { email: bundle.email } });
  const split = amounts(captured[captured.length - 1]);
  check('two courses with one code still add up to 1.00', split.reduce((a, b) => a + b, 0) === 100, split.join(' + '));
  check('no line of a discounted cart is negative', split.every((n) => n >= 0), split.join(' + '));

  /* ---------- what the order itself carries ---------- */
  check('the order id travels as the reference so the webhook can find it',
    captured[captured.length - 1].get('client_reference_id') === 'ord_local',
    String(captured[captured.length - 1].get('client_reference_id')));

  const free = order({ priceMinor: 100, discountMinor: 100 });
  const paid = await createCheckout({ order: free, user: { email: free.email } });
  check('a total of zero never reaches Stripe at all', paid.status === 'paid' && paid.url === null, `${paid.status} ${paid.sessionId}`);
} finally {
  responder.closeAllConnections();
  responder.close();
  https.request = realRequest;
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} checks passed`);
if (passed !== results.length) process.exitCode = 1;
process.exit(process.exitCode || 0);
