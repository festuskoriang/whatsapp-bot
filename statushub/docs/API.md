# StatusHub API

All WhatsApp routes require `Authorization: Bearer <token>`.
Every session ID is owned by the authenticated user. Foreign IDs return `404`.

## Auth

- `POST /api/auth/register` `{ email, password }`
- `POST /api/auth/login` `{ email, password }`
- `GET /api/me`

## WhatsApp

- `POST /api/whatsapp/connect` `{ sessionId? }` — create or start a session
- `POST /api/whatsapp/pair` `{ sessionId, phoneNumber }`
- `GET /api/whatsapp/status?sessionId=`
- `GET /api/whatsapp/qr?sessionId=` — data URL for the owner only
- `POST /api/whatsapp/reconnect` `{ sessionId }`
- `POST /api/whatsapp/disconnect` `{ sessionId }` — keeps encrypted auth
- `DELETE /api/whatsapp/session?sessionId=` — secure delete
- `GET /api/whatsapp/sessions`
- `GET /api/whatsapp/events?sessionId=` — SSE
- `WS /api/whatsapp/ws` first message `{ type: "auth", token, sessionId }`

## Billing

- `POST /api/billing/stripe-webhook` — updates subscription status only; never deletes auth databases
