"""agent-tool-safety: 3-tier classification + permission gate for agent tool calls."""
from .classifier import SafetyLevel, ToolClassifier
from .preferences import Permission, PermissionPreferences, DEFAULT_PERMISSIONS
from .gate import Decision, PermissionGate
from .shell import ShellCommandClassifier

__all__ = [
    "SafetyLevel",
    "ToolClassifier",
    "Permission",
    "PermissionPreferences",
    "DEFAULT_PERMISSIONS",
    "Decision",
    "PermissionGate",
    "ShellCommandClassifier",
]
__version__ = "0.1.0"
