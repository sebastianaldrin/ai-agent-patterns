"""
End-to-end example:
    1. Fingerprint this machine.
    2. Activate a free trial — generates a server-bindable key.
    3. Try to activate again — refused.
"""
from device_trial_kit import DeviceFingerprinter, TrialManager

fp = DeviceFingerprinter()
print("Device ID:      ", fp.device_id())
print("Free-tier key:  ", fp.free_tier_key())

tm = TrialManager()
print("Eligible:       ", tm.is_eligible())

ok, msg, key = tm.activate()
print(f"Activate #1 -> ok={ok} msg={msg!r} key={key}")

ok, msg, key = tm.activate()
print(f"Activate #2 -> ok={ok} msg={msg!r} key={key}")

# tm.clear()  # uncomment to reset for testing
