import Stripe from 'stripe';
import { env } from '../../config/env.js';
import { ApiError } from '../../lib/http.js';

let stripe;
const client = () =>
  stripe ||
  (stripe = new Stripe(env.STRIPE_API_KEY, { apiVersion: '2024-06-20', appInfo: { name: 'cft-backend' } }));

export const providerName = () => (env.stripeConfigured ? 'stripe' : 'mock');

export function assertCheckoutPossible() {
  if (env.stripeConfigured) return;
  if (env.PAYMENT_PROVIDER === 'stripe') {
    throw new ApiError('stripe_not_configured', 503, 'Card payments are not configured on this server.');
  }
}

// A discount code lowers order.totalMinor and nothing else: the stored lines keep
// their full course prices. Handing Stripe those prices bills full price for a
// coupon the checkout page has already shown as applied, so this rebuilds the
// lines from the amount the buyer was actually quoted.
export function chargedLines(order) {
  const lines = order.items.map((item) => ({
    currency: String(item.currency || order.currency).toLowerCase(),
    title: item.title,
    unit_amount: item.lineTotalMinor ?? item.unitPriceMinor
  }));
  const subtotal = lines.reduce((sum, line) => sum + line.unit_amount, 0);
  const payable = Math.max(subtotal - Math.min(order.discountMinor || 0, subtotal), 0);
  if (lines.length === 1 || subtotal === 0) {
    if (lines.length === 1) lines[0].unit_amount = payable;
    return lines;
  }
  // Proportional shares, with the last line taking the rounding difference so the
  // card page always adds up to the total the buyer was quoted.
  let handedOut = 0;
  lines.forEach((line, index) => {
    if (index === lines.length - 1) {
      line.unit_amount = payable - handedOut;
      return;
    }
    line.unit_amount = Math.floor((line.unit_amount * payable) / subtotal);
    handedOut += line.unit_amount;
  });
  return lines;
}

// The key is the order's own by default, so a retry of the same order cannot
// open a second card page. A restarted page passes a fresh key, because Stripe
// would otherwise replay the session that has already expired.
export async function createCheckout({ order, user, idempotencyKey = order.idempotencyKey }) {
  if (order.totalMinor === 0) return { status: 'paid', url: null, sessionId: `free_${order.id}` };

  if (env.stripeConfigured) {
    const session = await client().checkout.sessions.create(
      {
        mode: 'payment',
        customer_email: user?.email || order.email || undefined,
        client_reference_id: String(order.id),
        line_items: chargedLines(order).map((line) => ({
          quantity: 1,
          price_data: {
            currency: line.currency,
            unit_amount: line.unit_amount,
            product_data: { name: line.title, description: 'The Centre for Transformation online course access' }
          }
        })),
        metadata: { orderId: String(order.id), orderNumber: order.orderNumber },
        success_url: `${env.FRONTEND_URL}/dashboard?checkout=success&order=${order.id}`,
        cancel_url: `${env.FRONTEND_URL}/dashboard?checkout=cancelled&order=${order.id}`,
        allow_promotion_codes: true
      },
      { idempotencyKey }
    );
    return { status: 'pending', url: session.url, sessionId: session.id };
  }

  // Mock mode mirrors Stripe's shape: the order stays pending until a provider
  // confirmation arrives on /webhooks/mock. The client only ever follows a URL
  // pointing at checkout.stripe.com, so no URL is returned here.
  assertCheckoutPossible();
  return { status: 'pending', url: null, sessionId: `mock_${order.id}` };
}

export async function refund({ order, amountMinor, reason }) {
  if (env.stripeConfigured) {
    if (!order.providerChargeId) throw ApiError.conflict('refund_unavailable', 'No charge to refund yet.');
    const refundRow = await client().refunds.create({ charge: order.providerChargeId, amount: amountMinor });
    return { providerRefundId: refundRow.id, amountMinor: refundRow.amount_remaining === 0 ? order.totalMinor : amountMinor };
  }
  if (!order.providerSessionId?.startsWith('mock_')) {
    throw new ApiError('stripe_not_configured', 503, 'This order was never charged on this server.');
  }
  return { providerRefundId: `mock_re_${order.id}`, amountMinor };
}

export function parseWebhook({ rawBody, signature, provider = 'stripe' }) {
  if (provider === 'mock') {
    let event;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw ApiError.badRequest('invalid_event', 'That payment event could not be read.');
    }
    return { verified: true, synthetic: true, eventId: event.id, type: event.type, object: event.data?.object };
  }
  if (!env.STRIPE_WEBHOOK_SIGNING_KEY) {
    throw new ApiError('stripe_webhook_unconfigured', 503, 'Stripe webhook signing is not configured.');
  }
  try {
    const event = client().webhooks.constructEvent(rawBody, signature, env.STRIPE_WEBHOOK_SIGNING_KEY);
    return { verified: true, eventId: event.id, type: event.type, object: event.data.object };
  } catch (err) {
    return { verified: false, reason: err.message };
  }
}

export const stripeStatus = () => ({
  provider: providerName(),
  live: env.STRIPE_API_KEY.startsWith('sk_live'),
  test: env.STRIPE_API_KEY.startsWith('sk_test'),
  webhookSigningConfigured: Boolean(env.STRIPE_WEBHOOK_SIGNING_KEY),
  publishableConfigured: Boolean(env.STRIPE_PUBLISHABLE_KEY)
});
