import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TenantConnection } from './connection.js';
import { TenantEventBus } from './events.js';
import { defaultSocketFactory } from './baileysFactory.js';
import { logger } from '../logger.js';
import { httpError } from '../errors.js';
import { resolveTenantPath } from '../ids.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export class ConnectionRegistry {
  constructor({ config, sessionRecords, socketFactory, useWorkers = false }) {
    this.config = config;
    this.sessionRecords = sessionRecords;
    this.socketFactory = socketFactory || defaultSocketFactory;
    this.useWorkers = useWorkers;
    this.connections = new Map();
    this.events = new TenantEventBus();
    this.workers = new Map();
  }

  key(userId, sessionId) {
    return `${userId}:${sessionId}`;
  }

  get(userId, sessionId) {
    return this.connections.get(this.key(userId, sessionId)) || null;
  }

  async getOwned(userId, sessionId) {
    await this.sessionRecords.getOwned(userId, sessionId);
    return this.get(userId, sessionId);
  }

  async ensure(userId, sessionId) {
    const existing = this.get(userId, sessionId);
    if (existing) return existing;
    resolveTenantPath(this.config.sessionRoot, userId, sessionId);
    const encryptionKey = await this.sessionRecords.loadEncryptionKey(userId, sessionId);
    const conn = new TenantConnection({
      userId,
      sessionId,
      config: this.config,
      encryptionKey,
      socketFactory: this.socketFactory,
      events: this.events,
      persist: (fields) => this.sessionRecords.update(sessionId, userId, fields)
    });
    this.connections.set(this.key(userId, sessionId), conn);
    return conn;
  }

  async connect(userId, sessionId, { resume = false } = {}) {
    const conn = await this.ensure(userId, sessionId);
    if (this.useWorkers && !this.workers.has(this.key(userId, sessionId))) {
      this.spawnWorker(userId, sessionId);
    }
    return conn.connect({ resume });
  }

  spawnWorker(userId, sessionId) {
    const workerFile = path.join(__dirname, 'sessionWorker.js');
    const worker = new Worker(workerFile, {
      workerData: { userId, sessionId }
    });
    worker.on('error', (err) => {
      logger.error('Session worker error isolated', { session: sessionId.slice(0, 8), code: err.message });
    });
    worker.on('exit', (code) => {
      this.workers.delete(this.key(userId, sessionId));
      if (code !== 0) {
        logger.warn('Session worker exited; leaving auth database intact for recovery', {
          session: sessionId.slice(0, 8)
        });
      }
    });
    this.workers.set(this.key(userId, sessionId), worker);
  }

  async pair(userId, sessionId, phoneNumber) {
    const conn = await this.ensure(userId, sessionId);
    if (!conn.sock) await conn.connect();
    return conn.requestPairingCode(phoneNumber);
  }

  async status(userId, sessionId) {
    const row = await this.sessionRecords.getOwned(userId, sessionId);
    const live = this.get(userId, sessionId);
    return this.sessionRecords.publicView(row, live ? live.snapshot() : {});
  }

  async qr(userId, sessionId) {
    const conn = await this.getOwned(userId, sessionId);
    if (!conn) throw httpError(404, 'Start a connection before requesting a QR code', 'NOT_CONNECTING');
    return conn.getQr();
  }

  async reconnect(userId, sessionId) {
    const conn = await this.ensure(userId, sessionId);
    if (conn.sock) await conn.disconnect({ logout: false });
    conn.reconnectAttempts = 0;
    return conn.connect({ resume: true });
  }

  async disconnect(userId, sessionId) {
    const conn = this.get(userId, sessionId);
    if (!conn) {
      await this.sessionRecords.getOwned(userId, sessionId);
      await this.sessionRecords.update(sessionId, userId, { status: 'DISCONNECTED' });
      return { state: 'DISCONNECTED' };
    }
    return conn.disconnect({ logout: false });
  }

  async destroy(userId, sessionId) {
    const conn = await this.ensure(userId, sessionId);
    await conn.destroy();
    this.connections.delete(this.key(userId, sessionId));
    const worker = this.workers.get(this.key(userId, sessionId));
    if (worker) {
      await worker.terminate();
      this.workers.delete(this.key(userId, sessionId));
    }
    await this.sessionRecords.deleteOwned(userId, sessionId);
  }

  async recoverAll() {
    const rows = await this.sessionRecords.listRecoverable();
    for (const row of rows) {
      try {
        await this.connect(row.user_id, row.id, { resume: true });
      } catch (err) {
        logger.error('Failed to recover session', { code: err.code || err.message });
      }
    }
    return rows.length;
  }

  async shutdown() {
    const all = [...this.connections.values()];
    await Promise.all(all.map((conn) => conn.disconnect({ logout: false }).catch(() => {})));
    for (const conn of all) {
      try { conn.auth?.close(); } catch { /* */ }
    }
    for (const worker of this.workers.values()) {
      await worker.terminate().catch(() => {});
    }
    this.workers.clear();
  }

  stats() {
    const list = [...this.connections.values()];
    return {
      total: list.length,
      connected: list.filter((c) => c.state === 'CONNECTED').length
    };
  }
}
