"""Tool classification: SAFE / CAN_DAMAGE / DANGEROUS.

Three tiers, one job: tell the permission gate which bucket a tool falls in.
Unclassified tools default to SAFE — the matrix logic in preferences.py
turns that into the right behaviour even for tools the developer forgot to
classify.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Iterable, Mapping, Set


class SafetyLevel(str, Enum):
    """Three tiers cover essentially all agent tool calls.

    Avoid splitting further: every extra tier multiplies the permission UI
    by another dimension. Three is the sweet spot.
    """

    #: Read-only / observation. No side effects on the user's system.
    SAFE = "safe"

    #: Can write, modify, download, or trigger external alerts (e.g. port
    #: scans). Reversible damage; ask once and let users opt into "always."
    CAN_DAMAGE = "can_damage"

    #: Arbitrary command execution. Never allow by default — even one click
    #: of "always allow" here can wreck the user's machine. Require explicit
    #: opt-in via settings, not a permission prompt.
    DANGEROUS = "dangerous"


@dataclass(frozen=True)
class SafetyMeta:
    icon: str
    title: str
    description: str
    user_impact: str


# Sensible default labels — override per app for branding/translation.
DEFAULT_LABELS: Mapping[SafetyLevel, SafetyMeta] = {
    SafetyLevel.SAFE: SafetyMeta(
        icon="📖",
        title="Safe",
        description="Read-only operations",
        user_impact="Cannot modify your system",
    ),
    SafetyLevel.CAN_DAMAGE: SafetyMeta(
        icon="⚠️",
        title="System changes",
        description="Modifies files, network, or triggers external probes",
        user_impact="May change your system or alert external services",
    ),
    SafetyLevel.DANGEROUS: SafetyMeta(
        icon="🚨",
        title="Dangerous",
        description="Arbitrary command execution",
        user_impact="Can do anything you can do on this machine",
    ),
}


@dataclass
class ToolClassifier:
    """Maps tool names to safety levels.

    Pass in the tools you've audited; everything else falls back to ``default``
    (usually SAFE — by far the most common case in any tool inventory).

        clf = ToolClassifier(
            dangerous={"shell_command", "exec_python"},
            can_damage={"write_file", "wget_download", "vulnerability_scan"},
        )
        clf.level_of("read_file")        # SAFE
        clf.level_of("shell_command")    # DANGEROUS
    """

    dangerous: Set[str] = field(default_factory=set)
    can_damage: Set[str] = field(default_factory=set)
    safe: Set[str] = field(default_factory=set)
    default: SafetyLevel = SafetyLevel.SAFE
    labels: Mapping[SafetyLevel, SafetyMeta] = field(default_factory=lambda: dict(DEFAULT_LABELS))

    def __post_init__(self) -> None:
        # Normalise: any tool listed twice resolves to its most-restrictive level.
        self.can_damage = set(self.can_damage) - set(self.dangerous)
        self.safe = set(self.safe) - set(self.dangerous) - set(self.can_damage)

    def level_of(self, tool_name: str) -> SafetyLevel:
        if tool_name in self.dangerous:
            return SafetyLevel.DANGEROUS
        if tool_name in self.can_damage:
            return SafetyLevel.CAN_DAMAGE
        if tool_name in self.safe:
            return SafetyLevel.SAFE
        return self.default

    def label(self, level: SafetyLevel) -> SafetyMeta:
        return self.labels.get(level, DEFAULT_LABELS[level])

    def inventory(self, all_tool_names: Iterable[str]) -> dict:
        """Bucket counts for the given tool inventory.

        Useful for showing the user a one-line summary like
        ``"57 tools: 51 safe, 5 can-damage, 1 dangerous"``.
        """
        counts = {SafetyLevel.SAFE: 0, SafetyLevel.CAN_DAMAGE: 0, SafetyLevel.DANGEROUS: 0}
        for name in all_tool_names:
            counts[self.level_of(name)] += 1
        return {lvl.value: n for lvl, n in counts.items()}
