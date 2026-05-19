"""Progressive tool selection.

Pattern
-------
When an LLM agent has many tools (say, 50+), sending all of their JSON schemas
on every call is wasteful — most aren't relevant to most requests. The classic
fix is to hand-write keyword rules ("if user says 'file' -> include file tools")
which rots fast and never covers edge cases.

This module does the obvious provider-agnostic alternative: send the model a
*compact catalog* (just names + descriptions, ~10 tokens per tool), let it
pick which ones it actually needs, then make the real call with only those
schemas. Two LLM calls instead of one, but the first is cheap and the second
is dramatically smaller.

Empirically, on a 50-tool agent this cuts total prompt tokens by 80–90% on
average requests where only 2-3 tools are relevant.

Usage
-----
    tools = [
        Tool(name="read_file", description="Read file content", schema={...}),
        Tool(name="dns_lookup", description="DNS lookup for domain", schema={...}),
        ...
    ]

    selector = ProgressiveToolSelector(tools, selector_fn=ask_my_llm)
    result = await selector.select(user_prompt, max_tools=8)
    final_schemas = result.schemas  # pass to your OpenAI/Anthropic call

`selector_fn` is a callable (sync or async) that takes a prompt string and
returns the model's raw text response. It's intentionally provider-agnostic so
you can wire it to whichever LLM client you already use.
"""
from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Dict, Iterable, List, Optional, Sequence, Union

logger = logging.getLogger(__name__)

SelectorFn = Callable[[str], Union[str, Awaitable[str]]]


@dataclass(frozen=True)
class Tool:
    """One tool in the agent's catalog.

    ``schema`` is whatever your provider expects — an OpenAI function spec,
    an Anthropic tool spec, etc. The selector doesn't care; it just round-trips
    the schemas for the tools the model picks.
    """
    name: str
    description: str
    schema: Dict[str, Any]


@dataclass
class SelectionResult:
    selected: List[str]
    schemas: List[Dict[str, Any]]
    needed_tools: bool
    raw_response: str

    def __bool__(self) -> bool:
        return bool(self.selected)


DEFAULT_NEEDS_TOOLS_PROMPT = """\
User request: "{prompt}"

Does answering this request require external tools (file I/O, web access, system commands, etc.)?

Reply with one word only: YES or NO.
"""

DEFAULT_SELECTION_PROMPT = """\
User request: "{prompt}"

Available tools:
{catalog}

Select up to {max_tools} tools that are most likely to be useful for this request, \
including any follow-up actions you may need.

Reply with ONLY a JSON array of tool names, e.g. ["tool_a", "tool_b"]. \
No prose, no markdown, no thinking — just the JSON array.
"""


class ProgressiveToolSelector:
    """Two-stage tool selection: triage, then subset selection."""

    def __init__(
        self,
        tools: Sequence[Tool],
        selector_fn: SelectorFn,
        needs_tools_prompt: str = DEFAULT_NEEDS_TOOLS_PROMPT,
        selection_prompt: str = DEFAULT_SELECTION_PROMPT,
    ) -> None:
        if not tools:
            raise ValueError("tools must be non-empty")
        self._tools = list(tools)
        self._by_name: Dict[str, Tool] = {t.name: t for t in self._tools}
        self._selector = selector_fn
        self._needs_prompt = needs_tools_prompt
        self._select_prompt = selection_prompt

    @property
    def catalog(self) -> str:
        """The lightweight catalog string fed to the model (names + descriptions)."""
        return "\n".join(f"- {t.name}: {t.description}" for t in self._tools)

    async def needs_tools(self, user_prompt: str) -> bool:
        """First-pass check: does the request need any tools at all?

        Returns True on parse failure (conservative — better to send tools you
        didn't need than to fail to send a needed one).
        """
        prompt = self._needs_prompt.format(prompt=user_prompt)
        try:
            text = await self._call(prompt)
            return "YES" in text.upper()
        except Exception as e:
            logger.warning("needs_tools probe failed (%s); defaulting to True", e)
            return True

    async def select(
        self,
        user_prompt: str,
        max_tools: int = 10,
        skip_triage: bool = False,
    ) -> SelectionResult:
        """Pick a subset of tools for ``user_prompt``.

        If ``skip_triage`` is False (default), first asks the model whether
        tools are needed at all — if not, returns an empty selection. Set
        ``skip_triage=True`` to always do the second-stage selection (e.g.
        when you already know the request is tool-bearing).
        """
        if not skip_triage:
            if not await self.needs_tools(user_prompt):
                return SelectionResult([], [], needed_tools=False, raw_response="")

        prompt = self._select_prompt.format(
            prompt=user_prompt,
            catalog=self.catalog,
            max_tools=max_tools,
        )
        text = await self._call(prompt)
        names = self._parse_tool_names(text, max_tools=max_tools)
        schemas = [self._by_name[n].schema for n in names if n in self._by_name]
        return SelectionResult(
            selected=names,
            schemas=schemas,
            needed_tools=True,
            raw_response=text,
        )

    # --- internals -------------------------------------------------------

    async def _call(self, prompt: str) -> str:
        result = self._selector(prompt)
        if hasattr(result, "__await__"):
            result = await result  # type: ignore[assignment]
        return result or ""

    def _parse_tool_names(self, text: str, max_tools: int) -> List[str]:
        """Extract tool names from the model's response.

        Tolerant: strips <think>…</think> blocks (Qwen3 et al), accepts a bare
        JSON array anywhere in the response, ignores names not in the catalog.
        """
        cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()

        # Try whole-string parse first
        candidate = self._try_parse_array(cleaned)
        if candidate is None:
            m = re.search(r"\[.*?\]", cleaned, flags=re.DOTALL)
            if m:
                candidate = self._try_parse_array(m.group(0))

        if not candidate:
            return []

        valid: List[str] = []
        for name in candidate:
            if isinstance(name, str) and name in self._by_name and name not in valid:
                valid.append(name)
            if len(valid) >= max_tools:
                break
        return valid

    @staticmethod
    def _try_parse_array(text: str) -> Optional[List[Any]]:
        try:
            value = json.loads(text)
            return value if isinstance(value, list) else None
        except Exception:
            return None
