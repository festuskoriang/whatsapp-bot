import { WebSocketServer } from 'ws';
import { logger } from '../logger.js';
import { httpError } from '../errors.js';

export function attachWhatsappSocket(server, { users, sessionRecords, events }) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== '/api/whatsapp/ws') {
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    let unsub = null;
    let authenticated = false;
    const timer = setTimeout(() => {
      if (!authenticated) ws.close(4401, 'auth timeout');
    }, 5000);

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        ws.close(4400, 'invalid json');
        return;
      }
      if (msg.type !== 'auth') {
        ws.send(JSON.stringify({ type: 'error', message: 'Send an auth message first' }));
        return;
      }
      try {
        const payload = users.verifyToken(msg.token);
        const sessionId = msg.sessionId;
        if (!sessionId) throw httpError(400, 'sessionId required', 'INVALID_ID');
        await sessionRecords.getOwned(payload.sub, sessionId);
        authenticated = true;
        clearTimeout(timer);
        unsub = events.subscribe(payload.sub, sessionId, (event) => {
          if (ws.readyState === 1) ws.send(JSON.stringify(event));
        });
        ws.send(JSON.stringify({ type: 'ready', sessionId }));
      } catch {
        ws.close(4403, 'forbidden');
      }
    });

    ws.on('close', () => {
      clearTimeout(timer);
      unsub?.();
    });

    ws.on('error', () => {
      logger.warn('WebSocket error isolated from other tenants');
    });
  });

  return wss;
}
