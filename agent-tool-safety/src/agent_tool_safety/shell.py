"""Shell-command classifier — refines DANGEROUS for shell calls.

The naive policy ("shell_command is always dangerous") is correct but useless
in practice: `ls` and `rm -rf /` are both shell commands. This module adds a
**command-line level** check on top of the tool-level check, so:

    classify("ls -la")          # SAFE (whitelisted)
    classify("rm -rf /")        # DANGEROUS (matches risk indicator)
    classify("sudo systemctl …") # DANGEROUS (privileged)
    classify("brew install foo") # CAN_DAMAGE (modifies system)

You wire this in your shell-command tool implementation, before falling back
to the user prompt:

    cls = ShellCommandClassifier()
    level = cls.classify(cmd)
    if level is SafetyLevel.SAFE:
        run_directly()
    else:
        decision = await gate.check("shell_command", args={"command": cmd})
        ...
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import List, Optional, Set

from .classifier import SafetyLevel

# Read-only utilities: always SAFE regardless of args.
DEFAULT_SAFE_COMMANDS: Set[str] = {
    "ls", "pwd", "echo", "date", "whoami", "uname", "hostname",
    "cat", "head", "tail", "wc", "grep", "find", "which", "ps",
    "df", "du", "free", "top", "uptime", "id", "groups", "lsof",
    "netstat", "ss", "pstree", "file", "stat", "mount", "lsattr",
    "getfacl", "finger", "last", "history", "env", "printenv",
    "ping", "dig", "nslookup", "traceroute", "curl", "wget",
}

# Patterns that mark a command as DANGEROUS regardless of base command.
DEFAULT_DANGEROUS_PATTERNS: List[re.Pattern] = [
    re.compile(r"\brm\s+(-[rRf]+\b|.*-[rRf]+)"),  # rm -r, rm -rf
    re.compile(r"\bsudo\b"),
    re.compile(r"\bsu\s+-"),
    re.compile(r"\bchmod\s+777"),
    re.compile(r"\bdd\s+if=.*of=/dev/"),
    re.compile(r":\(\)\s*\{.*:\|:.*\}\s*;.*:"),  # fork bomb
    re.compile(r"\bmkfs\."),
    re.compile(r">\s*/dev/sd[a-z]"),
]

# Patterns that mark a command as CAN_DAMAGE.
DEFAULT_CAN_DAMAGE_PATTERNS: List[re.Pattern] = [
    re.compile(r"\b(apt|apt-get|yum|dnf|pacman|brew|pip|npm|cargo|gem)\s+(install|remove|upgrade|update)\b"),
    re.compile(r"\b(rm|mv|cp|chown|chmod|chgrp)\b(?!.*-[rRf])"),  # plain mv/cp/rm
    re.compile(r"\bsystemctl\s+(start|stop|restart|enable|disable)\b"),
    re.compile(r"\bservice\s+\S+\s+(start|stop|restart)\b"),
    re.compile(r"\b(mkdir|rmdir|touch)\b"),
    re.compile(r"[>|]\s*/etc/"),
    re.compile(r"\bgit\s+(push|reset\s+--hard|clean\s+-fd?)\b"),
]


@dataclass
class ShellCommandClassifier:
    """Configurable shell-command classifier.

    Pass empty sets/lists to opt out of defaults; pass extra ones to extend.
    """

    safe_commands: Set[str] = field(default_factory=lambda: set(DEFAULT_SAFE_COMMANDS))
    dangerous_patterns: List[re.Pattern] = field(default_factory=lambda: list(DEFAULT_DANGEROUS_PATTERNS))
    can_damage_patterns: List[re.Pattern] = field(default_factory=lambda: list(DEFAULT_CAN_DAMAGE_PATTERNS))

    def classify(self, command: str) -> SafetyLevel:
        if not command or not command.strip():
            return SafetyLevel.CAN_DAMAGE  # empty command is suspicious

        cmd = command.strip()

        # Dangerous patterns win, no matter the base command.
        for pat in self.dangerous_patterns:
            if pat.search(cmd):
                return SafetyLevel.DANGEROUS

        # Can-damage next.
        for pat in self.can_damage_patterns:
            if pat.search(cmd):
                return SafetyLevel.CAN_DAMAGE

        # Otherwise check the base command against the safe list.
        base = self._base_command(cmd)
        if base in self.safe_commands:
            return SafetyLevel.SAFE

        # Unknown command → ask (treat as CAN_DAMAGE).
        return SafetyLevel.CAN_DAMAGE

    def risk_indicators(self, command: str) -> List[str]:
        """Human-readable list of risk reasons for UI display."""
        reasons: List[str] = []
        c = command or ""
        if re.search(r"\bsudo\b", c):
            reasons.append("Requires admin privileges")
        if re.search(r"\brm\s+(-[rRf]+|.*-[rRf]+)", c):
            reasons.append("Recursive delete — can wipe directories")
        elif re.search(r"\b(rm|del|rmdir)\b", c):
            reasons.append("May delete files")
        if re.search(r"[>](?!>)", c):
            reasons.append("Writes to / overwrites files")
        if re.search(r"\|", c):
            reasons.append("Uses pipe operators")
        if re.search(r"\b(apt|apt-get|yum|dnf|brew|pip|npm)\b.*\b(install|remove|upgrade)\b", c):
            reasons.append("Installs / modifies software")
        if re.search(r"\bchmod\s+777\b", c):
            reasons.append("Grants world-writable permissions")
        return reasons

    @staticmethod
    def _base_command(command: str) -> Optional[str]:
        first = command.split()[0]
        # Strip path prefixes
        first = first.split("/")[-1]
        # Strip leading "./"
        return first[2:] if first.startswith("./") else first
