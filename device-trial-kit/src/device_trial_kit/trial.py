"""Local trial-state bookkeeping bound to a device fingerprint.

This module only persists *local* state — "did this device claim its free
trial yet?" — and produces a key your *server* should bind to the device on
first use. The server is the only authoritative source of truth for usage
counts; this kit just makes it expensive to keep getting fresh trials.

See ``sql/schema.sql`` for the recommended server-side schema.
"""
from __future__ import annotations

import json
import logging
import platform
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from typing import Optional, Tuple

from .device import DeviceFingerprinter

logger = logging.getLogger(__name__)


@dataclass
class TrialState:
    device_id: str
    trial_used: bool
    free_tier_key: Optional[str]
    started_at: Optional[str]
    platform_info: dict


class TrialManager:
    """Persist trial state at ``state_path`` (default ~/.trial_kit/trial.json).

    Workflow:

        tm = TrialManager()
        ok, msg, key = tm.activate()
        if ok:
            # send `key` to your server as the user's free-tier license

    The same device cannot activate again — ``has_used_trial()`` returns True.
    """

    def __init__(
        self,
        state_path: Optional[Path] = None,
        fingerprinter: Optional[DeviceFingerprinter] = None,
    ) -> None:
        self._fp = fingerprinter or DeviceFingerprinter()
        self._state_path = state_path or (Path.home() / ".trial_kit" / "trial.json")

    def has_used_trial(self) -> bool:
        state = self._load()
        if not state:
            return False
        return state.trial_used and state.device_id == self._fp.device_id()

    def is_eligible(self) -> Tuple[bool, str]:
        if self.has_used_trial():
            return False, "This device has already used the free trial"
        return True, "Free trial available"

    def activate(self) -> Tuple[bool, str, str]:
        """Mark the trial used for this device; return (ok, message, free_tier_key)."""
        if self.has_used_trial():
            return False, "This device has already used the free trial", ""

        key = self._fp.free_tier_key()
        state = TrialState(
            device_id=self._fp.device_id(),
            trial_used=True,
            free_tier_key=key,
            started_at=datetime.utcnow().isoformat() + "Z",
            platform_info={
                "system": platform.system(),
                "release": platform.release(),
                "machine": platform.machine(),
            },
        )
        if self._save(state):
            return True, "Trial activated", key
        return False, "Failed to persist trial state", ""

    def get_state(self) -> Optional[TrialState]:
        return self._load()

    def clear(self) -> bool:
        """For tests/debugging. Removes the local state file."""
        try:
            if self._state_path.exists():
                self._state_path.unlink()
            return True
        except Exception as e:
            logger.error("Failed to clear trial state: %s", e)
            return False

    # --- internals -------------------------------------------------------

    def _load(self) -> Optional[TrialState]:
        try:
            if not self._state_path.exists():
                return None
            data = json.loads(self._state_path.read_text())
            return TrialState(**data)
        except Exception as e:
            logger.warning("Could not load trial state: %s", e)
            return None

    def _save(self, state: TrialState) -> bool:
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            self._state_path.write_text(json.dumps(asdict(state), indent=2))
            self._state_path.chmod(0o600)
            return True
        except Exception as e:
            logger.error("Failed to save trial state: %s", e)
            return False
