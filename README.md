# Krikbuzz Live

A real-time, mobile-first cricket Match Centre with ball-by-ball WebSocket streaming, reconnect replay, over-by-over fan predictions, live leaderboard, moderated fan chat, and grounded AI commentary / Q&A powered by Gemini.

## Architecture

```text
+-----------------------------------+
|  Frontend (React + Vite + TW)     |
|  - Sticky Scoreboard Header       |
|  - Live Feed (WS + lastSeq)       |
|  - Predict & Rank                 |
|  - Fan Chat                       |
|  - Ask Match (AI Q&A)             |
+----------------+------------------+
                 |
       HTTP REST |  WebSocket (/ws?matchId=demo&since=<seq>)
                 v
+----------------+------------------+
|  Backend (Node.js + Express + ws) |
|  - routes/   (auth, matches)      |
|  - middleware/ (JWT, RBAC)        |
|  - services/                      |
|      * simulator.js (3s tick)     |
|      * scoreboard.js              |
|      * wsHub.js (replay+fanout)   |
|      * predictions.js (10/3/0)    |
|      * chat.js (5/10s + mod)      |
|      * ai.js (Gemini)             |
+-------+------------------+--------+
        |                  |
        v                  v
+-------+-------+   +------+--------+
|  PostgreSQL   |   |  Gemini API   |
|  - users      |   |  - 1-line     |
|  - matches    |   |    commentary |
|  - balls      |   |  - grounded   |
|  - predictions|   |    match Q&A  |
|  - chat_msgs  |   +---------------+
+---------------+
```

## Local Setup

### 1. Prerequisites
- Node.js 20+ (tested on Node v22)
- PostgreSQL 14+
- Optional: a Gemini API key (if omitted, AI commentary uses deterministic fallback lines)

### 2. Environment Variables
Copy the root `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

```env
PORT=8000
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/krikbuzz_live
JWT_SECRET=replace-with-a-long-random-secret
GEMINI_API_KEY=your-gemini-api-key
GEMINI_MODEL=gemini-3.5-flash-lite
FRONTEND_URL=http://localhost:5173
```

### 3. Database & Backend
```bash
cd backend
npm install
npm run db:init   # Creates tables: users, matches, balls, predictions, chat_messages
npm run dev       # Starts API + WS server on http://localhost:8000 and seeds match 'demo'
```

Run the backend unit tests:
```bash
cd backend
npm test
```

Run the 50-client WebSocket load test (with backend running):
```bash
node backend/scripts/ws-load-test.js
```

### 4. Frontend
```bash
cd frontend
cp .env.example .env
npm install
npm run dev       # Starts Vite dev server on http://localhost:5173
```

---

## API Contract

| Method | Path | Auth | Request Body / Query | Response |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | — | `{ status: "ok" }` |
| `POST` | `/api/auth/signup` | Public | `{ name, email, password }` | `201` `{ token, user }` (role hardcoded to `'fan'`) |
| `POST` | `/api/auth/login` | Public | `{ email, password }` | `200` `{ token, user }` |
| `GET` | `/api/matches` | Public | — | `200` `{ matches: [{ ...match, scoreboard }] }` |
| `GET` | `/api/matches/:id/balls` | Public | `?since=<seq>` (default `0`) | `200` `{ balls: [...] }` sorted by `seq ASC` |
| `POST` | `/api/matches/:id/simulate` | Admin (`requireAuth` + `requireAdmin`) | — | `201` `{ ball, scoreboard }` (`403` for fans) |
| `POST` | `/api/matches/:id/predictions` | Bearer JWT | `{ innings, over, bucket }` (`'0-5' \| '6-10' \| '11+'`) | `201` `{ prediction }` (`409` if locked or duplicate) |
| `GET` | `/api/matches/:id/leaderboard` | Public | — | `200` `{ leaderboard: [{ userId, name, totalPoints, correctCount }] }` |
| `POST` | `/api/matches/:id/chat` | Bearer JWT | `{ text }` | `201` `{ message }` (`422` moderated, `429` rate limit) |
| `POST` | `/api/matches/:id/ask` | Bearer JWT | `{ question }` | `200` `{ answer }` |
| `WS` | `/ws` | Public | `?matchId=<id>&since=<seq>` | Streams `ball`, `commentary_update`, `leaderboard_update`, `chat` |

---

## Key Design Decisions

### 1. Reconnect Replay Guarantee
Every ball inserted for a match receives a strictly increasing integer `seq` (`UNIQUE (match_id, seq)`) assigned inside a transaction with `SELECT ... FOR UPDATE` on the match row. The frontend persists `lastSeq` in `localStorage` and reconnects to `/ws?matchId=demo&since=<lastSeq>` with exponential backoff (`1s` → `16s`). On the server, `wsHub.js` registers the socket in its subscriber `Map` **before** running the replay query, buffers any live balls arriving mid-replay, sends missed balls in ascending `seq` order, then flushes buffered live balls deduplicated by `seq > lastSentSeq`.

### 2. AI Anti-Hallucination Grounding
- **Commentary** runs asynchronously after the ball is committed and broadcast to `/ws`, so Gemini latency never stalls the live feed. If the API key is missing or the request fails, a clean deterministic fallback line is saved and broadcast.
- **Ask the Match** (`POST /api/matches/:id/ask`) computes a structured stats snapshot directly from PostgreSQL `balls` (score, wickets, overs, run rate, batter-wise and bowler-wise stats, top scorer, top wicket-taker, last 12 balls) and instructs the model to answer **only** from that JSON and refuse out-of-scope questions.

### 3. Scaling to 100k Fans (What Breaks First & Fix)
A single Node.js process holds WebSocket connections and in-memory subscriber `Map`s in one event loop, and `chat.js` keeps rate-limit timestamps in local memory. At ~100k concurrent fans:
1. **Single-node memory/FD & broadcast bottleneck:** one process cannot fan out to 100k sockets simultaneously without latency spikes.
2. **In-memory rate limiting & replay queries:** local `Map` rate limits diverge across replicas, and a mass reconnect storm hits PostgreSQL with 100k concurrent `SELECT ... FROM balls WHERE seq > $2` queries.

**Fix:**
- Place multiple stateless WS/API nodes behind a load balancer and use **Redis Pub/Sub** to fan out `ball`, `commentary_update`, `leaderboard_update`, and `chat` events across all nodes (each node serializes once and writes to its local sockets).
- Move chat rate limiting to **Redis** (`INCR`/`EXPIRE` or sliding window).
- Cache recent balls in a **Redis Stream/List** (or read replicas) so reconnect replays avoid hammering the primary PostgreSQL instance.
