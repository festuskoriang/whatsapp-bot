import { EventEmitter } from 'node:events';

export class TenantEventBus {
  constructor() {
    this.buses = new Map();
    this.seen = new Map();
  }

  key(userId, sessionId) {
    return `${userId}:${sessionId}`;
  }

  bus(userId, sessionId) {
    const k = this.key(userId, sessionId);
    if (!this.buses.has(k)) this.buses.set(k, new EventEmitter());
    const emitter = this.buses.get(k);
    if (emitter.getMaxListeners() < 50) emitter.setMaxListeners(50);
    return emitter;
  }

  emit(userId, sessionId, event, payload) {
    const id = payload?.id || `${event}:${Date.now()}:${Math.random().toString(16).slice(2)}`;
    const k = this.key(userId, sessionId);
    const seen = this.seen.get(k) || new Set();
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > 500) seen.clear();
    this.seen.set(k, seen);
    this.bus(userId, sessionId).emit(event, { ...payload, id, at: new Date().toISOString() });
    this.bus(userId, sessionId).emit('session', { type: event, ...payload, id });
    return true;
  }

  subscribe(userId, sessionId, handler) {
    const emitter = this.bus(userId, sessionId);
    emitter.on('session', handler);
    return () => emitter.off('session', handler);
  }

  removeSession(userId, sessionId) {
    const k = this.key(userId, sessionId);
    const emitter = this.buses.get(k);
    if (emitter) emitter.removeAllListeners();
    this.buses.delete(k);
    this.seen.delete(k);
  }
}

export function summarizeIncomingMessage(msg) {
  const remoteJid = msg?.key?.remoteJid || '';
  const isStatus = remoteJid.includes('status@broadcast') || remoteJid.includes('@broadcast');
  return {
    id: msg?.key?.id,
    fromMe: Boolean(msg?.key?.fromMe),
    chatType: isStatus ? 'status' : remoteJid.endsWith('@g.us') ? 'group' : 'direct',
    hasMedia: Boolean(msg?.message?.imageMessage || msg?.message?.videoMessage || msg?.message?.audioMessage)
  };
}
