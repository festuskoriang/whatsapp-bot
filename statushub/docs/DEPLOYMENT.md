# StatusHub deployment

## Requirements

- Node.js 22+ (developed against Node 26.13)
- Writable persistent disk for `STATUSHUB_DATA_DIR` (ephemeral filesystems will drop WhatsApp sessions)
- Optional PostgreSQL if `DATABASE_URL` is set

## Environment variables

| Name | Required | Purpose |
| --- | --- | --- |
| `PORT` | no | HTTP port (default `5000`) |
| `NODE_ENV` | yes in prod | Set `production` to require real secrets |
| `JWT_SECRET` | yes in prod | Signs customer tokens |
| `SESSION_MASTER_KEY` | yes in prod | Wraps per-session AES keys |
| `DATABASE_URL` | no | PostgreSQL URL; otherwise local SQLite `data/app.sqlite` |
| `STATUSHUB_DATA_DIR` | no | Root for app db, sessions, backups |
| `WHATSAPP_SESSION_ROOT` | no | Per-tenant auth databases |
| `WHATSAPP_BACKUP_ROOT` | no | Encrypted sqlite copies |
| `CORS_ORIGIN` | no | Allowed browser origin |
| `JWT_EXPIRES_IN` | no | Default `7d` |
| `DEFAULT_PLAN` | no | `free` or `pro` |
| `FREE_MAX_SESSIONS` | no | Default `1` |
| `PRO_MAX_SESSIONS` | no | Default `5` |
| `WA_MAX_RECONNECT_ATTEMPTS` | no | Default `10` |
| `WA_PAIRING_TIMEOUT_MS` | no | Default `120000` |
| `WA_QR_TTL_MS` | no | Default `60000` |
| `WA_RECOVER_ON_START` | no | Resume sockets after process start |
| `WHATSAPP_USE_WORKERS` | no | Spawn watchdog workers |
| `STRIPE_WEBHOOK_SECRET` | no | Shared secret for `/api/billing/stripe-webhook` |
| `PUBLIC_BASE_URL` | no | Public URL of this API |

Do not put WhatsApp credentials in env vars. Do not reuse Toxic-MD `SESSION` / `session.json`.

## Run

```bash
cd statushub/server
cp .env.example .env
npm install
npm test
npm start
```

Open `http://localhost:5000`.

## Persistence and permissions

- Session files: `data/sessions/<userId>/<sessionId>/auth.sqlite`
- On Unix, directories are created `0700` and sqlite files `0600` when the OS allows it
- Backups are copies of already-encrypted sqlite files
- Do not serve `data/` as static files
- On Railway/Render/Heroku ephemeral disks, attach a volume or sessions vanish on restart

## Health

`GET /api/health` reports process, database, and aggregate socket counts. It does not list customers.

## Graceful shutdown

SIGINT/SIGTERM close HTTP, disconnect sockets **without logout**, and close databases so WhatsApp auth remains for recovery.
