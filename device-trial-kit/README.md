# device-trial-kit

> Part of [ai-agent-patterns](../). Extracted from [byte-agent](https://github.com/sebastianaldrin/byte-agent) and [byteagent-desktop](https://github.com/sebastianaldrin/byte-agent-desktop).

Device fingerprinting and server-bound free-tier keys for desktop apps. Stops the reinstall-to-reset-trial loop without requiring signup.

This is not a security primitive. A determined attacker can spoof every factor it uses. The point is to raise abuse cost from zero effort to "buy new hardware or run a VM farm", which is enough to stop the casual abuse that breaks freemium economics.

## How it works

1. Client hashes MAC, hostname, OS, home directory and CPU info into a stable 16-character device id.
2. That id becomes a free-tier key: `FT-xxxxxxxx-xxxxxxxx`.
3. Server binds the key to the device on first request and tracks usage by key.

Reinstalling produces the same key. Same quota. A local trial state file at `~/.trial_kit/trial.json` (0600) blocks repeat activations before the request even reaches the server.

## Install

```bash
pip install device-trial-kit
```

## Client

```python
from device_trial_kit import DeviceFingerprinter, TrialManager

fp = DeviceFingerprinter()
device_id = fp.device_id()        # stable hex, 16 chars
key       = fp.free_tier_key()    # "FT-1234abcd-ef567890"

tm = TrialManager()
ok, msg, key = tm.activate()
if ok:
    save_key_for_user(key)        # send to your backend
```

## Server

`sql/schema.sql` is a Supabase / PostgreSQL schema with one row per free-tier key, a `current_month` for quota resets, and a view (`free_tier_abuse_candidates`) that flags any device that has produced more than one key (usually means someone is tampering with the local state file).

Your validation logic should:

1. Reject keys that don't match `FT-xxxxxxxx-xxxxxxxx`.
2. On first sight, INSERT into `free_tier_usage`.
3. On each request, increment `requests_used` and check the quota.
4. Daily or monthly, reset rows where `current_month` is stale.

## Customisation

```python
from pathlib import Path

fp = DeviceFingerprinter(
    fallback_path=Path.home() / ".myapp" / "device_id.txt",
    id_length=16,
    key_prefix="MYAPP",   # produces MYAPP-xxxxxxxx-xxxxxxxx
)
```

## Known limits

Mobile is out of scope. iOS and Android stable hardware ids work differently.

A fresh VM is a fresh device. If you need stronger abuse prevention, combine with email-on-purchase or invite-only.

In containers, hostname and home are usually constant across runs. Pin the fallback file to a host-mounted volume or accept that container users count as one device.

## License

MIT.
