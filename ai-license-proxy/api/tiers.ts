/**
 * GET /api/tiers — public, no auth. Returns tier limits + pricing.
 * Useful for showing upgrade prompts in the client without baking them in.
 */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { SUBSCRIPTION_TIERS } from '../types';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  return res.status(200).json({
    success: true,
    data: { tiers: SUBSCRIPTION_TIERS, timestamp: new Date().toISOString() },
  });
}
