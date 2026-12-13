import { parentPort, workerData } from 'node:worker_threads';

/**
 * Isolation worker.
 * The API process keeps the ConnectionRegistry in-memory by default.
 * When WHATSAPP_USE_WORKERS=true, a worker is spawned per session so a
 * native crash in one tenant can be observed without immediately tearing
 * down the HTTP process. Auth SQLite files stay on disk for recovery.
 */
const { userId, sessionId } = workerData || {};

parentPort?.postMessage({ type: 'ready', userId, sessionId });

process.on('uncaughtException', (err) => {
  parentPort?.postMessage({ type: 'crash', message: String(err.message || err) });
});

process.on('unhandledRejection', (err) => {
  parentPort?.postMessage({ type: 'crash', message: String(err?.message || err) });
});
