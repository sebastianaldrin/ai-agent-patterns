/**
 * GET|POST /api/validate
 *
 * Cheap endpoint for clients to check whether a license is still good and how
 * much quota is left. Accepts license key in X-License-Key header (GET/POST)
 * or in JSON body under `license_key` (POST).
 */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { validateLicenseKey, getUsageStats } from '../lib/db';
import { APIResponse } from '../types';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const licenseKey =
      (req.headers['x-license-key'] as string | undefined) ??
      (req.method === 'POST' ? (req.body?.license_key as string | undefined) : undefined);

    if (!licenseKey) {
      return res.status(400).json({ success: false, error: 'License key required' });
    }

    const { valid, license, error } = await validateLicenseKey(licenseKey);
    if (!valid || !license) {
      return res.status(401).json({ success: false, error: error ?? 'Invalid license' });
    }

    const stats = await getUsageStats(licenseKey);
    const out: APIResponse = {
      success: true,
      data: {
        license: {
          subscription_tier: license.subscription_tier,
          status: license.status,
          current_period_end: license.current_period_end,
          user_email: license.user_email,
        },
        usage: {
          requests_used: stats.requests_used,
          requests_limit: stats.requests_limit,
          requests_remaining: stats.requests_remaining,
        },
      },
    };
    return res.status(200).json(out);
  } catch (e) {
    console.error('Validate error:', e);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}
