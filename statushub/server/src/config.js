import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(__dirname, '..');
export const STATUSHUB_ROOT = path.resolve(SERVER_ROOT, '..');
export const REPO_ROOT = path.resolve(STATUSHUB_ROOT, '..');

function env(name, fallback = '') {
  const value = process.env[name];
  return value == null || value === '' ? fallback : value;
}

function envInt(name, fallback) {
  const raw = env(name, String(fallback));
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig() {
  const dataDir = path.resolve(env('STATUSHUB_DATA_DIR', path.join(SERVER_ROOT, 'data')));
  const sessionRoot = path.resolve(env('WHATSAPP_SESSION_ROOT', path.join(dataDir, 'sessions')));
  const backupRoot = path.resolve(env('WHATSAPP_BACKUP_ROOT', path.join(dataDir, 'backups')));
  const jwtSecret = env('JWT_SECRET');
  const sessionMasterKey = env('SESSION_MASTER_KEY');

  return {
    nodeEnv: env('NODE_ENV', 'development'),
    port: envInt('PORT', 5000),
    corsOrigin: env('CORS_ORIGIN', true),
    jwtSecret,
    jwtExpiresIn: env('JWT_EXPIRES_IN', '7d'),
    sessionMasterKey,
    databaseUrl: env('DATABASE_URL'),
    dataDir,
    sessionRoot,
    backupRoot,
    appDbPath: path.join(dataDir, 'app.sqlite'),
    clientDir: path.resolve(STATUSHUB_ROOT, 'client'),
    baileysPackage: env('BAILEYS_PACKAGE', 'baileys'),
    baileysVersion: env('BAILEYS_VERSION', '7.0.2'),
    baileysCommit: env('BAILEYS_COMMIT', '161a8bf3096a6e1096035bd9b0b065594edf2140'),
    defaultPlan: env('DEFAULT_PLAN', 'free'),
    freeMaxSessions: envInt('FREE_MAX_SESSIONS', 1),
    proMaxSessions: envInt('PRO_MAX_SESSIONS', 5),
    maxReconnectAttempts: envInt('WA_MAX_RECONNECT_ATTEMPTS', 10),
    pairingTimeoutMs: envInt('WA_PAIRING_TIMEOUT_MS', 120000),
    qrTtlMs: envInt('WA_QR_TTL_MS', 60000),
    healthIntervalMs: envInt('WA_HEALTH_INTERVAL_MS', 30000),
    recoverOnStart: env('WA_RECOVER_ON_START', 'true') !== 'false',
    stripeWebhookSecret: env('STRIPE_WEBHOOK_SECRET'),
    publicBaseUrl: env('PUBLIC_BASE_URL', `http://localhost:${envInt('PORT', 5000)}`)
  };
}

export function assertSecrets(config, { allowDevDefaults = false } = {}) {
  const missing = [];
  if (!config.jwtSecret) missing.push('JWT_SECRET');
  if (!config.sessionMasterKey) missing.push('SESSION_MASTER_KEY');
  if (missing.length && !allowDevDefaults) {
    const err = new Error(`Missing required environment variables: ${missing.join(', ')}`);
    err.code = 'CONFIG_SECRETS_MISSING';
    throw err;
  }
  if (missing.length && allowDevDefaults) {
    if (!config.jwtSecret) config.jwtSecret = 'dev-only-jwt-secret-change-me';
    if (!config.sessionMasterKey) config.sessionMasterKey = 'dev-only-session-master-key-change-me';
  }
}

export function ensureDataDirs(config) {
  for (const dir of [config.dataDir, config.sessionRoot, config.backupRoot]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
