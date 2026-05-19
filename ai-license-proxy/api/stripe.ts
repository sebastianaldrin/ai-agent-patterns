/**
 * POST /api/stripe
 *
 * Stripe Checkout webhook handler. Verifies the signature, looks up the
 * purchased price in PRODUCT_MAP, provisions a paid-tier license, and emails
 * it via Resend.
 *
 * In your Stripe dashboard, configure a webhook endpoint pointing at:
 *     https://<your-vercel-domain>/api/stripe
 *
 * Subscribe to at least: `checkout.session.completed`. Optionally also
 * `invoice.paid` and `customer.subscription.deleted` for renewals / churn.
 *
 * NOTE: Stripe requires the raw request body to verify the signature.
 * Vercel's default JSON parser strips it. We disable body parsing for this
 * route and reconstruct the raw body from the stream.
 */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { createLicenseKey } from '../lib/db';
import { sendLicenseKeyEmail } from '../lib/email';

// Lazy import so the module loads even when stripe isn't installed
// (i.e. when the user is using Gumroad and never touches this route).
async function getStripe() {
  const StripeMod = await import('stripe').catch(() => null);
  if (!StripeMod) {
    throw new Error('stripe package not installed — run `npm i stripe` to use this webhook');
  }
  return new StripeMod.default(process.env.STRIPE_SECRET_KEY!);
}

const PRODUCT_MAP: Record<string, string> = (() => {
  try {
    return JSON.parse(process.env.PRODUCT_MAP ?? '{}');
  } catch {
    return {};
  }
})();

const APP_NAME = process.env.APP_NAME ?? 'Your App';

export const config = {
  api: {
    bodyParser: false, // Stripe needs the raw body for signature verification
  },
};

async function readRawBody(req: VercelRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req as any) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  if (!process.env.STRIPE_WEBHOOK_SECRET || !process.env.STRIPE_SECRET_KEY) {
    return res.status(500).json({ success: false, error: 'Stripe not configured' });
  }

  let stripe: any;
  try {
    stripe = await getStripe();
  } catch (e: any) {
    return res.status(500).json({ success: false, error: e.message });
  }

  const sig = req.headers['stripe-signature'] as string | undefined;
  if (!sig) {
    return res.status(400).json({ success: false, error: 'Missing stripe-signature header' });
  }

  let event: any;
  try {
    const rawBody = await readRawBody(req);
    event = stripe.webhooks.constructEvent(rawBody, sig, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch (e: any) {
    return res.status(400).json({ success: false, error: `Signature verification failed: ${e.message}` });
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;

      // Resolve which price was purchased
      const lineItems = await stripe.checkout.sessions.listLineItems(session.id, { limit: 1 });
      const priceId: string | undefined = lineItems.data[0]?.price?.id;
      const tier = priceId ? PRODUCT_MAP[priceId] : undefined;

      if (!tier) {
        console.warn('Stripe webhook: unknown price', priceId, '— add to PRODUCT_MAP');
        return res.status(200).json({ success: true, message: 'Unknown price ack' });
      }

      const email: string | undefined =
        session.customer_details?.email ?? session.customer_email;
      if (!email) {
        return res.status(400).json({ success: false, error: 'No customer email on session' });
      }

      const licenseKey = await createLicenseKey(email, tier, session.id);
      if (!licenseKey) {
        return res.status(500).json({ success: false, error: 'License creation failed' });
      }

      await sendLicenseKeyEmail(email, licenseKey, tier, APP_NAME);
      return res.status(200).json({ success: true });
    }

    // Other event types: ack so Stripe doesn't retry.
    return res.status(200).json({ success: true, message: `Ignored: ${event.type}` });
  } catch (e) {
    console.error('Stripe webhook handler error:', e);
    return res.status(500).json({ success: false, error: 'Webhook processing failed' });
  }
}
