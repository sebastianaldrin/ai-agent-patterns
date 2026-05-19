"""Smoke tests for agent-tool-safety."""
import asyncio
from pathlib import Path
import tempfile

from agent_tool_safety import (
    PermissionGate,
    PermissionPreferences,
    Permission,
    SafetyLevel,
    ShellCommandClassifier,
    ToolClassifier,
)


def test_classifier_levels():
    c = ToolClassifier(dangerous={"shell"}, can_damage={"write"})
    assert c.level_of("shell") is SafetyLevel.DANGEROUS
    assert c.level_of("write") is SafetyLevel.CAN_DAMAGE
    assert c.level_of("read") is SafetyLevel.SAFE


def test_classifier_inventory():
    c = ToolClassifier(dangerous={"shell"}, can_damage={"write", "wget"})
    counts = c.inventory(["shell", "write", "wget", "read", "list"])
    assert counts == {"safe": 2, "can_damage": 2, "dangerous": 1}


def test_default_preferences():
    p = PermissionPreferences()
    assert p.get(SafetyLevel.SAFE) is Permission.ALWAYS_ALLOW
    assert p.get(SafetyLevel.CAN_DAMAGE) is Permission.ASK
    assert p.get(SafetyLevel.DANGEROUS) is Permission.NEVER_ALLOW


def test_preferences_persist(tmp_path: Path):
    f = tmp_path / "perms.json"
    p1 = PermissionPreferences(path=f)
    p1.set(SafetyLevel.CAN_DAMAGE, Permission.ALWAYS_ALLOW)
    p2 = PermissionPreferences(path=f)
    assert p2.get(SafetyLevel.CAN_DAMAGE) is Permission.ALWAYS_ALLOW


def test_gate_default_matrix():
    clf = ToolClassifier(dangerous={"shell"}, can_damage={"write"})
    prefs = PermissionPreferences()  # defaults
    gate = PermissionGate(clf, prefs)  # no prompt
    loop = asyncio.new_event_loop()

    safe_d = loop.run_until_complete(gate.check("read"))
    assert safe_d.allowed and safe_d.reason == "always_allow"

    dangerous_d = loop.run_until_complete(gate.check("shell"))
    assert not dangerous_d.allowed and dangerous_d.reason == "never_allow"

    write_d = loop.run_until_complete(gate.check("write"))
    # ask + no prompt → deny
    assert not write_d.allowed and write_d.reason == "no_prompt_callback"


def test_gate_session_memory():
    clf = ToolClassifier(can_damage={"write"})
    prefs = PermissionPreferences()
    answers = iter([True])  # only one approval — second call must use session memory
    def prompt(_n, _a, _l, _lbl):
        return next(answers)
    gate = PermissionGate(clf, prefs, prompt=prompt)
    loop = asyncio.new_event_loop()

    d1 = loop.run_until_complete(gate.check("write"))
    assert d1.allowed and d1.interactive
    d2 = loop.run_until_complete(gate.check("write"))
    assert d2.allowed and d2.reason == "session_allowed"


def test_shell_classifier():
    s = ShellCommandClassifier()
    assert s.classify("ls -la") is SafetyLevel.SAFE
    assert s.classify("rm -rf /tmp/x") is SafetyLevel.DANGEROUS
    assert s.classify("sudo systemctl restart nginx") is SafetyLevel.DANGEROUS
    assert s.classify("brew install foo") is SafetyLevel.CAN_DAMAGE
    assert s.classify("mv a.txt b.txt") is SafetyLevel.CAN_DAMAGE
    # Unknown commands default to CAN_DAMAGE
    assert s.classify("some_unknown_tool foo") is SafetyLevel.CAN_DAMAGE


def test_shell_risk_indicators():
    s = ShellCommandClassifier()
    r = s.risk_indicators("sudo rm -rf /tmp/foo | tee log")
    assert any("admin" in x.lower() for x in r)
    assert any("delete" in x.lower() for x in r)
    assert any("pipe" in x.lower() for x in r)
