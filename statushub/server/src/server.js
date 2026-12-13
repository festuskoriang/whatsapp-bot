import http from 'node:http';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, assertSecrets, ensureDataDirs } from './config.js';
import { openStore } from './db/store.js';
import { createUserService } from './services/users.js';
import { createSubscriptionService } from './services/subscriptions.js';
import { createSessionRecordService } from './services/sessionRecords.js';
import { ConnectionRegistry } from './whatsapp/registry.js';
import { createApp } from './app.js';
import { attachWhatsappSocket } from './realtime/websocket.js';
import { logger } from './logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

export async function createRuntime(overrides = {}) {
  const config = { ...loadConfig(), ...overrides.config };
  assertSecrets(config, { allowDevDefaults: config.nodeEnv !== 'production' });
  ensureDataDirs(config);
  const store = overrides.store || await openStore(config);
  const users = createUserService({ store, config });
  const subscriptions = createSubscriptionService({ store, config });
  const sessionRecords = createSessionRecordService({ store, config });
  const registry = overrides.registry || new ConnectionRegistry({
    config,
    sessionRecords,
    socketFactory: overrides.socketFactory,
    useWorkers: process.env.WHATSAPP_USE_WORKERS === 'true'
  });
  const app = createApp({ config, store, users, subscriptions, sessionRecords, registry });
  return { config, store, users, subscriptions, sessionRecords, registry, app };
}

export async function startServer() {
  const runtime = await createRuntime();
  const server = http.createServer(runtime.app);
  attachWhatsappSocket(server, {
    users: runtime.users,
    sessionRecords: runtime.sessionRecords,
    events: runtime.registry.events
  });

  const shutdown = async (signal) => {
    logger.info('Graceful shutdown started', { signal });
    server.close();
    await runtime.registry.shutdown();
    await runtime.store.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  server.listen(runtime.config.port, async () => {
    logger.info('StatusHub API listening', { port: runtime.config.port });
    if (runtime.config.recoverOnStart) {
      const n = await runtime.registry.recoverAll();
      logger.info('Session recovery complete', { attempted: n });
    }
  });
  return { server, runtime };
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  startServer().catch((err) => {
    logger.error('Failed to start StatusHub', { code: err.code || err.message });
    process.exit(1);
  });
}
