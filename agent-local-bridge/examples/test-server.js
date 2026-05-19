// Minimal Socket.IO server that speaks the bridge protocol.
// Lets you test the bridge end to end without writing your own server.
//
// Usage:
//     cd examples && npm install socket.io
//     node test-server.js
//
// Then start the bridge in another terminal: npm start (from the repo root).
// The bridge will connect, the server will send a heartbeat pairing it to
// a fake user 'testuser', and the bridge will authenticate.
//
// At the REPL prompt:
//     r notes.md            read a file in the bridge's workspace
//     w notes.md hello      write a file
//     l                     list workspace root
//     py print(1+1)         run python
//     js console.log(1+1)   run node
//     sh ls -la             run bash
//     quit                  exit
//
// Responses print on stdout.

const http = require('http');
const { Server } = require('socket.io');
const readline = require('readline');
const { randomUUID } = require('crypto');

const PORT = 5000;
const FAKE_USER_ID = 'testuser';

const server = http.createServer();
const io = new Server(server, { cors: { origin: '*' } });

let bridge = null;
const pending = new Map(); // request_id -> resolve fn

io.on('connection', (socket) => {
  console.log(`[server] bridge connected: ${socket.id}`);
  bridge = socket;

  // Tell the bridge which web user it should bind to.
  setTimeout(() => {
    socket.emit('plugin_heartbeat', { detection_id: randomUUID(), user_id: FAKE_USER_ID });
  }, 500);

  socket.on('plugin_heartbeat_response', (data) => {
    console.log(`[server] heartbeat response: user=${data.user_id}`);
  });

  socket.on('plugin_auth', (data) => {
    console.log(`[server] bridge authenticated: user=${data.user_id}, workspace=${data.workspace_path}, caps=${data.capabilities}`);
    socket.emit('plugin_auth_response', { success: true });
  });

  socket.on('filesystem_response', (data) => {
    const resolver = pending.get(data.request_id);
    if (resolver) {
      pending.delete(data.request_id);
      resolver(data.result);
    }
  });

  socket.on('code_execution_response', (data) => {
    const resolver = pending.get(data.request_id);
    if (resolver) {
      pending.delete(data.request_id);
      resolver(data.result);
    }
  });

  socket.on('disconnect', () => {
    console.log('[server] bridge disconnected');
    bridge = null;
  });
});

function send(event, payload) {
  if (!bridge) {
    console.log('[server] no bridge connected, start the bridge first');
    return Promise.resolve(null);
  }
  const request_id = randomUUID();
  return new Promise((resolve) => {
    pending.set(request_id, resolve);
    bridge.emit(event, { ...payload, request_id });
    setTimeout(() => {
      if (pending.has(request_id)) {
        pending.delete(request_id);
        resolve({ success: false, error: 'timeout' });
      }
    }, 35_000);
  });
}

server.listen(PORT, () => {
  console.log(`[server] listening on ws://localhost:${PORT}`);
  console.log("[server] waiting for bridge to connect. type 'quit' to exit.\n");

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  rl.prompt();

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (trimmed === 'quit' || trimmed === 'exit') { process.exit(0); }
    if (trimmed === '') { rl.prompt(); return; }

    const [cmd, ...rest] = trimmed.split(' ');
    let result = null;

    if (cmd === 'r') {
      result = await send('filesystem_request', { operation: 'read_file', args: { path: rest[0] || '' } });
    } else if (cmd === 'w') {
      const [target, ...content] = rest;
      result = await send('filesystem_request', { operation: 'write_file', args: { path: target, content: content.join(' ') } });
    } else if (cmd === 'l') {
      result = await send('filesystem_request', { operation: 'list_directory', args: { path: rest.join(' ') } });
    } else if (cmd === 'py') {
      result = await send('code_execution_request', { args: { code: rest.join(' '), language: 'python' } });
    } else if (cmd === 'js') {
      result = await send('code_execution_request', { args: { code: rest.join(' '), language: 'javascript' } });
    } else if (cmd === 'sh') {
      result = await send('code_execution_request', { args: { code: rest.join(' '), language: 'bash' } });
    } else {
      console.log("[server] unknown command. try: r, w, l, py, js, sh, quit");
    }

    if (result !== null) console.log('[server] result:', JSON.stringify(result, null, 2));
    rl.prompt();
  });
});
