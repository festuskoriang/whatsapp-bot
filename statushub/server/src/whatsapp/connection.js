import path from 'node:path';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import qrcode from 'qrcode';
import { ConnectionState, assertTransition } from './states.js';
import { openEncryptedAuth } from './sqliteAuth.js';
import { migrateMultiFileAuth, backupSqliteFile, secureDeleteSessionDir } from './migrateAuth.js';
import { summarizeIncomingMessage } from './events.js';
import { resolveTenantPath } from '../ids.js';
import { logger } from '../logger.js';
import { httpError } from '../errors.js';

function sanitizeError(err) {
  const message = String(err?.message || err || 'Connection failed');
  if (/logged out|401/i.test(message)) return 'WhatsApp logged out this device. Pair again to reconnect.';
  if (/conflict|440/i.test(message)) return 'This WhatsApp account opened in another session.';
  if (/timed out|timeout/i.test(message)) return 'The connection attempt timed out. Try again.';
  if (/QR|pairing/i.test(message)) return 'Pairing expired. Request a new QR code or pairing code.';
  return 'Could not connect to WhatsApp. Please try again.';
}

function publicPhone(user) {
  const id = user?.id || user?.jid || '';
  const num = String(id).split('@')[0].split(':')[0].replace(/\D/g, '');
  if (num.length < 7 || num.length > 15) return null;
  return num;
}

function backoffMs(attempt) {
  return Math.min(32000, 1000 * (2 ** Math.max(0, attempt - 1)));
}

export class TenantConnection extends EventEmitter {
  constructor({
    userId,
    sessionId,
    config,
    encryptionKey,
    socketFactory,
    events,
    persist
  }) {
    super();
    this.userId = userId;
    this.sessionId = sessionId;
    this.config = config;
    this.encryptionKey = encryptionKey;
    this.socketFactory = socketFactory;
    this.events = events;
    this.persist = persist;
    this.state = ConnectionState.DISCONNECTED;
    this.sock = null;
    this.auth = null;
    this.qr = null;
    this.qrExpiresAt = null;
    this.pairingCode = null;
    this.pairingLock = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.healthTimer = null;
    this.pairingTimer = null;
    this.lastActivity = Date.now();
    this.phoneNumber = null;
    this.lastConnectedAt = null;
    this.lastError = null;
    this.shouldReconnect = false;
    this.shuttingDown = false;
    this.log = logger.child(`wa:${sessionId.slice(0, 8)}`);
    this.sessionDir = resolveTenantPath(config.sessionRoot, userId, sessionId);
    this.dbPath = path.join(this.sessionDir, 'auth.sqlite');
    this.listeners = [];
  }

  snapshot() {
    return {
      userId: this.userId,
      sessionId: this.sessionId,
      state: this.state,
      phoneNumber: this.phoneNumber,
      lastConnectedAt: this.lastConnectedAt,
      lastError: this.lastError,
      qrExpiresAt: this.qrExpiresAt,
      hasQr: Boolean(this.qr),
      health: {
        lastActivity: new Date(this.lastActivity).toISOString(),
        reconnectAttempts: this.reconnectAttempts,
        integrity: this.auth?.integrityCheck?.() || null
      }
    };
  }

  setState(next, extra = {}) {
    assertTransition(this.state, next);
    this.state = next;
    if (extra.error) this.lastError = extra.error;
    if (next === ConnectionState.CONNECTED) this.lastError = null;
    this.emit('state', this.snapshot());
    this.events.emit(this.userId, this.sessionId, 'state', this.snapshot());
    this.persist?.({
      status: this.state,
      phone_number: this.phoneNumber,
      last_connected_at: this.lastConnectedAt,
      last_error: this.lastError,
      health: JSON.stringify(this.snapshot().health)
    }).catch(() => {});
  }

  async connect({ resume = false } = {}) {
    if (this.sock && [ConnectionState.CONNECTING, ConnectionState.CONNECTED, ConnectionState.WAITING_FOR_PAIRING].includes(this.state)) {
      throw httpError(409, 'This WhatsApp session is already connecting', 'DUPLICATE_CONNECTION');
    }
    this.shouldReconnect = true;
    this.shuttingDown = false;
    this.setState(ConnectionState.INITIALIZING);
    fs.mkdirSync(this.sessionDir, { recursive: true });
    try { fs.chmodSync(this.sessionDir, 0o700); } catch { /* windows */ }
    this.auth = await openEncryptedAuth({ dbPath: this.dbPath, encryptionKey: this.encryptionKey });
    try { fs.chmodSync(this.dbPath, 0o600); } catch { /* windows */ }
    const legacyDir = path.join(this.sessionDir, 'legacy-multifile');
    if (fs.existsSync(legacyDir)) {
      await migrateMultiFileAuth(legacyDir, this.auth);
    }
    this.setState(ConnectionState.CONNECTING);
    await this.openSocket();
    if (!resume) this.armPairingTimeout();
    return this.snapshot();
  }

  async openSocket() {
    this.clearSocket();
    const sock = await this.socketFactory({
      auth: this.auth,
      userId: this.userId,
      sessionId: this.sessionId
    });
    this.sock = sock;
    const onCreds = () => this.auth.saveCreds().catch((err) => this.log.error('Failed to persist creds', { code: err.code }));
    const onConnection = (update) => this.onConnectionUpdate(update).catch((err) => {
      this.log.error('Connection update failed', { code: err.code || err.message });
    });
    const onMessages = (upsert) => this.onMessages(upsert);
    sock.ev.on('creds.update', onCreds);
    sock.ev.on('connection.update', onConnection);
    sock.ev.on('messages.upsert', onMessages);
    this.listeners = [
      () => sock.ev.off('creds.update', onCreds),
      () => sock.ev.off('connection.update', onConnection),
      () => sock.ev.off('messages.upsert', onMessages)
    ];
    this.startHealthMonitor();
  }

  async onConnectionUpdate(update) {
    this.lastActivity = Date.now();
    if (update.qr) {
      const toDataURL = qrcode.toDataURL || qrcode.default?.toDataURL;
      this.qr = await toDataURL(update.qr, { margin: 1, width: 280 });
      this.qrExpiresAt = new Date(Date.now() + this.config.qrTtlMs).toISOString();
      this.pairingCode = null;
      this.setState(ConnectionState.WAITING_FOR_PAIRING);
      this.events.emit(this.userId, this.sessionId, 'qr', {
        expiresAt: this.qrExpiresAt
      });
    }
    if (update.connection === 'open') {
      this.reconnectAttempts = 0;
      this.phoneNumber = publicPhone(this.sock?.user);
      this.lastConnectedAt = new Date().toISOString();
      this.qr = null;
      this.pairingCode = null;
      this.clearPairingTimeout();
      this.setState(ConnectionState.CONNECTED);
    }
    if (update.connection === 'close') {
      const status = update.lastDisconnect?.error?.output?.statusCode
        || update.lastDisconnect?.error?.status
        || 0;
      const loggedOut = status === 401 || status === 403;
      if (loggedOut || this.shuttingDown || !this.shouldReconnect) {
        this.qr = null;
        this.setState(this.shuttingDown ? ConnectionState.DISCONNECTED : ConnectionState.FAILED, {
          error: sanitizeError(update.lastDisconnect?.error)
        });
        this.clearSocket();
        return;
      }
      await this.scheduleReconnect();
    }
  }

  onMessages(upsert) {
    try {
      this.lastActivity = Date.now();
      const messages = upsert?.messages || [];
      for (const msg of messages) {
        const summary = summarizeIncomingMessage(msg);
        this.events.emit(this.userId, this.sessionId, 'message', summary);
      }
    } catch (err) {
      this.log.error('Isolated message handler error', { code: err.message });
    }
  }

  async scheduleReconnect() {
    if (this.reconnectAttempts >= this.config.maxReconnectAttempts) {
      this.setState(ConnectionState.FAILED, { error: 'Reconnection limit reached. Use Reconnect to try again.' });
      this.shouldReconnect = false;
      this.clearSocket();
      return;
    }
    this.reconnectAttempts += 1;
    this.setState(ConnectionState.RECONNECTING, { error: 'Temporary disconnect. Reconnecting…' });
    this.clearSocket();
    const wait = backoffMs(this.reconnectAttempts);
    await new Promise((resolve) => {
      this.reconnectTimer = setTimeout(resolve, wait);
    });
    if (!this.shouldReconnect || this.shuttingDown) return;
    try {
      this.setState(ConnectionState.CONNECTING);
      await this.openSocket();
    } catch (err) {
      this.setState(ConnectionState.FAILED, { error: sanitizeError(err) });
    }
  }

  armPairingTimeout() {
    this.clearPairingTimeout();
    this.pairingTimer = setTimeout(() => {
      if (this.state === ConnectionState.WAITING_FOR_PAIRING || this.state === ConnectionState.CONNECTING) {
        this.lastError = 'Pairing timed out. Request a new QR or pairing code.';
        this.qr = null;
        this.pairingCode = null;
        this.shouldReconnect = false;
        this.clearSocket();
        this.setState(ConnectionState.FAILED, { error: this.lastError });
      }
    }, this.config.pairingTimeoutMs);
  }

  clearPairingTimeout() {
    if (this.pairingTimer) clearTimeout(this.pairingTimer);
    this.pairingTimer = null;
  }

  startHealthMonitor() {
    this.stopHealthMonitor();
    this.healthTimer = setInterval(() => {
      const stale = Date.now() - this.lastActivity > this.config.healthIntervalMs * 3;
      const deadWs = this.sock?.ws && this.sock.ws.readyState === 3;
      if ((stale || deadWs) && this.state === ConnectionState.CONNECTED && this.shouldReconnect) {
        this.log.warn('Dead connection detected');
        this.scheduleReconnect().catch(() => {});
      }
    }, this.config.healthIntervalMs);
    if (typeof this.healthTimer.unref === 'function') this.healthTimer.unref();
  }

  stopHealthMonitor() {
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;
  }

  async requestPairingCode(phoneNumber) {
    if (this.pairingLock) {
      throw httpError(409, 'A pairing attempt is already in progress', 'PAIRING_IN_PROGRESS');
    }
    const phone = String(phoneNumber || '').replace(/\D/g, '');
    if (phone.length < 7 || phone.length > 15) {
      throw httpError(400, 'Enter a valid phone number with country code', 'INVALID_PHONE');
    }
    if (!this.sock) await this.connect();
    this.pairingLock = true;
    try {
      if (typeof this.sock.requestPairingCode !== 'function') {
        throw httpError(501, 'Pairing codes are not available in this Baileys build', 'PAIRING_UNSUPPORTED');
      }
      const code = await this.sock.requestPairingCode(phone);
      this.pairingCode = code;
      this.setState(ConnectionState.WAITING_FOR_PAIRING);
      this.armPairingTimeout();
      this.events.emit(this.userId, this.sessionId, 'pairing', { expiresAt: new Date(Date.now() + this.config.pairingTimeoutMs).toISOString() });
      return { pairingCode: code };
    } finally {
      this.pairingLock = false;
    }
  }

  getQr() {
    if (!this.qr) return { qr: null, expiresAt: this.qrExpiresAt };
    if (this.qrExpiresAt && Date.now() > Date.parse(this.qrExpiresAt)) {
      this.qr = null;
      this.lastError = 'QR code expired. Reconnect to generate a new one.';
      return { qr: null, expiresAt: this.qrExpiresAt, expired: true };
    }
    return { qr: this.qr, expiresAt: this.qrExpiresAt };
  }

  async backup() {
    if (!this.auth) return null;
    this.auth.checkpoint();
    const dest = path.join(this.config.backupRoot, this.userId, `${this.sessionId}-${Date.now()}.sqlite`);
    backupSqliteFile(this.dbPath, dest);
    try { fs.chmodSync(path.dirname(dest), 0o700); } catch { /* windows */ }
    return dest;
  }

  async disconnect({ logout = false } = {}) {
    this.shouldReconnect = false;
    this.shuttingDown = true;
    if (logout) this.setState(ConnectionState.LOGGING_OUT);
    try {
      if (logout && this.sock?.logout) await this.sock.logout();
      else if (this.sock?.end) await this.sock.end();
    } catch {
      // ignore socket teardown errors
    }
    this.clearSocket();
    this.qr = null;
    this.pairingCode = null;
    this.setState(ConnectionState.DISCONNECTED);
    return this.snapshot();
  }

  async destroy() {
    await this.disconnect({ logout: true });
    if (this.auth) this.auth.close();
    this.auth = null;
    await secureDeleteSessionDir(this.sessionDir);
    this.events.removeSession(this.userId, this.sessionId);
  }

  clearSocket() {
    this.stopHealthMonitor();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    for (const off of this.listeners) {
      try { off(); } catch { /* */ }
    }
    this.listeners = [];
    if (this.sock?.ev?.removeAllListeners) this.sock.ev.removeAllListeners();
    if (this.sock?.ws?.removeAllListeners) this.sock.ws.removeAllListeners();
    try { this.sock?.ws?.close?.(); } catch { /* */ }
    this.sock = null;
  }
}
