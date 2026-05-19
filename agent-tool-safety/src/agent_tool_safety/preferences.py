"""User permission preferences — the 3 × 3 matrix.

For each safety tier, the user picks one of three modes. The full matrix:

                    SAFE         CAN_DAMAGE      DANGEROUS
    always_allow    auto-run     auto-run        auto-run (rare; opt-in)
    ask             prompt       prompt          prompt
    never_allow     blocked      blocked         blocked  ← DEFAULT

Recommended defaults (encoded in DEFAULT_PERMISSIONS):

    SAFE        → always_allow   (read-only, no prompts needed)
    CAN_DAMAGE  → ask            (reversible, prompt once with "always" option)
    DANGEROUS   → never_allow    (opt-in via settings, not a permission prompt)

This matters: a single accidental "always allow" click on a dangerous tool
gives the agent persistent shell access. Forcing dangerous tools through
*settings* (not prompts) raises the friction enough that users won't enable
it by reflex.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Dict, Mapping, Optional

from .classifier import SafetyLevel

logger = logging.getLogger(__name__)


class Permission(str, Enum):
    ALWAYS_ALLOW = "always_allow"
    ASK = "ask"
    NEVER_ALLOW = "never_allow"


DEFAULT_PERMISSIONS: Dict[SafetyLevel, Permission] = {
    SafetyLevel.SAFE: Permission.ALWAYS_ALLOW,
    SafetyLevel.CAN_DAMAGE: Permission.ASK,
    SafetyLevel.DANGEROUS: Permission.NEVER_ALLOW,
}


@dataclass
class PermissionPreferences:
    """Persist user choices to a JSON file (0600 perms).

    Pass ``path=None`` for an in-memory-only instance — useful for tests or
    for apps that store preferences elsewhere (e.g. their own DB).
    """

    path: Optional[Path] = None
    permissions: Dict[SafetyLevel, Permission] = None  # type: ignore[assignment]

    def __post_init__(self) -> None:
        if self.permissions is None:
            self.permissions = dict(DEFAULT_PERMISSIONS)
        if self.path is not None:
            self._load()

    def get(self, level: SafetyLevel) -> Permission:
        return self.permissions.get(level, DEFAULT_PERMISSIONS[level])

    def set(self, level: SafetyLevel, permission: Permission) -> None:
        self.permissions[level] = permission
        self._save()

    def reset(self) -> None:
        self.permissions = dict(DEFAULT_PERMISSIONS)
        self._save()

    def snapshot(self) -> Mapping[str, str]:
        """For UIs / audit logs."""
        return {lvl.value: perm.value for lvl, perm in self.permissions.items()}

    # --- persistence ---------------------------------------------------

    def _load(self) -> None:
        try:
            if self.path and self.path.exists():
                raw = json.loads(self.path.read_text())
                merged = dict(DEFAULT_PERMISSIONS)
                for k, v in raw.items():
                    try:
                        merged[SafetyLevel(k)] = Permission(v)
                    except ValueError:
                        # Skip unknown keys/values — never crash on bad file.
                        continue
                self.permissions = merged
        except Exception as e:
            logger.warning("Could not load preferences from %s: %s", self.path, e)

    def _save(self) -> None:
        if self.path is None:
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            data = {lvl.value: perm.value for lvl, perm in self.permissions.items()}
            self.path.write_text(json.dumps(data, indent=2))
            self.path.chmod(0o600)
        except Exception as e:
            logger.error("Could not save preferences to %s: %s", self.path, e)
