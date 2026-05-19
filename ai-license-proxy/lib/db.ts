/**
 * Supabase data access. Single source of truth for license + usage state.
 *
 * Two key prefixes:
 *   - FREE_KEY_PREFIX  (default "FT") — device-bound, monthly-reset, 1 row per device
 *   - LICENSE_KEY_PREFIX (default "BA") — paid, UUID-based, billing-period reset
 *
 * Both share the same usage_records analytics table.
 */
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { SUBSCRIPTION_TIERS } from '../types';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

const FREE_PREFIX = (process.env.FREE_KEY_PREFIX ?? 'FT') + '-';
const PAID_PREFIX = (process.env.LICENSE_KEY_PREFIX ?? 'BA') + '-';

export interface LicenseValidationResult {
  valid: boolean;
  license: any | null;
  error: string | null;
}

export interface UsageStats {
  requests_used: number;
  requests_limit: number;
  subscription_tier: string;
  requests_remaining: number;
  credits_balance?: number;
  is_overage?: boolean;
}

// ---------------------------------------------------------------- validation

export async function validateLicenseKey(licenseKey: string): Promise<LicenseValidationResult> {
  try {
    if (licenseKey.startsWith(FREE_PREFIX)) return validateFreeKey(licenseKey);
    if (licenseKey.startsWith(PAID_PREFIX)) return validatePaidKey(licenseKey);
    return { valid: false, license: null, error: 'Invalid license key format' };
  } catch (e) {
    console.error('License validation error:', e);
    return { valid: false, license: null, error: 'Database error during validation' };
  }
}

async function validatePaidKey(licenseKey: string): Promise<LicenseValidationResult> {
  const { data: license, error } = await supabase
    .from('license_keys')
    .select('*')
    .eq('license_key', licenseKey)
    .eq('status', 'active')
    .single();

  if (error || !license) {
    return { valid: false, license: null, error: 'Invalid or inactive license key' };
  }

  // Auto-reset on period end (backup to a pg_cron job — see config/cron.sql)
  const now = new Date();
  if (now > new Date(license.current_period_end)) {
    const nextEnd = new Date(now);
    nextEnd.setMonth(nextEnd.getMonth() + 1);

    const { error: resetErr } = await supabase
      .from('license_keys')
      .update({
        requests_used: 0,
        current_period_start: now.toISOString(),
        current_period_end: nextEnd.toISOString(),
        updated_at: now.toISOString(),
      })
      .eq('license_key', licenseKey);

    if (resetErr) return { valid: false, license: null, error: 'Billing period expired' };

    license.requests_used = 0;
    license.current_period_start = now.toISOString();
    license.current_period_end = nextEnd.toISOString();
  }

  // Allow overage if user has credits
  if (license.requests_used >= license.requests_limit) {
    const credits = await getCreditBalance(licenseKey);
    if (credits <= 0) {
      return { valid: false, license: null, error: 'Monthly limit exceeded; no credits available' };
    }
  }

  return { valid: true, license, error: null };
}

async function validateFreeKey(licenseKey: string): Promise<LicenseValidationResult> {
  const currentMonth = new Date().toISOString().slice(0, 7);
  const deviceId = licenseKey.slice(FREE_PREFIX.length).replace('-', '');
  const limit = SUBSCRIPTION_TIERS.free.requests_limit;

  let { data: usage, error } = await supabase
    .from('free_tier_usage')
    .select('*')
    .eq('free_tier_key', licenseKey)
    .single();

  if (error && error.code === 'PGRST116') {
    // First time we see this key — insert.
    const { data: created, error: insertErr } = await supabase
      .from('free_tier_usage')
      .insert({ free_tier_key: licenseKey, device_id: deviceId, requests_used: 0, current_month: currentMonth })
      .select()
      .single();
    if (insertErr) return { valid: false, license: null, error: 'Failed to create free tier record' };
    usage = created;
  } else if (error) {
    return { valid: false, license: null, error: 'Database error during free tier validation' };
  }

  // Roll over month
  if (usage.current_month !== currentMonth) {
    const { data: reset, error: resetErr } = await supabase
      .from('free_tier_usage')
      .update({ requests_used: 0, current_month: currentMonth, last_used: new Date().toISOString() })
      .eq('free_tier_key', licenseKey)
      .select()
      .single();
    if (resetErr) return { valid: false, license: null, error: 'Failed to reset monthly usage' };
    usage = reset;
  }

  if (usage.requests_used >= limit) {
    return {
      valid: false,
      license: { ...usage, requests_limit: limit, subscription_tier: 'free' },
      error: `Free tier monthly limit exceeded (${limit}/${limit})`,
    };
  }

  return { valid: true, license: { ...usage, requests_limit: limit, subscription_tier: 'free' }, error: null };
}

// ----------------------------------------------------------------- usage tracking

export async function incrementUsage(
  licenseKey: string,
  provider: string,
  endpoint: string,
  costCents: number,
  tokensUsed?: number,
): Promise<boolean> {
  try {
    if (licenseKey.startsWith(FREE_PREFIX)) return incrementFreeUsage(licenseKey, provider, endpoint, costCents, tokensUsed);
    if (licenseKey.startsWith(PAID_PREFIX)) return incrementPaidUsage(licenseKey, provider, endpoint, costCents, tokensUsed);
    return false;
  } catch (e) {
    console.error('Usage increment error:', e);
    return false;
  }
}

async function incrementFreeUsage(licenseKey: string, provider: string, endpoint: string, costCents: number, tokensUsed?: number) {
  const { data: current } = await supabase
    .from('free_tier_usage')
    .select('requests_used')
    .eq('free_tier_key', licenseKey)
    .single();
  const { error } = await supabase
    .from('free_tier_usage')
    .update({ requests_used: (current?.requests_used ?? 0) + 1, last_used: new Date().toISOString() })
    .eq('free_tier_key', licenseKey);
  if (error) return false;

  await supabase.from('usage_records').insert({
    license_key: licenseKey,
    provider,
    endpoint,
    tokens_used: tokensUsed ?? 0,
    cost_cents: costCents,
    request_id: randomUUID(),
  });
  return true;
}

async function incrementPaidUsage(licenseKey: string, provider: string, endpoint: string, costCents: number, tokensUsed?: number) {
  const { data: current } = await supabase
    .from('license_keys')
    .select('requests_used, requests_limit')
    .eq('license_key', licenseKey)
    .single();

  const next = (current?.requests_used ?? 0) + 1;
  const isOverage = next > (current?.requests_limit ?? 0);

  if (isOverage && !(await deductCredit(licenseKey))) {
    // validation already gated on credit availability; concurrent overage = no-op
    return false;
  }

  const { error } = await supabase
    .from('license_keys')
    .update({ requests_used: next, updated_at: new Date().toISOString() })
    .eq('license_key', licenseKey);
  if (error) return false;

  await supabase.from('usage_records').insert({
    license_key: licenseKey,
    provider,
    endpoint,
    tokens_used: tokensUsed ?? 0,
    cost_cents: costCents,
    request_id: randomUUID(),
  });
  return true;
}

// ------------------------------------------------------------------- stats

export async function getUsageStats(licenseKey: string): Promise<UsageStats> {
  try {
    if (licenseKey.startsWith(FREE_PREFIX)) {
      const { data: usage } = await supabase
        .from('free_tier_usage')
        .select('requests_used, current_month')
        .eq('free_tier_key', licenseKey)
        .single();
      const currentMonth = new Date().toISOString().slice(0, 7);
      const used = usage?.current_month === currentMonth ? usage.requests_used : 0;
      const limit = SUBSCRIPTION_TIERS.free.requests_limit;
      return { requests_used: used, requests_limit: limit, subscription_tier: 'free', requests_remaining: limit - used };
    }
    if (licenseKey.startsWith(PAID_PREFIX)) {
      const { data: license } = await supabase
        .from('license_keys')
        .select('requests_used, requests_limit, subscription_tier')
        .eq('license_key', licenseKey)
        .single();
      const used = license?.requests_used ?? 0;
      const limit = license?.requests_limit ?? 0;
      const credits = await getCreditBalance(licenseKey);
      return {
        requests_used: used,
        requests_limit: limit,
        subscription_tier: license?.subscription_tier ?? 'pro',
        requests_remaining: Math.max(0, limit - used),
        credits_balance: credits,
        is_overage: used > limit,
      };
    }
    return { requests_used: 0, requests_limit: 0, subscription_tier: 'unknown', requests_remaining: 0 };
  } catch (e) {
    console.error('Usage stats error:', e);
    return { requests_used: 0, requests_limit: 0, subscription_tier: 'unknown', requests_remaining: 0 };
  }
}

// ------------------------------------------------------------ provisioning

export async function createLicenseKey(
  userEmail: string,
  subscriptionTier: string,
  externalSaleId: string,
): Promise<string | null> {
  const licenseKey = `${PAID_PREFIX}${randomUUID()}`;
  const requestsLimit = SUBSCRIPTION_TIERS[subscriptionTier]?.requests_limit ?? 100;

  const now = new Date();
  const periodEnd = new Date(now);
  periodEnd.setMonth(periodEnd.getMonth() + 1);

  const { error } = await supabase.from('license_keys').insert({
    license_key: licenseKey,
    user_email: userEmail,
    subscription_tier: subscriptionTier,
    requests_limit: requestsLimit,
    requests_used: 0,
    current_period_start: now.toISOString(),
    current_period_end: periodEnd.toISOString(),
    status: 'active',
    external_sale_id: externalSaleId,
  });
  return error ? null : licenseKey;
}

// --------------------------------------------------------------- credits

export async function getCreditBalance(licenseKey: string): Promise<number> {
  const { data } = await supabase
    .from('user_credits')
    .select('credits_balance')
    .eq('license_key', licenseKey)
    .single();
  return data?.credits_balance ?? 0;
}

export async function deductCredit(licenseKey: string): Promise<boolean> {
  const { data: credits } = await supabase
    .from('user_credits')
    .select('credits_balance, credits_used')
    .eq('license_key', licenseKey)
    .single();
  if (!credits || credits.credits_balance <= 0) return false;

  const { error } = await supabase
    .from('user_credits')
    .update({
      credits_balance: credits.credits_balance - 1,
      credits_used: credits.credits_used + 1,
      updated_at: new Date().toISOString(),
    })
    .eq('license_key', licenseKey);
  if (error) return false;

  await supabase.from('credit_transactions').insert({
    license_key: licenseKey,
    transaction_type: 'usage',
    credits_amount: -1,
    description: 'Request overage',
  });
  return true;
}

export async function addCredits(
  licenseKey: string,
  amount: number,
  priceCents: number,
  description: string,
): Promise<boolean> {
  const { data: existing } = await supabase
    .from('user_credits')
    .select('credits_balance')
    .eq('license_key', licenseKey)
    .single();

  if (!existing) {
    const { error } = await supabase
      .from('user_credits')
      .insert({ license_key: licenseKey, credits_balance: amount, credits_used: 0 });
    if (error) return false;
  } else {
    const { error } = await supabase
      .from('user_credits')
      .update({ credits_balance: existing.credits_balance + amount, updated_at: new Date().toISOString() })
      .eq('license_key', licenseKey);
    if (error) return false;
  }

  await supabase.from('credit_transactions').insert({
    license_key: licenseKey,
    transaction_type: 'purchase',
    credits_amount: amount,
    price_cents: priceCents,
    description,
  });
  return true;
}
