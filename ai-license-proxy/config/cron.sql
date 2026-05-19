-- Optional pg_cron setup for automatic monthly resets and cleanup.
-- Run after schema.sql. Requires pg_cron extension (preinstalled on Supabase).

CREATE EXTENSION IF NOT EXISTS pg_cron;

-- Nightly: reset any expired billing periods that the API hasn't lazy-reset yet.
SELECT cron.schedule(
    'reset-monthly-usage',
    '0 0 * * *',
    'SELECT reset_monthly_usage();'
);

-- Monthly: drop usage_records older than 12 months. Keep enough for trend
-- analysis, not so much that the table balloons.
SELECT cron.schedule(
    'cleanup-old-usage-records',
    '0 2 1 * *',
    'DELETE FROM usage_records WHERE timestamp < NOW() - INTERVAL ''12 months'';'
);

-- Inspect:
-- SELECT jobid, jobname, schedule, command, active FROM cron.job ORDER BY jobid;
