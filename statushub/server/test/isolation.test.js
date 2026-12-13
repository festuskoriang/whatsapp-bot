import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestApp, listen, json, register } from './helpers.js';
import { createMockSocketFactory } from '../src/whatsapp/baileysFactory.js';
import { ConnectionState } from '../src/whatsapp/states.js';

async function twoCustomers() {
  const ctx = await makeTestApp({ autoQr: 'qr-payload-not-logged' });
  const { server, url } = await listen(ctx.runtime.app);
  const a = await register(url, `a-${Date.now()}@example.com`);
  const b = await register(url, `b-${Date.now()}@example.com`);
  return { ...ctx, server, url, a, b };
}

test('two customers connect independently', async () => {
  const ctx = await twoCustomers();
  const aConn = await json(`${ctx.url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.a.token}` },
    body: '{}'
  });
  const bConn = await json(`${ctx.url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.b.token}` },
    body: '{}'
  });
  assert.equal(aConn.body.success, true);
  assert.equal(bConn.body.success, true);
  assert.notEqual(aConn.body.session.sessionId, bConn.body.session.sessionId);
  assert.equal(ctx.runtime.registry.connections.size, 2);
  await ctx.runtime.registry.shutdown();
  ctx.server.close();
  await ctx.runtime.store.close();
});

test('two customers pairing stays isolated', async () => {
  const ctx = await twoCustomers();
  const aConn = await json(`${ctx.url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.a.token}` },
    body: '{}'
  });
  const bConn = await json(`${ctx.url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.b.token}` },
    body: '{}'
  });
  const aPair = await json(`${ctx.url}/api/whatsapp/pair`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.a.token}` },
    body: JSON.stringify({ sessionId: aConn.body.session.sessionId, phoneNumber: '254700000001' })
  });
  const bPair = await json(`${ctx.url}/api/whatsapp/pair`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.b.token}` },
    body: JSON.stringify({ sessionId: bConn.body.session.sessionId, phoneNumber: '254700000002' })
  });
  assert.equal(aPair.body.pairingCode, '1234-5678');
  assert.equal(bPair.body.pairingCode, '1234-5678');
  assert.notEqual(ctx.controller.sockets[0], ctx.controller.sockets[1]);
  ctx.server.close();
  await ctx.runtime.registry.shutdown();
  await ctx.runtime.store.close();
});

test('customer A cannot read customer B session', async () => {
  const ctx = await twoCustomers();
  const bConn = await json(`${ctx.url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.b.token}` },
    body: '{}'
  });
  const probe = await json(`${ctx.url}/api/whatsapp/status?sessionId=${bConn.body.session.sessionId}`, {
    headers: { Authorization: `Bearer ${ctx.a.token}` }
  });
  assert.equal(probe.res.status, 404);
  const qr = await json(`${ctx.url}/api/whatsapp/qr?sessionId=${bConn.body.session.sessionId}`, {
    headers: { Authorization: `Bearer ${ctx.a.token}` }
  });
  assert.equal(qr.res.status, 404);
  ctx.server.close();
  await ctx.runtime.registry.shutdown();
  await ctx.runtime.store.close();
});

test('disconnecting A does not disconnect B', async () => {
  const ctx = await makeTestApp({ autoConnect: true });
  const { server, url } = await listen(ctx.runtime.app);
  const a = await register(url, `c-${Date.now()}@example.com`);
  const b = await register(url, `d-${Date.now()}@example.com`);
  const aConn = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: '{}'
  });
  const bConn = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${b.token}` }, body: '{}'
  });
  await json(`${url}/api/whatsapp/disconnect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${a.token}` },
    body: JSON.stringify({ sessionId: aConn.body.session.sessionId })
  });
  const bStatus = await json(`${url}/api/whatsapp/status?sessionId=${bConn.body.session.sessionId}`, {
    headers: { Authorization: `Bearer ${b.token}` }
  });
  assert.equal(bStatus.body.session.status, ConnectionState.CONNECTED);
  server.close();
  await ctx.runtime.registry.shutdown();
  await ctx.runtime.store.close();
});

test('duplicate connections are rejected', async () => {
  const ctx = await makeTestApp({ autoQr: 'hello' });
  const { server, url } = await listen(ctx.runtime.app);
  const a = await register(url, `e-${Date.now()}@example.com`);
  const first = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: '{}'
  });
  const second = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${a.token}` },
    body: JSON.stringify({ sessionId: first.body.session.sessionId })
  });
  assert.equal(second.res.status, 409);
  server.close();
  await ctx.runtime.registry.shutdown();
  await ctx.runtime.store.close();
});

test('concurrent pairing attempts are rejected', async () => {
  const slow = { sockets: [] };
  const factory = createMockSocketFactory(slow);
  const original = factory;
  const wrapped = async (opts) => {
    const sock = await original(opts);
    sock.requestPairingCode = async () => {
      await new Promise((r) => setTimeout(r, 80));
      return '1111-2222';
    };
    return sock;
  };
  const ctx = await makeTestApp({ socketFactory: wrapped });
  const { server, url } = await listen(ctx.runtime.app);
  const a = await register(url, `f-${Date.now()}@example.com`);
  const first = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: '{}'
  });
  const sessionId = first.body.session.sessionId;
  const p1 = json(`${url}/api/whatsapp/pair`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${a.token}` },
    body: JSON.stringify({ sessionId, phoneNumber: '254700000009' })
  });
  const p2 = json(`${url}/api/whatsapp/pair`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${a.token}` },
    body: JSON.stringify({ sessionId, phoneNumber: '254700000009' })
  });
  const results = await Promise.all([p1, p2]);
  const statuses = results.map((r) => r.res.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  server.close();
  await ctx.runtime.registry.shutdown();
  await ctx.runtime.store.close();
});

test('subscription expiration blocks new connections but keeps auth rows', async () => {
  const ctx = await makeTestApp();
  const { server, url } = await listen(ctx.runtime.app);
  const a = await register(url, `g-${Date.now()}@example.com`);
  const first = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: '{}'
  });
  await ctx.runtime.store.run(
    'UPDATE subscriptions SET status = ?, current_period_end = ? WHERE user_id = ?',
    ['expired', '2000-01-01T00:00:00.000Z', a.user.id]
  );
  const again = await json(`${url}/api/whatsapp/connect`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${a.token}` },
    body: JSON.stringify({ sessionId: first.body.session.sessionId })
  });
  assert.equal(again.res.status, 402);
  const row = await ctx.runtime.sessionRecords.getOwned(a.user.id, first.body.session.sessionId);
  assert.ok(row);
  server.close();
  await ctx.runtime.registry.shutdown();
  await ctx.runtime.store.close();
});

test('session deletion removes only the owned session', async () => {
  const ctx = await twoCustomers();
  const aConn = await json(`${ctx.url}/api/whatsapp/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${ctx.a.token}` }, body: '{}'
  });
  const bConn = await json(`${ctx.url}/api/whatsapp/connect`, {
    method: 'POST', headers: { Authorization: `Bearer ${ctx.b.token}` }, body: '{}'
  });
  const del = await json(`${ctx.url}/api/whatsapp/session?sessionId=${aConn.body.session.sessionId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${ctx.a.token}` }
  });
  assert.equal(del.body.success, true);
  const bStatus = await json(`${ctx.url}/api/whatsapp/status?sessionId=${bConn.body.session.sessionId}`, {
    headers: { Authorization: `Bearer ${ctx.b.token}` }
  });
  assert.equal(bStatus.body.success, true);
  ctx.server.close();
  await ctx.runtime.registry.shutdown();
  await ctx.runtime.store.close();
});

test('unauthenticated requests are rejected', async () => {
  const ctx = await makeTestApp();
  const { server, url } = await listen(ctx.runtime.app);
  const res = await json(`${url}/api/whatsapp/sessions`);
  assert.equal(res.res.status, 401);
  server.close();
  await ctx.runtime.store.close();
});

test('event bus does not leak across tenants', async () => {
  const { TenantEventBus } = await import('../src/whatsapp/events.js');
  const bus = new TenantEventBus();
  const received = { a: 0, b: 0 };
  bus.subscribe('user-a', 'sess-a', () => { received.a += 1; });
  bus.subscribe('user-b', 'sess-b', () => { received.b += 1; });
  bus.emit('user-a', 'sess-a', 'state', { id: '1' });
  assert.equal(received.a, 1);
  assert.equal(received.b, 0);
});
