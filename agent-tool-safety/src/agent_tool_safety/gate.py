"""PermissionGate — combine classifier + preferences + (optional) prompt.

UI-agnostic by design. The gate decides what to *do* (allow, deny, prompt);
your app supplies the prompt callback that actually shows the UI dialog or
prints to the terminal or sends a Slack approval — whatever fits.

    gate = PermissionGate(classifier, preferences, prompt=my_prompt_fn)
    decision = await gate.check("write_file", args={"path": "/tmp/x"})
    if decision.allowed:
        run_tool(...)
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Dict, Optional, Set, Union

from .classifier import SafetyLevel, ToolClassifier
from .preferences import Permission, PermissionPreferences

logger = logging.getLogger(__name__)


@dataclass
class Decision:
    allowed: bool
    level: SafetyLevel
    reason: str
    #: True if this decision came from the user (prompt) rather than the matrix.
    interactive: bool = False

    def __bool__(self) -> bool:
        return self.allowed


#: Prompt callback signature. Receives (tool_name, args, level, label).
#: Should return True to allow, False to deny. Sync or async.
PromptResult = Union[bool, Awaitable[bool]]
PromptFn = Callable[[str, Dict[str, Any], SafetyLevel, Any], PromptResult]


class PermissionGate:
    """The decision policy that wraps every tool call.

    Adds *session memory*: once the user approves a specific tool call (by
    tool name), the same tool name is auto-approved for the rest of the
    session. This is the small UX trick that makes "ask" mode usable.
    """

    def __init__(
        self,
        classifier: ToolClassifier,
        preferences: PermissionPreferences,
        prompt: Optional[PromptFn] = None,
    ) -> None:
        self._clf = classifier
        self._prefs = preferences
        self._prompt = prompt
        self._session_allowed: Set[str] = set()

    async def check(
        self,
        tool_name: str,
        args: Optional[Dict[str, Any]] = None,
    ) -> Decision:
        level = self._clf.level_of(tool_name)
        perm = self._prefs.get(level)

        if perm is Permission.ALWAYS_ALLOW:
            return Decision(True, level, "always_allow")
        if perm is Permission.NEVER_ALLOW:
            return Decision(False, level, "never_allow")
        # perm == ASK

        if tool_name in self._session_allowed:
            return Decision(True, level, "session_allowed")

        if self._prompt is None:
            # No prompt callback wired — fail closed.
            return Decision(False, level, "no_prompt_callback")

        try:
            result = self._prompt(tool_name, args or {}, level, self._clf.label(level))
            if hasattr(result, "__await__"):
                allowed = await result  # type: ignore[assignment]
            else:
                allowed = bool(result)
        except Exception as e:
            logger.error("Prompt callback raised %s; denying %s", e, tool_name)
            return Decision(False, level, f"prompt_error:{e}")

        if allowed:
            self._session_allowed.add(tool_name)
            return Decision(True, level, "user_approved", interactive=True)
        return Decision(False, level, "user_denied", interactive=True)

    def clear_session(self) -> None:
        """Drop session-approved tools — usually called on user logout/reset."""
        self._session_allowed.clear()

    def session_approved(self) -> Set[str]:
        return set(self._session_allowed)
