"""device-trial-kit: device fingerprinting + server-bound free-tier keys."""
from .device import DeviceFingerprinter
from .trial import TrialManager, TrialState

__all__ = ["DeviceFingerprinter", "TrialManager", "TrialState"]
__version__ = "0.1.0"
