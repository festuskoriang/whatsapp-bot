# StatusHub WhatsApp infrastructure

## What existed before this work

The repository is two products in one workspace:

1. **Toxic-MD (repo root)** — a single-tenant WhatsApp bot. It stores one global `currentSock`, uses `useMultiFileAuthState('./Session')`, and is not a customer dashboard. That bot was **not rewritten**.
2. **StatusHub (`statushub/`)** — previously a stub Express server (`/api/health` only) with JWT/Postgres dependencies declared but unused. There was **no** user table, subscription engine, or WhatsApp manager.

TECHNICAL.md describes a Python Camoufox status checker that is **not present** in this workspace.

## What was implemented

StatusHub now runs as an independent Node.js app under `statushub/server` with a static dashboard in `statushub/client`.

```
Customer browser  →  Express + JWT  →  ConnectionRegistry[userId:sessionId]
                                         ├─ TenantConnection (lifecycle)
                                         ├─ AES-256-GCM SQLite auth DB
                                         └─ TenantEventBus (SSE + WebSocket)
Application data  →  SQLite (default) or PostgreSQL (DATABASE_URL)
Session secrets   →  wrapped keys in application DB (never inside auth.sqlite)
```

Each customer session has its own:

- socket handle
- encrypted `auth.sqlite`
- connection state
- reconnection loop
- pairing lock
- event bus

There is no global WhatsApp socket in StatusHub.

## Baileys

Pinned to **baileys 7.0.2** (`161a8bf3096a6e1096035bd9b0b065594edf2140`).

Official Baileys 7.0.2 **does not** export `useSQLiteAuthState` or `encryptionKey`. StatusHub implements encrypted SQLite against the documented `AuthenticationState` interface (`creds`, `keys.get`, `keys.set`, `saveCreds`).

The floating `github:xhclintohn/Baileys#test` branch used by Toxic-MD is **not** used here.

Toxic-MD patches (`event-buffer` null key, usync timeout) stay in the root bot only. They mutate `node_modules` and assume a single process.

## Encryption

- Algorithm: AES-256-GCM, 32-byte session key, 12-byte IV, 16-byte tag.
- Session keys are generated per session and wrapped with `SESSION_MASTER_KEY`.
- Wrapped keys live in `session_secrets`. Ciphertext lives in `auth.sqlite`.
- APIs never return creds, keys, QR raw payloads in logs, or another tenant's QR/pairing code.

## Subscriptions

StatusHub had no billing product. A compatible layer was added:

- New users get `DEFAULT_PLAN` (free = 1 session, pro = 5).
- Expired/canceled plans cannot start new live connections.
- `invoice.payment_failed` marks `past_due` and **does not** delete WhatsApp auth data.
- Existing Toxic-MD trial checks against `hosting.toxicx.tech` were left unchanged.

## Isolation model

In-process registry with per-session try/catch and separate EventEmitters. Optional `WHATSAPP_USE_WORKERS=true` spawns a watchdog worker per session. Horizontal scaling of live sockets needs sticky processes or a future broker; Redis was **not** added because this repo had none.

## Privacy

Message handlers emit metadata only (`chatType`, `hasMedia`, `fromMe`). View-once recovery and privacy bypasses are not implemented.
