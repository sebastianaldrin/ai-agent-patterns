# agent-tool-safety

> Part of [ai-agent-patterns](../). Extracted from [byte-agent](https://github.com/sebastianaldrin/byte-agent) and [byteagent-desktop](https://github.com/sebastianaldrin/byte-agent-desktop).

A 3-tier safety classification and permission gate for LLM agent tool calls. UI agnostic.

Most coding agents (Claude Code, Cursor, Aider, Devin, the OpenAI CLI) end up with some version of this pattern. The library packages it once.

## The pattern

Every tool falls into one of three tiers:

* `SAFE`: read only, cannot modify the user's system.
* `CAN_DAMAGE`: writes files, downloads, runs network scans. Reversible damage.
* `DANGEROUS`: arbitrary command execution. Anything the user can do, the agent can do.

For each tier the user picks one of three modes:

|              | SAFE         | CAN_DAMAGE    | DANGEROUS    |
|--------------|--------------|---------------|--------------|
| always_allow | auto run     | auto run      | auto run     |
| ask          | prompt       | prompt        | prompt       |
| never_allow  | blocked      | blocked       | blocked      |

Recommended defaults:

| Tier         | Default mode  | Reason |
|--------------|---------------|--------|
| SAFE         | always_allow  | Read only, no point prompting. |
| CAN_DAMAGE   | ask           | Reversible, prompt once with an "always" option in the dialog. |
| DANGEROUS    | never_allow   | Force opt in through settings, not a permission prompt. One accidental "always allow" click on a dangerous tool gives the agent persistent shell access. |

That last row is the one most implementations get wrong. Dangerous tools should not be promptable. If the user wants shell access, they should have to enable it in a settings screen, not click through a dialog mid task.

## Install

```bash
pip install agent-tool-safety
```

## Usage

```python
from agent_tool_safety import (
    ToolClassifier, PermissionPreferences, PermissionGate, ShellCommandClassifier
)
from agent_tool_safety import SafetyLevel
from pathlib import Path

classifier = ToolClassifier(
    dangerous={"shell_command", "exec_python"},
    can_damage={"write_file", "wget_download", "vulnerability_scan"},
    # everything else defaults to SAFE
)
prefs = PermissionPreferences(path=Path.home() / ".myapp" / "perms.json")

def prompt_user(tool_name, args, level, label):
    # Show your own dialog, TUI, Slack approval, whatever.
    return show_dialog(f"{label.icon} {tool_name}({args})?")

gate = PermissionGate(classifier, prefs, prompt=prompt_user)

decision = await gate.check("write_file", args={"path": "/tmp/x"})
if decision.allowed:
    run_tool(...)
```

The gate has session memory. Once the user approves a specific tool name in `ask` mode, the same name auto approves for the rest of the session. This is what makes `ask` mode usable instead of nag-y.

## Shell command refinement

`shell_command` as a tool is broadly DANGEROUS, but `ls` and `rm -rf /` should not be treated the same. The shell classifier refines:

```python
shell = ShellCommandClassifier()
shell.classify("ls -la")                     # SafetyLevel.SAFE
shell.classify("brew install httpie")        # SafetyLevel.CAN_DAMAGE
shell.classify("rm -rf /tmp/foo")            # SafetyLevel.DANGEROUS
shell.classify("sudo systemctl restart x")   # SafetyLevel.DANGEROUS

shell.risk_indicators("sudo rm -rf /")
# ["Requires admin privileges", "Recursive delete, can wipe directories"]
```

Wire it into your shell tool before the gate:

```python
async def run_shell(cmd: str):
    level = shell.classify(cmd)
    if level is SafetyLevel.SAFE:
        return subprocess.run(...)
    decision = await gate.check("shell_command", {"command": cmd})
    ...
```

## Why UI agnostic

Most permission system libraries are coupled to a specific UI framework (Flet, Electron, Tk). This one accepts a callback. You wire it to a desktop dialog, a terminal prompt, a WebSocket to a frontend, a Slack approval, a CI gate that always denies, whatever fits.

## Audit logging

Every `Decision` carries `tool`, `level`, and `reason` (`always_allow`, `never_allow`, `session_allowed`, `user_approved`, `user_denied`, `prompt_error:...`). Pipe that into your logger and you have a complete trail of every tool call and how it was authorised.

## What it does not do

It does not sandbox. Once a tool runs, it runs with your process's full privileges. Pair this with OS level sandboxing (containers, AppArmor) if your threat model needs it.

It does not validate tool arguments. Approving `write_file` does not mean any path is fine, your tool implementation still owns path traversal checks.

## License

MIT.
