import fs from 'node:fs';
import path from 'node:path';
import { parseAuthJson } from './sqliteAuth.js';
import { logger } from '../logger.js';

function safeName(file) {
  return path.basename(file);
}

export async function migrateMultiFileAuth(folder, auth) {
  if (!fs.existsSync(folder)) {
    return { migrated: 0, skipped: true };
  }
  const stat = fs.statSync(folder);
  if (!stat.isDirectory()) {
    throw new Error('Auth migration source is not a directory');
  }

  const files = fs.readdirSync(folder).filter((name) => name.endsWith('.json'));
  let migrated = 0;
  const keyData = {};

  for (const file of files) {
    const full = path.join(folder, safeName(file));
    if (!full.startsWith(path.resolve(folder))) continue;
    let parsed;
    try {
      parsed = parseAuthJson(fs.readFileSync(full, 'utf8'));
    } catch {
      logger.warn('Skipping unreadable auth file during migration');
      continue;
    }
    if (file === 'creds.json') {
      Object.assign(auth.state.creds, parsed);
      await auth.saveCreds();
      migrated += 1;
      continue;
    }
    const dash = file.lastIndexOf('-');
    if (dash < 0) continue;
    const category = file.slice(0, dash);
    const id = file.slice(dash + 1).replace(/\.json$/, '').replace(/__/g, '/');
    if (!keyData[category]) keyData[category] = {};
    keyData[category][id] = parsed;
    migrated += 1;
  }

  if (Object.keys(keyData).length) {
    await auth.state.keys.set(keyData);
  }

  return { migrated, skipped: false };
}

export function backupSqliteFile(dbPath, backupPath) {
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  if (fs.existsSync(`${dbPath}-wal`)) {
    // Caller should checkpoint first when a live handle exists.
  }
  fs.copyFileSync(dbPath, backupPath);
  try { fs.chmodSync(backupPath, 0o600); } catch { /* windows */ }
  return backupPath;
}

export async function secureDeleteFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r+');
  try {
    const chunk = Buffer.alloc(64 * 1024, 0);
    let remaining = stat.size;
    while (remaining > 0) {
      const n = Math.min(chunk.length, remaining);
      fs.writeSync(fd, chunk, 0, n);
      remaining -= n;
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.unlinkSync(filePath);
}

export async function secureDeleteSessionDir(dir) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir);
  for (const entry of entries) {
    const full = path.join(dir, entry);
    const st = fs.statSync(full);
    if (st.isDirectory()) await secureDeleteSessionDir(full);
    else await secureDeleteFile(full);
  }
  fs.rmdirSync(dir);
}
