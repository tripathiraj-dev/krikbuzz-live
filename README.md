# Krikbuzz Live

A real-time, mobile-first cricket Match Centre featuring ball-by-ball WebSocket streaming, reconnect replay, over-by-over fan predictions, live leaderboard, moderated fan chat, and grounded AI commentary / Q&A powered by Gemini.

> Detailed design notes, data model, replay mechanics, anti-hallucination grounding, and 100k-fan scaling plan live in [ARCHITECTURE.md](./ARCHITECTURE.md).
>
> **Live Backend (Render):** `https://krikbuzz-live-vhlu.onrender.com` (Health: [`/api/health`](https://krikbuzz-live-vhlu.onrender.com/api/health) • WebSocket: `wss://krikbuzz-live-vhlu.onrender.com/ws?matchId=demo&since=0`)

## Feature Status Checklist (M1–M7)

| Milestone | Status | Summary |
| :--- | :---: | :--- |
| **M1 — Auth & RBAC** | Done | Signup (always `'fan'`), login, Bearer JWT, `requireAuth` / `requireAdmin` (`403` for non-admin on `/simulate`) |
| **M2 — Match Engine & Replay** | Done | Always-live `demo` match (`India` vs `Australia`), legal-ball overs math (wides/noballs excluded), 3s simulator looping strictly across innings 1–2, `GET /api/matches/:id/balls?since=<seq>` |
| **M3 — Native WebSocket Hub** | Done | `/ws?matchId=<id>&since=<seq>`, buffer-during-replay deduplication, single-`JSON.stringify` broadcast (`<1s`), 50-client load script |
| **M4 — Predictions & Leaderboard** | Done | `0-5` / `6-10` / `11+` over predictions, locked once over starts (`409`), 1 per fan per over (`409`), `10`/`3`/`0` scoring hook, live `leaderboard_update` |
| **M5 — Moderated Fan Chat** | Done | Realtime chat over `/ws`, 5 msgs / 10s rate limit (`429`), keyword moderation (`422`) |
| **M6 — AI Commentary & Q&A** | Done | Non-blocking 1-line commentary with Gemini 429 cooldown + deterministic fallback; DB-grounded `POST /api/matches/:id/ask` refusing out-of-scope questions |
| **M7 — Mobile-First UI, Tests & Docs** | Done | React/Vite/Tailwind dark slate-emerald UI (`375px` ready), `node:test` suite (`6/6`), `ARCHITECTURE.md`, `README.md`, `.env.example` |

---

## Local Setup

### 1. Prerequisites
- Node.js 20+ (tested on Node v22)
- PostgreSQL 14+ (local or Neon serverless Postgres)
- Optional: Gemini API key (if omitted or rate-limited, commentary uses deterministic fallback lines)

### 2. Environment Variables (`.env.example`)
Copy `.env.example` to `.env` at the repo root and replace placeholders with your real values (never commit `.env`):

```bash
cp .env.example .env
```

```env
PORT=8000
SIMULATOR_INTERVAL_MS=3000
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/krikbuzz_live
JWT_SECRET=replace-with-a-long-random-secret
GEMINI_API_KEY=your-gemini-api-key
GEMINI_MODEL=gemini-3.5-flash-lite
FRONTEND_URL=http://localhost:5173
```

For the frontend:
```bash
cd frontend
cp .env.example .env
```

```env
VITE_API_URL=http://localhost:8000
VITE_WS_URL=ws://localhost:8000
```

### 3. Database & Backend
```bash
cd backend
npm install
npm run db:init   # Creates users, matches, balls, predictions, chat_messages
npm run dev       # Starts API + WS server on http://localhost:8000 and seeds match 'demo'
```

### 4. Frontend
```bash
cd frontend
npm install
npm run dev       # Starts Vite dev server on http://localhost:5173
```

### 5. Tests & Load Script
```bash
# Backend unit tests (node:test)
cd backend && npm test

# Frontend production build
cd frontend && npm run build

# 50-client WebSocket fan-out latency test (requires running backend + DB)
node backend/scripts/ws-load-test.js
```

---

## Demo / Test Accounts (Fan & Admin Roles)

For security, `POST /api/auth/signup` **always** assigns `role = 'fan'` and ignores any `role` field in the request body.

- **Fan account:** Sign up directly through the UI (`Sign in` → `Sign up`) or via `POST /api/auth/signup`.
- **Admin account:** Sign up as a normal user first, then promote that account in PostgreSQL:
  ```sql
  UPDATE users SET role = 'admin' WHERE email = 'admin@example.com';
  ```
  Log in again to obtain a JWT carrying `"role": "admin"` for testing `POST /api/matches/demo/simulate`.

---

## API & WebSocket Contract

| Method | Path | Auth | Request Body / Query | Response |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | — | `200` `{ status: "ok" }` |
| `POST` | `/api/auth/signup` | Public | `{ name, email, password }` | `201` `{ token, user }` (role hardcoded `'fan'`) |
| `POST` | `/api/auth/login` | Public | `{ email, password }` | `200` `{ token, user }` |
| `GET` | `/api/matches` | Public | — | `200` `{ matches: [{ ...match, scoreboard }] }` |
| `GET` | `/api/matches/:id/balls` | Public | `?since=<seq>` (default `0`) | `200` `{ balls: [...] }` ordered by `seq ASC` |
| `POST` | `/api/matches/:id/simulate` | Admin (`requireAuth` + `requireAdmin`) | — | `201` `{ ball, scoreboard }` (`401` unauth, `403` fan) |
| `POST` | `/api/matches/:id/predictions` | Bearer JWT | `{ innings, over, bucket }` (`'0-5' \| '6-10' \| '11+'`) | `201` `{ prediction }` (`409` locked or duplicate) |
| `GET` | `/api/matches/:id/leaderboard` | Public | — | `200` `{ leaderboard: [{ userId, name, totalPoints, correctCount }] }` |
| `GET` | `/api/matches/:id/chat` | Public | — | `200` `{ messages: [...] }` (recent chat history) |
| `POST` | `/api/matches/:id/chat` | Bearer JWT | `{ text }` | `201` `{ message }` (`422` AI/keyword moderation, `429` >5/10s) |
| `POST` | `/api/matches/:id/ask` | Bearer JWT | `{ question }` | `200` `{ answer }` (DB-grounded stats only) |
| `WS` | `/ws` | Public | `?matchId=<id>&since=<seq>` | Emits `ball`, `commentary_update`, `leaderboard_update`, `chat`, `match_reset` |

---

## AI Usage Log

- **Gemini API (`gemini-3.5-flash-lite`)** is used at runtime for:
  1. **Non-blocking 1-line commentary:** triggered asynchronously after each ball is committed and broadcast; protected by a 10-second in-memory HTTP `429` cooldown with deterministic fallback commentary.
  2. **Grounded Match Q&A (`POST /api/matches/:id/ask`):** strictly constrained to a JSON stats snapshot computed from PostgreSQL `balls`, refusing out-of-scope questions.
- **AI coding assistance:** Used during development to scaffold modular backend/frontend files, unit tests (`node:test`), and documentation (`README.md`, `ARCHITECTURE.md`). All generated code was verified against automated tests and production builds.
