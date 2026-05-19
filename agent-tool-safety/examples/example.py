"""
End-to-end example showing the 3-tier gate with a CLI-style prompt.
"""
import asyncio

from agent_tool_safety import (
    PermissionGate,
    PermissionPreferences,
    ShellCommandClassifier,
    ToolClassifier,
)


def cli_prompt(tool_name, args, level, label):
    print(f"\n{label.icon}  Agent wants to call: {tool_name}")
    print(f"    Args:    {args}")
    print(f"    Level:   {label.title}  ({label.user_impact})")
    answer = input("    Allow? [y/N] ").strip().lower()
    return answer == "y"


async def main() -> None:
    classifier = ToolClassifier(
        dangerous={"shell_command"},
        can_damage={"write_file", "wget_download", "vulnerability_scan"},
        # everything else defaults to SAFE
    )
    prefs = PermissionPreferences()  # in-memory; pass path=Path('~/.myapp/perms.json') to persist
    gate = PermissionGate(classifier, prefs, prompt=cli_prompt)

    for tool, args in [
        ("read_file",     {"path": "/etc/hostname"}),      # SAFE → auto
        ("write_file",    {"path": "/tmp/x.txt"}),          # CAN_DAMAGE → prompt
        ("write_file",    {"path": "/tmp/y.txt"}),          # session memory → auto
        ("shell_command", {"command": "rm -rf /"}),         # DANGEROUS → blocked (never_allow default)
    ]:
        d = await gate.check(tool, args)
        print(f"  → {tool:<14} = {'ALLOW' if d.allowed else 'DENY ':<5}  ({d.reason})")

    # Shell-level classification refines the broad DANGEROUS tier
    shell = ShellCommandClassifier()
    print()
    for cmd in ["ls -la", "brew install httpie", "rm -rf /tmp/foo", "sudo systemctl restart nginx"]:
        print(f"  {cmd!r:<40}  → {shell.classify(cmd).value:<11}  reasons={shell.risk_indicators(cmd)}")


if __name__ == "__main__":
    asyncio.run(main())
