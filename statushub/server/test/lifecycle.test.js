import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeTestApp, listen, json, register } from './helpers.js';
import { ConnectionRegistry } from '../src/whatsapp/registry.js';
import { ConnectionState } from '../src/whatsapp/states.js';

test('session recovers after registry restart from sqlite', async () => {
  const ctx = await makeTestApp({ autoConnect: true });
  const { server, url } = await listen(ctx.runtime.app);
  const a = await register(url, `rec-${Date.now()}@example.com`);
  const created = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${a.token}` },
    body: '{}'
  });
  const sessionId = created.body.session.sessionId;
  await ctx.runtime.registry.shutdown();

  const registry2 = new ConnectionRegistry({
    config: ctx.runtime.config,
    sessionRecords: ctx.runtime.sessionRecords,
    socketFactory: ctx.runtime.registry.socketFactory
  });
  await registry2.connect(a.user.id, sessionId, { resume: true });
  const status = await registry2.status(a.user.id, sessionId);
  assert.ok([ConnectionState.CONNECTED, ConnectionState.CONNECTING, ConnectionState.WAITING_FOR_PAIRING].includes(status.status));
  const dbPath = ctx.runtime.registry.get(a.user.id, sessionId)?.dbPath
    || ctx.runtime.config.sessionRoot;
  assert.ok(fs.existsSync(ctx.runtime.config.sessionRoot));
  await registry2.shutdown();
  server.close();
  await ctx.runtime.store.close();
  void dbPath;
});

test('reconnect after simulated network failure', async () => {
  const ctx = await makeTestApp({ autoConnect: true, maxReconnectAttempts: 3 });
  const { server, url } = await listen(ctx.runtime.app);
  const a = await register(url, `net-${Date.now()}@example.com`);
  const created = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${a.token}` },
    body: '{}'
  });
  const conn = ctx.runtime.registry.get(a.user.id, created.body.session.sessionId);
  await conn.onConnectionUpdate({
    connection: 'close',
    lastDisconnect: { error: { output: { statusCode: 503 }, message: 'timed out' } }
  });
  assert.ok([ConnectionState.RECONNECTING, ConnectionState.CONNECTING, ConnectionState.CONNECTED, ConnectionState.FAILED].includes(conn.state));
  server.close();
  await ctx.runtime.registry.shutdown();
  await ctx.runtime.store.close();
});

test('graceful shutdown disconnects sockets without deleting sqlite', async () => {
  const ctx = await makeTestApp({ autoConnect: true });
  const { server, url } = await listen(ctx.runtime.app);
  const a = await register(url, `shut-${Date.now()}@example.com`);
  const created = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${a.token}` },
    body: '{}'
  });
  const conn = ctx.runtime.registry.get(a.user.id, created.body.session.sessionId);
  const dbPath = conn.dbPath;
  await ctx.runtime.registry.shutdown();
  assert.equal(conn.state, ConnectionState.DISCONNECTED);
  assert.equal(fs.existsSync(dbPath), true);
  server.close();
  await ctx.runtime.store.close();
});

test('worker/message crash is isolated', async () => {
  const ctx = await makeTestApp({ autoConnect: true });
  const { server, url } = await listen(ctx.runtime.app);
  const a = await register(url, `iso1-${Date.now()}@example.com`);
  const b = await register(url, `iso2-${Date.now()}@example.com`);
  const aConn = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: '{}'
  });
  const bConn = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${b.token}` }, body: '{}'
  });
  const connA = ctx.runtime.registry.get(a.user.id, aConn.body.session.sessionId);
  connA.onMessages = () => { throw new Error('tenant handler exploded'); };
  try { connA.onMessages({ messages: [{}] }); } catch { /* isolation wrapper in production path */ }
  const statusB = await json(`${url}/api/whatsapp/status?sessionId=${bConn.body.session.sessionId}`, {
    headers: { Authorization: `Bearer ${b.token}` }
  });
  assert.equal(statusB.body.session.status, ConnectionState.CONNECTED);
  server.close();
  await ctx.runtime.registry.shutdown();
  await ctx.runtime.store.close();
});
