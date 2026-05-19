# Test server

A minimal Socket.IO server that speaks the bridge protocol. Lets you exercise the bridge end to end without writing your own server.

## Run it

```bash
cd examples
npm install
npm start
```

In a separate terminal, start the bridge from the repo root:

```bash
npm install     # if not already
npm start
```

The bridge connects, the server sends a heartbeat that pairs it to a fake `testuser`, and the bridge authenticates. You should see something like:

```
[server] bridge connected: abc123
[server] heartbeat response: user=testuser
[server] bridge authenticated: user=testuser, workspace=/home/you/agent-workspace, caps=filesystem,code_execution
>
```

## REPL commands

| Command | What it does |
|---|---|
| `r path/to/file` | read a file in the bridge's workspace |
| `w path content` | write a file |
| `l` or `l subdir` | list workspace or a subdirectory |
| `py print(1+1)` | run Python in the workspace |
| `js console.log(1+1)` | run Node |
| `sh ls -la` | run bash |
| `quit` | exit |

Results print as JSON.

## What this is not

A production server. There is no auth, no signature verification, no rate limiting, no per-user routing. It exists so you can see the bridge work without writing a server first. For a real product, model your server on the protocol documented in the repo root README.
