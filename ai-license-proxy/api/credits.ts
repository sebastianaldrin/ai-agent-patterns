/**
 * GET  /api/credits?license_key=... — check balance
 * POST /api/credits — add credits after payment
 *
 * NOTE: this is a thin DB wrapper. In production, gate `POST` behind your
 * actual payment verification (Stripe webhook, signed event, etc.) — never
 * trust the client's claim that they paid.
 */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { getCreditBalance, addCredits } from '../lib/db';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    if (req.method === 'GET') return handleGet(req, res);
    if (req.method === 'POST') return handlePost(req, res);
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (e) {
    console.error('Credits error:', e);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

async function handleGet(req: VercelRequest, res: VercelResponse) {
  const { license_key } = req.query;
  if (!license_key || typeof license_key !== 'string') {
    return res.status(400).json({ success: false, error: 'license_key required' });
  }
  const balance = await getCreditBalance(license_key);
  return res.status(200).json({ success: true, data: { license_key, credits_balance: balance } });
}

async function handlePost(req: VercelRequest, res: VercelResponse) {
  const { license_key, credits, price_cents, description, payment_verified } = req.body ?? {};
  if (!license_key || !Number.isFinite(credits)) {
    return res.status(400).json({ success: false, error: 'license_key and credits required' });
  }

  // TODO: replace this with your payment verification (Stripe, Lemon Squeezy, etc.)
  if (payment_verified !== true) {
    return res.status(402).json({ success: false, error: 'Payment not verified' });
  }

  const ok = await addCredits(license_key, credits, price_cents ?? 0, description ?? 'Credit purchase');
  if (!ok) return res.status(500).json({ success: false, error: 'Failed to add credits' });
  const balance = await getCreditBalance(license_key);
  return res.status(200).json({ success: true, data: { credits_balance: balance } });
}
