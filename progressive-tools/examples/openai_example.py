"""
Progressive tool selection wired to the OpenAI SDK.

    pip install progressive-tools[openai]
    export OPENAI_API_KEY=...
    python examples/openai_example.py
"""
import asyncio
import os

from openai import OpenAI

from progressive_tools import ProgressiveToolSelector, Tool

client = OpenAI()
SELECTOR_MODEL = os.environ.get("SELECTOR_MODEL", "gpt-4o-mini")
WORKER_MODEL = os.environ.get("WORKER_MODEL", "gpt-4o-mini")


def ask_llm(prompt: str) -> str:
    """The cheap first-stage call used to pick tools."""
    r = client.chat.completions.create(
        model=SELECTOR_MODEL,
        messages=[
            {"role": "system", "content": "You output exactly what is requested. No prose."},
            {"role": "user", "content": prompt},
        ],
        max_tokens=200,
        temperature=0.1,
    )
    return r.choices[0].message.content or ""


# Demo catalog — name/description short, schema is the real OpenAI function spec
TOOLS = [
    Tool(
        name="read_file",
        description="Read content of a file at a given path",
        schema={
            "type": "function",
            "function": {
                "name": "read_file",
                "description": "Read content of a file at a given path",
                "parameters": {
                    "type": "object",
                    "properties": {"path": {"type": "string"}},
                    "required": ["path"],
                },
            },
        },
    ),
    Tool(
        name="dns_lookup",
        description="Look up DNS records for a domain",
        schema={
            "type": "function",
            "function": {
                "name": "dns_lookup",
                "description": "Look up DNS records for a domain",
                "parameters": {
                    "type": "object",
                    "properties": {"domain": {"type": "string"}},
                    "required": ["domain"],
                },
            },
        },
    ),
    Tool(
        name="web_search",
        description="Search the web for current information",
        schema={
            "type": "function",
            "function": {
                "name": "web_search",
                "description": "Search the web for current information",
                "parameters": {
                    "type": "object",
                    "properties": {"query": {"type": "string"}},
                    "required": ["query"],
                },
            },
        },
    ),
    Tool(
        name="port_scan",
        description="Scan open TCP ports on a host",
        schema={
            "type": "function",
            "function": {
                "name": "port_scan",
                "description": "Scan open TCP ports on a host",
                "parameters": {
                    "type": "object",
                    "properties": {"host": {"type": "string"}},
                    "required": ["host"],
                },
            },
        },
    ),
]


async def demo(user_prompt: str) -> None:
    selector = ProgressiveToolSelector(TOOLS, selector_fn=ask_llm)
    result = await selector.select(user_prompt, max_tools=3)

    print(f"\nPrompt: {user_prompt!r}")
    print(f"  needed_tools = {result.needed_tools}")
    print(f"  selected     = {result.selected}")

    if not result.schemas:
        return

    final = client.chat.completions.create(
        model=WORKER_MODEL,
        messages=[{"role": "user", "content": user_prompt}],
        tools=result.schemas,  # only the subset
    )
    msg = final.choices[0].message
    print(f"  model response: {msg.content or '[tool call]'}")


async def main() -> None:
    await demo("What does example.com resolve to?")
    await demo("Hi! How are you?")
    await demo("Read /etc/hostname and tell me what's in it")


if __name__ == "__main__":
    asyncio.run(main())
