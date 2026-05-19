# agent-local-bridge

> Part of [ai-agent-patterns](../). Extracted from [byte-agent](https://github.com/sebastianaldrin/byte-agent) and [byteagent-desktop](https://github.com/sebastianaldrin/byte-agent-desktop).

Picture ChatGPT's web UI, except it can read your files and execute its tools on your actual machine. The user installs a small tray app once. After that, your product is a normal web app they use in their browser. No terminal, no CLI install, no flags to learn.

The bridge is an opt-in execution backend for tool calls. A product whose server already has `read_file`, `write_file`, `run_code` or similar tools running in a container or cloud sandbox can add the bridge as an additional backend for those same tools. When the user has the bridge connected, tool calls route to their machine. When they don't, the existing sandbox path runs. Same model, same tools, same UI.

The server-side integration is essentially:

```python
if user_has_bridge_connected(user_id) and tool in bridge_capabilities:
    return route_to_bridge(tool, args, user_id)
return existing_sandbox_path(tool, args)
```

Roughly 50 lines of server glue plus the 300-line tray app in this folder.

The bridge is a template, not a library. Fork it, change the WebSocket protocol to match your server, ship it as your product's companion app.

## What this gets you

```
your cloud web UI  <--WebSocket-->  this bridge (tray app on user's machine)  -->  user's files + python/node/bash
```

The server never touches the user's filesystem. The bridge connects to the server when started, authenticates against the logged in web user, and waits for `filesystem_request` or `code_execution_request` events.

Built ops:
* `read_file`, `write_file`, `list_directory` confined to a workspace directory the user picks.
* Code execution for Python, JavaScript (Node), and Bash. Each run goes to a temp file in the workspace, has a 30 second timeout, and is cleaned up after.
* Path traversal protection: a request for `../../etc/passwd` resolves outside the workspace and gets rejected before any fs call.
* Cross platform: Electron tray app on Mac, Windows, Linux.

## Why use this shape

Compared to a CLI (Claude Code, Codex, Aider):
* Works for users who do not live in a terminal. Most don't.
* The UI is a web app, so it runs on phone, tablet, laptop, work computer.
* You can ship UI updates without users updating anything locally. Only the bridge versions on their machine.

Compared to a native desktop app (Cursor, Claude Desktop):
* Same cross-device UI story. Sign in anywhere, the bridge follows you home.
* You do not have to maintain a full Electron or Tauri app per platform. The bridge stays small and stable, your product moves fast on the web side.

Compared to a cloud sandbox (v0, Replit Agent):
* AI operates on the user's real files, not an upload.
* Server never stores or sees user files. Lower hosting cost and a cleaner security story.

Where it does not fit:
* If your users hate installing anything at all, do a cloud sandbox.
* If you already ship a full native app, the web side is dead weight.
* If you only need read access to one specific thing (e.g. a GitHub repo), an OAuth integration is simpler.

## Protocol

Edit `src/main.js`. The bridge expects a Socket.IO server speaking these events:

| Direction | Event | Payload |
|---|---|---|
| server to bridge | `plugin_heartbeat` | `{ detection_id?, user_id }` tells the bridge which logged in user it should bind to |
| bridge to server | `plugin_heartbeat_response` | `{ timestamp, user_id, detection_id? }` |
| bridge to server | `plugin_auth` | `{ plugin_id, capabilities, workspace_path, user_id, session_token }` |
| server to bridge | `plugin_auth_response` | up to you |
| server to bridge | `workspace_change` | `{ workspace_path, user_id }` lets the web UI set the workspace remotely |
| server to bridge | `filesystem_request` | `{ operation, args, request_id }` |
| bridge to server | `filesystem_response` | `{ request_id, result, user_id }` |
| server to bridge | `code_execution_request` | `{ args: { code, language }, request_id }` |
| bridge to server | `code_execution_response` | `{ request_id, result, user_id }` |

Swap any of these names for whatever your server already speaks. The transport (Socket.IO) is replaceable too. Raw WebSocket, SSE, or HTTP long poll all work for this shape.

## How user binding works

The bridge starts as "anonymous". The web server is expected to send a `plugin_heartbeat` with the logged in user's id once it sees both a web session and a connected bridge (a `detection_id` round trip is one easy way to pair them). The bridge stores that user id, generates a session token, and authenticates. From then on, the server should drop any request whose `user_id` does not match the bridge it is talking to.

This is what makes the same server safe to talk to multiple bridges on multiple machines, including the same user running it on a laptop and a desktop. Each bridge only handles requests for its own user.

## Install and run

```bash
git clone <your repo>
cd agent-local-bridge
npm install
npm start
```

The first run pops a tray icon. Right click, "Choose Workspace", pick a folder. Open Settings to set the server URL. Then sign into your web app and the bridge should pair with that session via heartbeat.

To see it work without writing a server first, there is a minimal Socket.IO test server in [examples/](./examples/). Run it in one terminal, run the bridge in another, and exercise the protocol from a REPL prompt.

## Build distributables

```bash
npm run build:mac       # .dmg
npm run build:win       # .exe installer (NSIS)
npm run build:linux     # .AppImage and .deb
```

Edit `package.json` `build.appId` and `build.productName` first.

## Security notes

The bridge has the same filesystem privileges as the user running it. A compromised server can ask the bridge to do anything the user can do, within the chosen workspace and within the supported languages. Treat it accordingly:

* Use TLS in production (`wss://` not `ws://`).
* Authenticate the WebSocket connection with a token bound to the logged in web user, not a static secret.
* On the server, reject any request whose `user_id` does not match the authenticated bridge.
* Consider dropping `code_execution_request` entirely if your product does not need it. Most do not.
* The 30 second code timeout stops accidental hangs, not a determined attacker. If you need stronger isolation, run code in a container instead of directly on the user's box.

## Status and contributing

This is a working prototype lifted from a real product, not production hardened. The obvious places it needs work:

* **Auth and session model.** Heartbeat-based user binding is the simplest version that works for one device. Multi-device handling, session expiry mid request, replay protection, and signature verification on the WebSocket connection all need attention before this is safe at scale.
* **Transport.** Only Socket.IO is wired up. Raw WebSocket, SSE, or HTTP long poll would be reasonable alternatives and would help adopters who do not already run Socket.IO on their server.
* **Tests.** None automated on the Electron side. The example server in `examples/` covers manual end to end testing. An automated harness that fires the four event types and asserts the bridge's responses would be welcome.
* **Cross platform builds.** Linux is tested, Mac and Windows builds exist in `package.json` but have not been exercised. AppImage signing, macOS notarisation, Windows code signing are all open.
* **Workspace boundary.** Path traversal is checked, but symlinks that point outside the workspace are not. An adopter who cares should add a resolved-path stat check.
* **Languages.** Python, Node, and Bash are the defaults. Adding more (Go, Ruby, deno) is a small change in `runChild` and the language switch.
* **Concurrency.** Each tool call spawns its own child process. There is no queue, no per-user concurrency limit, no resource caps beyond the 30 second timeout.

PRs along any of these axes welcome. If you fork this for a real product, opening an issue with how you adapted the protocol or auth model would help the next person.

## License

MIT.
