# progressive-tools

> Part of [ai-agent-patterns](../). Extracted from [byte-agent](https://github.com/sebastianaldrin/byte-agent) and [byteagent-desktop](https://github.com/sebastianaldrin/byte-agent-desktop).

Pick a relevant subset of an agent's tool catalog with the LLM itself, then make the real call with only those tool schemas. Provider agnostic.

When an agent has 30 or 50 or 80 tools, sending every schema on every request burns prompt tokens on tools the model is not going to use. This library adds a cheap preselection call: a one-line-per-tool catalog goes in, a JSON array of names comes back, and the real call carries only the chosen schemas.

In practice this cuts prompt tokens by roughly 80 to 90 percent on requests where only a few tools are relevant, which is most of them.

## Install

```bash
pip install progressive-tools
```

## Usage

```python
from openai import OpenAI
from progressive_tools import ProgressiveToolSelector, Tool

client = OpenAI()

def ask_llm(prompt: str) -> str:
    return client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": prompt}],
    ).choices[0].message.content or ""

tools = [
    Tool(name="read_file",  description="Read a file",    schema={...}),
    Tool(name="dns_lookup", description="DNS lookup",     schema={...}),
    # ...
]

selector = ProgressiveToolSelector(tools, selector_fn=ask_llm)
result = await selector.select("What does example.com resolve to?", max_tools=5)

# result.selected = ["dns_lookup"]
# result.schemas  = [the dns_lookup schema only]

final = client.chat.completions.create(
    model="gpt-4o",
    messages=[{"role": "user", "content": prompt}],
    tools=result.schemas,
)
```

`selector_fn` can be sync or async. It receives a prompt string and returns the model's text. The library does not import any provider SDK, so you can wire it to OpenAI, Anthropic, Together, Groq, a local server, or anything else.

## API

`Tool(name, description, schema)`. `schema` is opaque, it gets round-tripped to whatever you pass in.

`ProgressiveToolSelector(tools, selector_fn, ...)`:

* `await needs_tools(prompt)` returns a bool. Triage call. Returns True on parse failure.
* `await select(prompt, max_tools=10, skip_triage=False)` returns a `SelectionResult`.

`SelectionResult`:

* `.selected` is a list of tool names the model picked.
* `.schemas` is the list of those tools' schemas, ready to pass to your chat completion.
* `.needed_tools` is whether the triage step said yes.
* `.raw_response` is the model's raw output (for debugging).

## Tolerance

The parser handles `<think>...</think>` blocks (Qwen3, R1, and similar), JSON arrays buried in prose, unknown tool names (dropped silently), and enforces `max_tools` if the model returns more than that.

## When not to use it

For five or fewer tools the extra call is not worth it. If every request needs the same tools, just send them all. For sub second interactive latency the extra round trip will be noticeable, in which case cache selections by prompt similarity.

## License

MIT.
