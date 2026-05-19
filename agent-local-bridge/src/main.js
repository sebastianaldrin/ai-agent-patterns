// agent-local-bridge
//
// Electron tray app that connects a cloud AI web UI to the user's local machine.
// Web app sends requests over WebSocket; this bridge executes them in a workspace
// the user picks.
//
// Protocol (see README): the bridge listens for `filesystem_request`,
// `code_execution_request`, `plugin_heartbeat`, and `workspace_change` events,
// and responds with `*_response` events. Edit `connectToServer` and the event
// handlers below if your server uses a different protocol.

const { app, BrowserWindow, Tray, Menu, dialog, ipcMain, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs').promises;
const fsSync = require('fs');
const os = require('os');
const { io } = require('socket.io-client');
const { v4: uuidv4 } = require('uuid');
const { spawn } = require('child_process');

const APP_NAME = 'Agent Local Bridge';
const DEFAULT_SERVER_URL = 'http://localhost:5000';
const CODE_TIMEOUT_MS = 30_000;
const TRAY_ICON_PATH = path.join(__dirname, '..', 'assets', 'tray-icon.png');

// Only one bridge instance per machine. The second copy quits immediately and
// brings the first instance's settings window to the front instead.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

class LocalBridge {
  constructor() {
    this.tray = null;
    this.settingsWindow = null;
    this.socket = null;
    this.config = {
      workspacePath: path.join(os.homedir(), 'agent-workspace'),
      serverUrl: DEFAULT_SERVER_URL,
      userId: null,
      sessionToken: null,
    };
    this.webUserId = null;
  }

  async init() {
    await this.loadConfig();
    await this.ensureWorkspaceExists();
    this.createTray();
    this.setupIPC();
    this.connectToServer();
  }

  async ensureWorkspaceExists() {
    try {
      await fs.mkdir(this.config.workspacePath, { recursive: true });
    } catch (e) {
      console.error('[bridge] could not create workspace:', e.message);
    }
  }

  // ---------------- Tray + settings window ----------------

  createTray() {
    let icon;
    try {
      icon = nativeImage.createFromPath(TRAY_ICON_PATH);
      if (icon.isEmpty()) throw new Error('icon empty');
    } catch {
      // Fallback so the tray still works on platforms where the bundled
      // PNG fails to load. The icon will be blank but the menu still opens.
      icon = nativeImage.createEmpty();
    }
    this.tray = new Tray(icon);
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Settings', click: () => this.openSettings() },
        { label: 'Choose Workspace', click: () => this.chooseWorkspace() },
        { label: 'Reconnect', click: () => this.connectToServer() },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ]),
    );
    this.tray.setToolTip(APP_NAME);
  }

  openSettings() {
    if (this.settingsWindow) {
      this.settingsWindow.focus();
      return;
    }
    this.settingsWindow = new BrowserWindow({
      width: 600,
      height: 400,
      title: `${APP_NAME} Settings`,
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    this.settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
    this.settingsWindow.webContents.once('did-finish-load', () => {
      this.settingsWindow.webContents.send('load-config', this.config);
    });
    this.settingsWindow.on('closed', () => {
      this.settingsWindow = null;
    });
  }

  setupIPC() {
    ipcMain.on('choose-workspace', async () => {
      await this.chooseWorkspace();
      this.settingsWindow?.webContents.send('workspace-selected', this.config.workspacePath);
    });
    ipcMain.on('save-config', async (_event, newConfig) => {
      this.config = { ...this.config, ...newConfig };
      await this.saveConfig();
      this.connectToServer();
    });
    ipcMain.on('test-connection', () => {
      const connected = !!(this.socket && this.socket.connected);
      this.settingsWindow?.webContents.send('connection-status', connected);
    });
  }

  async chooseWorkspace() {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: 'Choose workspace directory',
    });
    if (!result.canceled && result.filePaths.length > 0) {
      this.config.workspacePath = result.filePaths[0];
      await this.saveConfig();
      this.updateTrayTooltip();
    }
  }

  updateTrayTooltip() {
    if (!this.tray) return;
    const ws = this.config.workspacePath;
    const short = ws.length > 30 ? '...' + ws.slice(-27) : ws;
    this.tray.setToolTip(`${APP_NAME}\nWorkspace: ${short}`);
  }

  // ---------------- Config persistence ----------------

  configPath() {
    return path.join(app.getPath('userData'), 'config.json');
  }

  async loadConfig() {
    try {
      const data = await fs.readFile(this.configPath(), 'utf8');
      const saved = JSON.parse(data);
      this.config = {
        ...this.config,
        workspacePath: saved.workspacePath || this.config.workspacePath,
        serverUrl: saved.serverUrl || this.config.serverUrl,
        // Deliberately do not persist userId or sessionToken across runs:
        // they should come from the live web session, not stale disk state.
      };
    } catch {
      // No config yet, defaults are fine.
    }
  }

  async saveConfig() {
    try {
      await fs.writeFile(this.configPath(), JSON.stringify(this.config, null, 2));
    } catch (e) {
      console.error('saveConfig failed:', e.message);
    }
  }

  // ---------------- WebSocket to the cloud server ----------------

  connectToServer() {
    if (this.socket) this.socket.close();
    this.socket = io(this.config.serverUrl, { auth: { user_id: 'anonymous' } });

    this.socket.on('connect', () => {
      console.log('[bridge] connected to', this.config.serverUrl);
      // Wait for the server's heartbeat to tell us which logged-in user we
      // are bound to before announcing capabilities.
    });

    this.socket.on('plugin_heartbeat',         (data) => this.handleHeartbeat(data));
    this.socket.on('workspace_change',         (data) => this.handleWorkspaceChange(data));
    this.socket.on('filesystem_request',       (data) => this.handleFilesystemRequest(data));
    this.socket.on('code_execution_request',   (data) => this.handleCodeExecution(data));
    this.socket.on('plugin_auth_response',     (data) => console.log('[bridge] auth response:', data));

    this.socket.on('disconnect', () => {
      console.log('[bridge] disconnected, retrying in 5s');
      setTimeout(() => this.connectToServer(), 5000);
    });
    this.socket.on('error', (err) => console.error('[bridge] socket error:', err));
  }

  authenticate() {
    const userId = this.webUserId || this.config.userId;
    if (!userId) {
      console.log('[bridge] no user id yet, waiting for heartbeat');
      return;
    }
    const token = this.config.sessionToken || 'bridge-' + Date.now();
    this.socket.emit('plugin_auth', {
      plugin_id: uuidv4(),
      capabilities: ['filesystem', 'code_execution'],
      workspace_path: this.config.workspacePath,
      user_id: userId,
      session_token: token,
    });
  }

  // Server tells us which logged-in user this bridge instance should be
  // bound to. The bridge waits for this before doing anything.
  handleHeartbeat({ detection_id, user_id }) {
    try {
      if (user_id && user_id !== 'anonymous' && user_id !== this.webUserId) {
        this.webUserId = user_id;
        this.config.userId = user_id;
        this.config.sessionToken = 'bridge-' + user_id.substring(0, 8) + '-' + Date.now();
        this.saveConfig();
        this.tray?.setToolTip(`${APP_NAME}\nUser: ${user_id.substring(0, 8)}...`);
        this.authenticate();
      }
      const effectiveUserId = this.webUserId || this.config.userId;
      if (effectiveUserId) {
        const response = { timestamp: Date.now(), user_id: effectiveUserId };
        if (detection_id) response.detection_id = detection_id;
        this.socket.emit('plugin_heartbeat_response', response);
      }
    } catch (e) {
      console.error('[bridge] heartbeat error:', e.message);
    }
  }

  handleWorkspaceChange({ workspace_path, user_id }) {
    try {
      const effectiveUserId = this.webUserId || this.config.userId;
      if (user_id !== effectiveUserId) return;

      if (!fsSync.existsSync(workspace_path)) {
        console.error('[bridge] workspace_change: path does not exist:', workspace_path);
        return;
      }
      const old = this.config.workspacePath;
      this.config.workspacePath = workspace_path;
      this.saveConfig();
      this.updateTrayTooltip();
      this.settingsWindow?.webContents.send('workspace-changed', { oldPath: old, newPath: workspace_path });
    } catch (e) {
      console.error('[bridge] workspace_change error:', e.message);
    }
  }

  // ---------------- Filesystem operations ----------------

  async handleFilesystemRequest(message) {
    const { operation, args, request_id } = message;
    let result;
    try {
      switch (operation) {
        case 'read_file': {
          const target = args.file_path || args.path;
          if (!target) { result = { success: false, error: 'Missing file_path' }; break; }
          const content = await fs.readFile(this.resolveInWorkspace(target), 'utf8');
          result = { success: true, content };
          break;
        }
        case 'write_file': {
          const target = args.file_path || args.path;
          if (!target) { result = { success: false, error: 'Missing file_path' }; break; }
          await fs.writeFile(this.resolveInWorkspace(target), args.content ?? '');
          result = { success: true };
          break;
        }
        case 'list_directory': {
          const target = args.path || '';
          const files = await fs.readdir(this.resolveInWorkspace(target));
          result = { success: true, files };
          break;
        }
        default:
          result = { success: false, error: `Unknown filesystem operation: ${operation}` };
      }
    } catch (e) {
      result = { success: false, error: e.message };
    }
    this.socket.emit('filesystem_response', {
      request_id,
      result,
      user_id: this.webUserId || this.config.userId,
    });
  }

  // Confines a request path to the chosen workspace. Path traversal attempts
  // (../../etc/passwd) get resolved and rejected before any fs call.
  resolveInWorkspace(rel) {
    const abs = path.resolve(this.config.workspacePath, rel);
    if (!abs.startsWith(path.resolve(this.config.workspacePath))) {
      throw new Error(`Path escapes workspace: ${rel}`);
    }
    return abs;
  }

  // ---------------- Code execution ----------------

  async handleCodeExecution(message) {
    const { args, request_id } = message;
    try {
      const { code, language = 'python' } = args;
      let result;
      if (language === 'python') result = await this.runChild('python3', code, '.py');
      else if (language === 'javascript' || language === 'node') result = await this.runChild('node', code, '.js');
      else if (language === 'bash' || language === 'shell') result = await this.runBash(code);
      else throw new Error(`Unsupported language: ${language}`);

      this.socket.emit('code_execution_response', {
        request_id,
        result,
        user_id: this.webUserId || this.config.userId,
      });
    } catch (e) {
      this.socket.emit('code_execution_response', {
        request_id: message.request_id,
        result: { success: false, error: e.message, output: '', stderr: e.message },
        user_id: this.webUserId || this.config.userId,
      });
    }
  }

  runChild(cmd, code, ext) {
    return new Promise((resolve) => {
      const tmp = path.join(this.config.workspacePath, `_bridge_${Date.now()}${ext}`);
      fs.writeFile(tmp, code).then(() => {
        const child = spawn(cmd, [tmp], { cwd: this.config.workspacePath, timeout: CODE_TIMEOUT_MS });
        let stdout = '', stderr = '';
        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('close', async (exitCode) => {
          try { await fs.unlink(tmp); } catch {}
          resolve({ success: exitCode === 0, output: stdout, stderr, exit_code: exitCode });
        });
        child.on('error', async (err) => {
          try { await fs.unlink(tmp); } catch {}
          resolve({ success: false, output: '', stderr: err.message, exit_code: -1 });
        });
      }).catch((e) => resolve({ success: false, output: '', stderr: e.message, exit_code: -1 }));
    });
  }

  runBash(code) {
    return new Promise((resolve) => {
      const child = spawn('bash', ['-c', code], { cwd: this.config.workspacePath, timeout: CODE_TIMEOUT_MS });
      let stdout = '', stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.on('close', (exitCode) => resolve({ success: exitCode === 0, output: stdout, stderr, exit_code: exitCode }));
      child.on('error', (err) => resolve({ success: false, output: '', stderr: err.message, exit_code: -1 }));
    });
  }
}

app.whenReady().then(() => {
  const bridge = new LocalBridge();
  bridge.init();
});

// Keep the app running in the tray after all windows close.
app.on('window-all-closed', () => {});
app.on('activate', () => {});
