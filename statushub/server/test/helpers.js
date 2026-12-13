process.env.NODE_ENV = 'test';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntime } from '../src/server.js';
import { createMockSocketFactory } from '../src/whatsapp/baileysFactory.js';

export async function makeTestApp(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'statushub-'));
  const controller = { sockets: [], autoQr: options.autoQr || null, autoConnect: options.autoConnect || false, user: options.user };
  const runtime = await createRuntime({
    config: {
      nodeEnv: 'test',
      jwtSecret: 'test-jwt-secret',
      sessionMasterKey: 'test-master-key',
      dataDir: root,
      sessionRoot: path.join(root, 'sessions'),
      backupRoot: path.join(root, 'backups'),
      appDbPath: path.join(root, 'app.sqlite'),
      clientDir: path.join(root, 'missing-client'),
      defaultPlan: 'free',
      freeMaxSessions: 1,
      proMaxSessions: 5,
      maxReconnectAttempts: options.maxReconnectAttempts || 3,
      pairingTimeoutMs: options.pairingTimeoutMs || 60_000,
      qrTtlMs: 30_000,
      healthIntervalMs: 20_000,
      recoverOnStart: false,
      corsOrigin: true,
      jwtExpiresIn: '1d',
      port: 0
    },
    socketFactory: options.socketFactory || createMockSocketFactory(controller)
  });
  return { runtime, controller, root };
}

export function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      // The global fetch dispatcher pools keep-alive sockets, which would
      // otherwise keep the process alive after `server.close()`. Force-close
      // them so each test process can exit deterministically.
      const origClose = server.close.bind(server);
      server.close = (cb) => {
        server.closeAllConnections?.();
        return origClose(cb);
      };
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

export async function json(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

export async function register(url, email) {
  const { body } = await json(`${url}/api/auth/register`, {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password123' })
  });
  return body;
}
