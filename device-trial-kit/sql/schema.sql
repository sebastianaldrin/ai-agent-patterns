-- Recommended server-side schema for binding free-tier keys to devices.
-- Tested on Supabase (PostgreSQL). Adapt as needed.

CREATE TABLE IF NOT EXISTS free_tier_usage (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    -- Key produced by DeviceFingerprinter.free_tier_key() — format FT-xxxxxxxx-xxxxxxxx
    free_tier_key VARCHAR(32) UNIQUE NOT NULL,
    -- Bare device ID, useful for spotting same-device multi-key attempts
    device_id VARCHAR(16) NOT NULL,
    requests_used INTEGER NOT NULL DEFAULT 0,
    -- Current billing month, e.g. "2026-05". Used to auto-reset usage.
    current_month VARCHAR(7) NOT NULL,
    first_used TIMESTAMPTZ DEFAULT NOW(),
    last_used TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_free_tier_usage_key ON free_tier_usage(free_tier_key);
CREATE INDEX IF NOT EXISTS idx_free_tier_usage_device ON free_tier_usage(device_id);
CREATE INDEX IF NOT EXISTS idx_free_tier_usage_month ON free_tier_usage(current_month);

-- RLS: only the service role (your backend) can read/write.
ALTER TABLE free_tier_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role full access" ON free_tier_usage
    FOR ALL USING (auth.role() = 'service_role');

-- Optional: alert query for abuse detection (one device, many keys).
-- If a single device_id appears under multiple free_tier_keys, someone is
-- almost certainly tampering with their local state file.
CREATE OR REPLACE VIEW free_tier_abuse_candidates AS
SELECT device_id, COUNT(DISTINCT free_tier_key) AS distinct_keys
FROM free_tier_usage
GROUP BY device_id
HAVING COUNT(DISTINCT free_tier_key) > 1;
