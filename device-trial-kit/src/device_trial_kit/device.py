"""Cross-platform device fingerprinting.

Generates a stable per-device ID from multiple hardware/system factors so the
*same* user on the *same* machine gets the *same* ID across runs — but two
fresh installs on two different machines get different IDs. The point is to
make farming free trials annoying enough that bad actors give up.

This is **not** a security primitive. A determined attacker can spoof every
factor. It just raises the cost from "0 effort" to "buy hardware or run a VM
farm," which is enough for most freemium products.
"""
from __future__ import annotations

import hashlib
import logging
import platform
import secrets
import uuid
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)


class DeviceFingerprinter:
    """Generate a stable device ID via multi-factor hashing.

    Factors hashed together:
      1. MAC address (uuid.getnode())
      2. Machine hostname (platform.node())
      3. OS + architecture (platform.system() + platform.machine())
      4. User home directory path
      5. CPU info (platform-specific)

    Falls back to a random ID stored at ``fallback_path`` if fingerprinting
    fails for any reason (e.g. sandboxed environments).
    """

    def __init__(
        self,
        fallback_path: Optional[Path] = None,
        id_length: int = 16,
        key_prefix: str = "FT",
    ) -> None:
        self._fallback_path = fallback_path or (Path.home() / ".trial_kit" / "device_id.txt")
        self._id_length = id_length
        self._key_prefix = key_prefix

    def device_id(self) -> str:
        """Return a stable hex device ID (length ``id_length``, default 16)."""
        try:
            return self._multi_factor_id()
        except Exception as e:
            logger.warning("Multi-factor fingerprinting failed (%s); using stored random ID", e)
            return self._random_fallback_id()

    def free_tier_key(self) -> str:
        """Format: ``{prefix}-{first8}-{last8}`` from the device ID."""
        did = self.device_id()
        return f"{self._key_prefix}-{did[:8]}-{did[-8:]}"

    def details(self) -> dict:
        """Detailed breakdown for debugging — never log this in production."""
        return {
            "device_id": self.device_id(),
            "platform": platform.platform(),
            "system": platform.system(),
            "machine": platform.machine(),
            "processor": platform.processor(),
            "node": platform.node(),
            "mac_address": str(uuid.getnode()),
            "home_directory": str(Path.home()),
        }

    # --- internals -------------------------------------------------------

    def _multi_factor_id(self) -> str:
        factors = [
            f"mac:{self._safe(lambda: uuid.getnode())}",
            f"node:{self._safe(platform.node)}",
            f"os:{self._safe(lambda: f'{platform.system()}-{platform.machine()}')}",
            f"home:{self._safe(lambda: str(Path.home()))}",
        ]
        cpu = self._cpu_info()
        if cpu:
            factors.append(f"cpu:{cpu}")

        composite = "|".join(factors)
        digest = hashlib.sha256(composite.encode()).hexdigest()
        return digest[: self._id_length]

    @staticmethod
    def _safe(fn) -> str:
        try:
            return str(fn())
        except Exception:
            return "unknown"

    @staticmethod
    def _cpu_info() -> Optional[str]:
        system = platform.system().lower()
        try:
            if system == "linux":
                cpu_file = Path("/proc/cpuinfo")
                if cpu_file.exists():
                    for line in cpu_file.read_text().splitlines():
                        if "model name" in line.lower():
                            return line.split(":", 1)[1].strip()[:50]
            return (platform.processor() or "")[:50] or None
        except Exception:
            return None

    def _random_fallback_id(self) -> str:
        try:
            if self._fallback_path.exists():
                stored = self._fallback_path.read_text().strip()
                if len(stored) >= self._id_length:
                    return stored[: self._id_length]
            self._fallback_path.parent.mkdir(parents=True, exist_ok=True)
            new_id = secrets.token_hex(self._id_length)[: self._id_length]
            self._fallback_path.write_text(new_id)
            self._fallback_path.chmod(0o600)
            return new_id
        except Exception:
            # Ultimate fallback: ephemeral ID (not stable, but better than crashing)
            return secrets.token_hex(self._id_length)[: self._id_length]
