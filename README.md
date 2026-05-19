# ai-agent-patterns

Five reusable patterns from [byte-agent](https://github.com/sebastianaldrin/byte-agent) and [byteagent-desktop](https://github.com/sebastianaldrin/byte-agent-desktop), two iterations of an AI agent product shipped in 2025.

Each subfolder is independent. Use any subset.

| Folder | What it is |
|---|---|
| [agent-local-bridge](./agent-local-bridge) | Electron tray app that lets a cloud web AI read the user's files and execute tools on their machine. An opt-in routing layer for any AI product that already has tool calling: same model, same tools, but execution can land on the user's box instead of in a cloud sandbox when the bridge is connected. Backwards compatible. The alternative to shipping a CLI like Claude Code or Codex. Template, not a library. |
| [progressive-tools](./progressive-tools) | Lets a model pick which tools it needs from a catalog before the main call. Cuts prompt tokens by roughly 80 to 90 percent when only a few of many tools are relevant. Python, provider agnostic. |
| [agent-tool-safety](./agent-tool-safety) | Classifies tools as safe, can-damage or dangerous, then gates execution through a 3-by-3 permission matrix. Session memory, optional shell command refinement, UI agnostic. Python. |
| [device-trial-kit](./device-trial-kit) | Builds a stable device id from MAC, hostname, OS and CPU, then turns it into a server-bindable free-tier key. Stops the reinstall-to-reset-trial loop without forcing signup. Python plus an SQL schema. |
| [ai-license-proxy](./ai-license-proxy) | Vercel and Supabase proxy that sits in front of the LLM provider. Validates a license key, meters requests, handles paid and free tiers, overage credits, and webhook checkout (Gumroad or Stripe). TypeScript plus SQL. |

## How they fit together

`agent-local-bridge` is independent of the others. It is an opt-in execution backend for tool calls. A product that already routes `read_file` and friends through a cloud sandbox can add a routing check (if the user's bridge is connected, use it, else fall back to the sandbox) and ship local execution as a power-user feature without changing anything else. The user installs a tray app once and the AI's existing tools start landing on their machine instead of a sandbox.

The remaining four are a freemium AI app stack:

```
client uses progressive-tools, agent-tool-safety, device-trial-kit
       |
       v   X-License-Key header
       |
ai-license-proxy on Vercel
       |
       v
OpenAI, Anthropic, Together, etc.
       +
Supabase (Postgres)
```

Client cuts inference cost (progressive-tools), gates dangerous tool calls (agent-tool-safety), and gets a free-tier license on first run (device-trial-kit). The proxy validates the license, meters usage, and forwards to the model provider. Quota enforcement happens server side, so a patched client cannot fake usage.

## Status

| | Tests |
|---|---|
| agent-local-bridge | manual, syntax checked, end to end testable via examples/ |
| progressive-tools | mock based, passes |
| agent-tool-safety | 8 of 8 passing |
| device-trial-kit | smoke passes |
| ai-license-proxy | manual |

## License

MIT.
