-- ai-license-proxy: Supabase / PostgreSQL schema.
-- Run this once in your Supabase project's SQL editor.

-- Paid licences (BA-<uuid>)
CREATE TABLE IF NOT EXISTS license_keys (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    license_key VARCHAR(50) UNIQUE NOT NULL,
    user_email VARCHAR(255) NOT NULL,
    subscription_tier VARCHAR(20) NOT NULL,
    requests_limit INTEGER NOT NULL DEFAULT 100,
    requests_used INTEGER NOT NULL DEFAULT 0,
    current_period_start TIMESTAMPTZ NOT NULL,
    current_period_end TIMESTAMPTZ NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'cancelled', 'expired', 'suspended')),
    external_sale_id VARCHAR(64),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Free-tier usage (FT-xxxxxxxx-xxxxxxxx, device-bound)
CREATE TABLE IF NOT EXISTS free_tier_usage (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    free_tier_key VARCHAR(32) UNIQUE NOT NULL,
    device_id VARCHAR(16) NOT NULL,
    requests_used INTEGER NOT NULL DEFAULT 0,
    current_month VARCHAR(7) NOT NULL,
    first_used TIMESTAMPTZ DEFAULT NOW(),
    last_used TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Per-request analytics (both tiers)
CREATE TABLE IF NOT EXISTS usage_records (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    license_key VARCHAR(50) NOT NULL,
    provider VARCHAR(30) NOT NULL,
    endpoint VARCHAR(100) NOT NULL,
    tokens_used INTEGER,
    cost_cents INTEGER NOT NULL DEFAULT 0,
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    request_id VARCHAR(50) NOT NULL
);

-- Overage credits
CREATE TABLE IF NOT EXISTS user_credits (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    license_key VARCHAR(50) NOT NULL REFERENCES license_keys(license_key),
    credits_balance INTEGER NOT NULL DEFAULT 0,
    credits_used INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS credit_transactions (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    license_key VARCHAR(50) NOT NULL REFERENCES license_keys(license_key),
    transaction_type VARCHAR(20) NOT NULL
        CHECK (transaction_type IN ('purchase', 'usage', 'refund')),
    credits_amount INTEGER NOT NULL,
    price_cents INTEGER,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_license_keys_license_key ON license_keys(license_key);
CREATE INDEX IF NOT EXISTS idx_license_keys_user_email ON license_keys(user_email);
CREATE INDEX IF NOT EXISTS idx_license_keys_status ON license_keys(status);
CREATE INDEX IF NOT EXISTS idx_license_keys_external_sale_id ON license_keys(external_sale_id);
CREATE INDEX IF NOT EXISTS idx_free_tier_usage_key ON free_tier_usage(free_tier_key);
CREATE INDEX IF NOT EXISTS idx_free_tier_usage_device ON free_tier_usage(device_id);
CREATE INDEX IF NOT EXISTS idx_free_tier_usage_month ON free_tier_usage(current_month);
CREATE INDEX IF NOT EXISTS idx_usage_records_license_key ON usage_records(license_key);
CREATE INDEX IF NOT EXISTS idx_usage_records_timestamp ON usage_records(timestamp);
CREATE INDEX IF NOT EXISTS idx_user_credits_license_key ON user_credits(license_key);
CREATE INDEX IF NOT EXISTS idx_credit_transactions_license_key ON credit_transactions(license_key);

-- RLS: only the service role (this proxy) can touch the data.
ALTER TABLE license_keys      ENABLE ROW LEVEL SECURITY;
ALTER TABLE free_tier_usage   ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_records     ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_credits      ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "service-role-full" ON license_keys        FOR ALL USING (auth.role() = 'service_role');
CREATE POLICY "service-role-full" ON free_tier_usage     FOR ALL USING (auth.role() = 'service_role');
CREATE POLICY "service-role-full" ON usage_records       FOR ALL USING (auth.role() = 'service_role');
CREATE POLICY "service-role-full" ON user_credits        FOR ALL USING (auth.role() = 'service_role');
CREATE POLICY "service-role-full" ON credit_transactions FOR ALL USING (auth.role() = 'service_role');

-- Auto-update updated_at on UPDATE
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER update_license_keys_updated_at  BEFORE UPDATE ON license_keys
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_user_credits_updated_at  BEFORE UPDATE ON user_credits
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Helper: reset rows whose billing period has ended. The API also auto-resets
-- on next access, but running this nightly catches dormant licences.
CREATE OR REPLACE FUNCTION reset_monthly_usage()
RETURNS void AS $$
BEGIN
    UPDATE license_keys
       SET requests_used = 0,
           current_period_start = NOW(),
           current_period_end = NOW() + INTERVAL '1 month'
     WHERE current_period_end < NOW()
       AND status = 'active';
END;
$$ LANGUAGE plpgsql;

-- Useful read-only views
CREATE OR REPLACE VIEW license_analytics AS
SELECT subscription_tier, status, COUNT(*) AS count,
       AVG(requests_used) AS avg_used,
       SUM(requests_used) AS total_used,
       SUM(requests_limit) AS total_limit
  FROM license_keys
 GROUP BY subscription_tier, status;

CREATE OR REPLACE VIEW usage_analytics AS
SELECT DATE(timestamp) AS date, provider,
       COUNT(*) AS request_count,
       SUM(tokens_used) AS total_tokens,
       SUM(cost_cents) AS total_cost_cents
  FROM usage_records
 GROUP BY DATE(timestamp), provider
 ORDER BY date DESC;
