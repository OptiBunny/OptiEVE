import { app, BrowserWindow, dialog, Menu, protocol, safeStorage, screen, session, shell } from 'electron';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import journal from '../drizzle/meta/_journal.json';
import { openDatabase } from './database.mjs';
import { configureStorage, loadProfile } from './profile.mjs';
import { createService, localOrigin } from './service.mjs';
import { website } from './runtime.mjs';

const sql = import.meta.glob('../drizzle/*.sql', { query: '?raw', eager: true, import: 'default' });
const migrations = journal.entries.map(({tag}) => ({
  name: tag, sql: sql['../drizzle/' + tag + '.sql']?.replaceAll('\r\n', '\n'),
}));
// Read the three bundled files once per launch. Keep navigation on that
// one snapshot even if program files on disk change while the app runs.
function loadDashboard() {
  const hashes = import.meta.uiDigests;
  function read(name) {
    const bytes = readFileSync(join(import.meta.dirname, 'ui', name));
    if (!bytes.length || createHash('sha256').update(bytes).digest('hex') !== hashes[name]) {
      throw new Error('Dashboard files do not match this build.');
    }
    return bytes;
  }
  const page = [read('index.html').toString('utf8'), 'text/html'];
  return new Map([
    ['/', page], ['/demo', page],
    ['/style.css', [read('style.css'), 'text/css']],
    ['/renderer.js', [read('renderer.js'), 'text/javascript']],
  ]);
}
const links = new Set([website, 'https://developers.eveonline.com/applications', 'https://developers.eveonline.com/authorized-apps']);
const policy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", "connect-src 'self'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
].join('; ');

function openLink(url) {
  if (links.has(url)) void shell.openExternal(url).catch(() => {
    dialog.showErrorBox('OptiEVE Desktop', 'Could not open the link in your default browser.');
  });
}

// Without a native application menu, Chromium needs the usual Windows
// shortcuts forwarded explicitly. Zoom belongs only to the current session.
function bindZoom(contents) {
  const steps = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.meta || input.isComposing) return;
    const current = Math.round(contents.getZoomFactor() * 100);
    let target;
    if (input.key === '+' || input.key === '=') target = steps.find(step => step > current) ?? 200;
    else if (input.key === '-') target = steps.findLast(step => step < current) ?? 50;
    else if (input.key === '0') target = 100;
    else return;
    event.preventDefault();
    contents.setZoomFactor(target / 100);
  });
}

async function start() {
  if (process.platform !== 'win32') throw new Error('Windows is required.');
  let assets;
  try { assets = loadDashboard(); }
  catch {
    dialog.showErrorBox('OptiEVE Desktop', 'The dashboard files are missing or do not match this build. Verify the download and extract the entire portable ZIP into a new folder. Keep the existing data folder intact.');
    app.quit();
    return;
  }
  const { database, tokenKey, binding } = await loadProfile(app.getPath('userData'), safeStorage);
  const capability = randomBytes(32).toString('base64url');
  const local = session.fromPartition('dashboard', {cache: false});
  local.setPermissionCheckHandler(() => false);
  local.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  local.on('will-download', event => event.preventDefault());
  local.webRequest.onBeforeRequest((details, respond) => respond({cancel: !details.url.startsWith(localOrigin + '/')}));
  // At high Windows scaling the usable display can be shorter than our
  // usual minimum. Keep the bottom of the dashboard reachable.
  const { width, height } = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    title: 'OptiEVE Desktop',
    width: Math.min(1240, width), height: Math.min(860, height),
    minWidth: Math.min(480, width), minHeight: Math.min(480, height),
    backgroundColor: '#0b1119', show: false,
    webPreferences: {
      session: local, sandbox: true, contextIsolation: true, nodeIntegration: false,
      devTools: false, spellcheck: false, webviewTag: false, webSecurity: true,
    },
  });
  const service = createService({
    database: openDatabase(database, migrations, binding), tokenKey, capability, browser: url => shell.openExternal(url),
    navigate(path) {
      if (win.isDestroyed()) return;
      void win.loadURL(localOrigin + path).then(() => win.focus()).catch(() => {});
    },
  });
  // Stop open-view reads even when process shutdown is delayed.
  win.once('closed', () => service.close());
  app.once('will-quit', () => service.close());
  local.protocol.handle('optieve', async request => {
    try {
      const url = new URL(request.url);
      const asset = assets.get(url.pathname);
      if (asset && request.method === 'GET' && request.url.startsWith(localOrigin + '/')) {
        const [contents, type] = asset;
        const body = type === 'text/html' ? contents.replace('OPTIEVE_SESSION', capability) : contents;
        return new Response(body, {headers: {
          'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': policy, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        }});
      }
      return await service.handle(request);
    } catch {
      return Response.json({ error: 'Desktop request failed.' }, {status: 500});
    }
  });
  bindZoom(win.webContents);
  win.webContents.setWindowOpenHandler(({url}) => {
    openLink(url);
    return {action: 'deny'};
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!service.busy() && [localOrigin + '/', localOrigin + '/demo'].includes(url)) return;
    event.preventDefault();
    openLink(url);
  });
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.once('ready-to-show', () => win.show());
  app.on('second-instance', () => {
    if (!win.isDestroyed()) { win.restore(); win.focus(); }
  });
  Menu.setApplicationMenu(null);
  return win.loadURL(localOrigin + '/');
}

app.enableSandbox();
protocol.registerSchemesAsPrivileged([{
  scheme: 'optieve', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);
app.on('window-all-closed', () => app.quit());
function startupFailed() {
  dialog.showErrorBox('OptiEVE Desktop', 'Could not open your profile. For Portable, extract the entire ZIP into a writable folder and keep the original Data folder together. For Setup, use the installed program under the same Windows account.');
  app.quit();
}
try {
  if (app.isPackaged) configureStorage(app, dirname(process.execPath), process.env);
  if (!app.requestSingleInstanceLock()) app.quit();
  else app.whenReady().then(start).catch(startupFailed);
} catch { startupFailed(); }
