import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const stat = path => lstatSync(path, { throwIfNoEntry: false });
const profileStamp = 'OptiEVE Portable 1\n';

function directory(path) {
  if (!stat(path)?.isDirectory() || relative(path, realpathSync.native(path))) {
    throw new Error('Expected an unlinked local folder.');
  }
}

function ensureDirectory(path) {
  try { mkdirSync(path, {mode:0o700}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  directory(path);
}

function marker(file) {
  const entry = stat(file);
  if (!entry?.isFile() || entry.nlink !== 1 || entry.size > 240) throw new Error('Invalid storage marker.');
  return readFileSync(file, 'utf8');
}

// Setup embeds the exact ZIP and adds its own receipt during installation.
// A loose copy must never select the installed profile by accident.
export function configureStorage(app, root, env) {
  directory(root);
  const receipt = join(root, 'OptiEVE.install');
  const installed = env.LOCALAPPDATA && !relative(root, join(env.LOCALAPPDATA, 'Programs', 'OptiEVE Desktop'));
  if (installed || stat(receipt)) {
    if (!installed || !/^OptiEVE Desktop 1\n[0-9a-f]{64}\n[0-9a-f]{64}\n(?:-|[0-9a-f]{64})\n$/.test(marker(receipt))) {
      throw new Error('Unexpected installation folder or receipt.');
    }
    return;
  }

  const data = join(root, 'Data');
  ensureDirectory(data);
  const stamp = join(data, 'OptiEVE.profile');
  if (!stat(stamp) && !readdirSync(data).length) {
    try { writeFileSync(stamp, profileStamp, {flag:'wx',mode:0o600}); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  if (marker(stamp) !== profileStamp) throw new Error('Unrecognized data folder.');

  const folders = {
    sessionData: join(data, 'Session'), temp: join(data, 'Temp'),
    logs: join(data, 'Logs'), crashDumps: join(data, 'CrashDumps'),
  };
  for (const path of Object.values(folders)) ensureDirectory(path);
  // Chromium chooses its storage and the single-instance lock before ready.
  app.setPath('appData', data);
  app.setPath('userData', data);
  for (const [name, path] of Object.entries(folders)) app.setPath(name, path);
  env.TEMP = env.TMP = folders.temp;
}

export async function loadProfile(folder, protection) {
  if (relative(folder, realpathSync.native(folder)) || !await protection.isAsyncEncryptionAvailable()) {
    throw new Error('Windows profile protection unavailable.');
  }
  const database = join(folder, 'optieve.sqlite');
  const keyFile = join(folder, 'optieve.key');
  const key = stat(keyFile);
  if (!key) {
    if (stat(database)) throw new Error('Missing local key.');
    const protectedKey = await protection.encryptStringAsync(randomBytes(32).toString('base64'));
    writeFileSync(keyFile, protectedKey, {flag: 'wx', mode: 0o600});
  } else if (!key.isFile() || key.nlink !== 1 || key.size > 16384) {
    throw new Error('Invalid local key file.');
  }
  const { result: tokenKey } = await protection.decryptStringAsync(readFileSync(keyFile));
  const decoded = Buffer.from(tokenKey, 'base64');
  if (decoded.length !== 32 || decoded.toString('base64') !== tokenKey) throw new Error('Invalid local key.');
  // Windows may successfully unwrap a key restored from another profile.
  // Check the pairing before applying migrations or accepting new records.
  const binding = createHash('sha256').update('OptiEVE Desktop profile v1\0').update(decoded).digest('hex');
  return { database, tokenKey, binding };
}
