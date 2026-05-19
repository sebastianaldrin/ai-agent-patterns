/**
 * POST /api/webhook
 *
 * Gumroad sale webhook. On a recognised product, provisions a new paid-tier
 * license and emails it via Resend. Configure Gumroad with this URL as the
 * "Ping URL" under Settings → Advanced.
 *
 * For Stripe, use `api/stripe.ts` instead (handles signature verification).
 *
 * The product → tier mapping is JSON in env var PRODUCT_MAP, e.g.:
 *   PRODUCT_MAP={"fzreve":"pro","abc12":"team"}
 *
 * Keys are Gumroad product permalinks (or whatever identifier your checkout
 * provider sends), values are tier names defined in
 * types/index.ts:SUBSCRIPTION_TIERS.
 */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { createLicenseKey } from '../lib/db';
import { sendLicenseKeyEmail } from '../lib/email';

const PRODUCT_MAP: Record<string, string> = (() => {
  try {
    // Accept legacy GUMROAD_PRODUCT_MAP for backwards compat
    return JSON.parse(process.env.PRODUCT_MAP ?? process.env.GUMROAD_PRODUCT_MAP ?? '{}');
  } catch {
    return {};
  }
})();

const APP_NAME = process.env.APP_NAME ?? 'Your App';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  try {
    const data = req.body ?? {};

    if (data.refund_id) {
      // Hook for future refund handling. For now we ack and noop;
      // surfacing a refund usually means deactivating a license.
      return res.status(200).json({ success: true, message: 'Refund ack' });
    }

    if (!data.sale_id || !data.email) {
      return res.status(200).json({ success: true, message: 'Webhook received (no-op)' });
    }

    const permalink: string | undefined = data.permalink;
    const tier = permalink ? PRODUCT_MAP[permalink] : undefined;
    if (!tier) {
      return res.status(400).json({
        success: false,
        error: `Unknown product permalink: ${permalink}. Add it to GUMROAD_PRODUCT_MAP.`,
      });
    }

    const licenseKey = await createLicenseKey(data.email, tier, data.sale_id);
    if (!licenseKey) {
      return res.status(500).json({ success: false, error: 'License creation failed' });
    }

    await sendLicenseKeyEmail(data.email, licenseKey, tier, data.product_name ?? APP_NAME);
    return res.status(200).json({ success: true });
  } catch (e) {
    console.error('Webhook error:', e);
    return res.status(500).json({ success: false, error: 'Webhook processing failed' });
  }
}
