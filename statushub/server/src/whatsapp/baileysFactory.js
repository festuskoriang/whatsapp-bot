import { logger } from '../logger.js';

export const PINNED_BAILEYS = {
  package: 'baileys',
  version: '7.0.2',
  commit: '161a8bf3096a6e1096035bd9b0b065594edf2140',
  notes: [
    'Official WhiskeySockets Baileys v7.0.2 does not export useSQLiteAuthState or an encryptionKey option.',
    'StatusHub implements encrypted SQLite auth against the AuthenticationState interface (creds + keys.get/set).',
    'Toxic-MD patches (event-buffer null key, usync timeout, placeholder resend) are not applied here; they target a different fork and a global single-bot process.',
    'The xhclintohn/Baileys#test floating branch is not used. Version is pinned.'
  ]
};

export async function loadBaileys() {
  try {
    const mod = await import('baileys');
    return mod.default?.makeWASocket ? mod : (mod.default || mod);
  } catch (err) {
    const error = new Error('Baileys is not installed. Run npm install in statushub/server.');
    error.code = 'BAILEYS_MISSING';
    error.cause = err;
    throw error;
  }
}

export async function defaultSocketFactory({ auth, logger: sockLogger, version }) {
  const baileys = await loadBaileys();
  const makeWASocket = baileys.makeWASocket || baileys.default;
  const { makeCacheableSignalKeyStore, Browsers, fetchLatestBaileysVersion } = baileys;
  let waVersion = version;
  if (!waVersion && typeof fetchLatestBaileysVersion === 'function') {
    try {
      const fetched = await fetchLatestBaileysVersion();
      waVersion = fetched.version;
    } catch {
      waVersion = [2, 3000, 1027934701];
    }
  }
  const pinoSilent = { level: 'silent' };
  const sock = makeWASocket({
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 25000,
    generateHighQualityLinkPreview: false,
    emitOwnEvents: false,
    fireInitQueries: true,
    retryRequestDelayMs: 250,
    maxMsgRetryCount: 5,
    version: waVersion,
    browser: Browsers?.ubuntu?.('Chrome') || ['StatusHub', 'Chrome', '1.0'],
    logger: sockLogger || { level: 'silent', child: () => ({ level: 'silent', info() {}, error() {}, warn() {}, debug() {}, trace() {} }) },
    auth: {
      creds: auth.state.creds,
      keys: typeof makeCacheableSignalKeyStore === 'function'
        ? makeCacheableSignalKeyStore(auth.state.keys, { level: 'silent', child: () => pinoSilent })
        : auth.state.keys
    }
  });
  logger.info('Created Baileys socket', { baileys: PINNED_BAILEYS.version });
  return sock;
}

export function createMockSocketFactory(controller) {
  return async () => {
    const { EventEmitter } = await import('node:events');
    const ev = new EventEmitter();
    const ws = new EventEmitter();
    ws.readyState = 1;
    ws.close = () => { ws.readyState = 3; };
    const sock = {
      ev,
      ws,
      user: controller.user || null,
      async requestPairingCode(phone) {
        controller.lastPairPhone = phone;
        return controller.pairingCode || '1234-5678';
      },
      async logout() {
        controller.loggedOut = true;
        ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } });
      },
      async end() {
        controller.ended = true;
        ws.readyState = 3;
      }
    };
    controller.sockets.push(sock);
    if (controller.autoQr) {
      queueMicrotask(() => ev.emit('connection.update', { qr: controller.autoQr, connection: 'connecting' }));
    }
    if (controller.autoConnect) {
      queueMicrotask(() => {
        sock.user = controller.user || { id: '254700000000:1@s.whatsapp.net' };
        ev.emit('connection.update', { connection: 'open' });
      });
    }
    return sock;
  };
}
