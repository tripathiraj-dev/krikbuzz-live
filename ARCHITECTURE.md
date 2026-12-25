# Krikbuzz Live — Architecture & System Design

**Production Backend (Render):** `https://krikbuzz-live-vhlu.onrender.com` (`wss://krikbuzz-live-vhlu.onrender.com/ws`) • **Blueprint:** [render.yaml](./render.yaml)

## 1. System Architecture

```mermaid
flowchart LR
  subgraph Client["Frontend (React + Vite + Tailwind)"]
    UI["Mobile-First Match Centre\n(Live Feed, Predict & Rank, Fan Chat, Ask Match)"]
    LS["localStorage\n(JWT, user, lastSeq)"]
    WSClient["useMatchSocket Hook\n(Exponential Backoff + Dedup)"]
  end

  subgraph Backend["Backend (Node.js + Express + ws)"]
    API["Express REST API\n(/api/health, /api/auth, /api/matches/*)"]
    Auth["JWT & RBAC Middleware\n(requireAuth, requireAdmin)"]
    Sim["Ball Simulator\n(3s tick, innings 1-2 loop)"]
    Score["Scoreboard Service\n(legal-ball overs, CRR)"]
    Pred["Predictions & Scoring\n(10/3/0 over-end hook)"]
    Chat["Fan Chat Service\n(5/10s rate limit + moderation)"]
    Hub["WebSocket Hub (/ws)\n(Map<matchId, Set<client>>, replay + buffer)"]
    AI["AI Service\n(Gemini commentary + grounded Q&A)"]
  end

  DB[("Neon / PostgreSQL\n(users, matches, balls,\npredictions, chat_messages)")]
  Gemini["Gemini API\n(gemini-3.5-flash-lite)"]

  UI --> API
  UI <--> LS
  WSClient <-->|"WS /ws?matchId=demo&since=<seq>"| Hub
  API --> Auth
  API --> Score
  API --> Pred
  API --> Chat
  API --> AI
  API --> Sim
  Sim -->|"TXN + FOR UPDATE"| DB
  Sim -->|"broadcastBall (<1s)"| Hub
  Sim -.->|"async fire-and-forget"| AI
  AI -->|"grounding stats query"| DB
  AI <-->|"generateContent + 429 cooldown"| Gemini
  AI -.->|"commentary_update"| Hub
  Pred --> DB
  Pred -.->|"leaderboard_update"| Hub
  Chat --> DB
  Chat -.->|"chat"| Hub
  Hub -->|"replay seq > since"| DB
```

```text
+-----------------------------------+
|  React / Vite Client (Mobile-1st) |
|  - Scoreboard, Tabs, Auth Modal   |
|  - localStorage (JWT, lastSeq)    |
+--------+-----------------+--------+
         | REST            | WS (/ws?matchId=demo&since=<seq>)
         v                 v
+--------+-----------------+--------+       +-------------------+
|  Express API + Native ws Hub      | ----> |  Gemini API       |
|  - Auth/RBAC (fan, admin)         |       |  (1-line comm,    |
|  - Ball Simulator (every 3000ms)  |       |   grounded Q&A)   |
|  - Scoreboard, Predictions, Chat  |       +-------------------+
+-----------------+-----------------+
                  |
                  v
+-----------------+-----------------+
|  Neon / PostgreSQL                |
|  users, matches, balls,           |
|  predictions, chat_messages       |
+-----------------------------------+
```

---

## 2. Data Model (`backend/src/db/init.sql`)

| Table | Key Columns | Constraints & Indexes |
| :--- | :--- | :--- |
| **`users`** | `id` (SERIAL PK), `name`, `email`, `password_hash`, `role`, `created_at` | `email UNIQUE`, `CHECK (role IN ('fan', 'admin'))`, default `'fan'` |
| **`matches`** | `id` (TEXT PK), `team_a`, `team_b`, `status`, `current_innings`, `created_at` | Always-live match `demo` (`India` vs `Australia`) seeded idempotently on startup |
| **`balls`** | `id` (SERIAL PK), `match_id` (FK), `innings`, `seq`, `over_number`, `ball_in_over`, `runs_batter`, `runs_extras`, `extra_type`, `is_wicket`, `is_legal_delivery`, `batter`, `bowler`, `commentary`, `created_at` | `UNIQUE (match_id, seq)`, `idx_balls_match_innings_over (match_id, innings, over_number)` |
| **`predictions`** | `id` (SERIAL PK), `user_id` (FK), `match_id` (FK), `innings`, `over_number`, `bucket`, `points_awarded`, `created_at` | `CHECK (bucket IN ('0-5', '6-10', '11+'))`, `UNIQUE (user_id, match_id, innings, over_number)`, `idx_predictions_match_innings_over` |
| **`chat_messages`** | `id` (SERIAL PK), `match_id` (FK), `user_id` (FK), `text`, `created_at` | `idx_chat_messages_match_created_at (match_id, created_at)` |

All foreign keys use `ON DELETE CASCADE`.

---

## 3. Core Engineering Notes

### (a) Reconnect Replay & Deduplication (`since=<seq>`)
1. **Strictly increasing `seq`:** Each delivery is assigned `MAX(seq) + 1` inside a PostgreSQL transaction locking the match row (`SELECT ... FROM matches WHERE id = $1 FOR UPDATE`) and enforced by `UNIQUE (match_id, seq)`. Even when the `demo` simulator cycles from innings 2 back to innings 1 (or self-heals `current_innings > 2`), it captures `nextSeq` **before** clearing the previous cycle's rows so `seq` remains monotonically increasing.
2. **Client tracking:** `useMatchSocket.js` persists `lastSeq` in `localStorage` and reconnects to `/ws?matchId=demo&since=<lastSeq>` with exponential backoff (`1s` → `16s`), deduplicating incoming balls with a `Set` of seen `seq` values.
3. **Server buffer-then-replay (`wsHub.js`):** On connection, the server registers the socket in `Map<matchId, Set<entry>>` with `replaying: true` **before** querying PostgreSQL for `seq > since`. Any live balls broadcast while the replay query is in flight are appended to `entry.buffer`. After replaying missed balls in ascending `seq` order, buffered balls are sorted and flushed strictly where `seq > entry.lastSentSeq`.
4. **Broadcast efficiency:** `broadcastBall` and `broadcastEvent` call `JSON.stringify` **once** per broadcast and write the serialized string to every open subscriber for that `matchId`.

### (b) AI Anti-Hallucination Grounding & Free-Tier Resilience
- **Non-blocking commentary:** `simulator.js` commits and broadcasts the ball to `/ws` **first**, then invokes `generateAndBroadcastCommentary(insertedBall)` asynchronously (without `await`), keeping `/ws` ball delivery well under 1 second.
- **Gemini 15 RPM cooldown & fallback:** When Gemini returns HTTP `429`, `ai.js` sets a 10-second in-memory cooldown (`geminiCooldownUntil`) and immediately returns a clean deterministic fallback line (`buildFallbackCommentary`) while skipping outbound calls until the cooldown expires. Missing API keys also fall back cleanly without errors.
- **Grounded Q&A (`POST /api/matches/:id/ask`):** Before calling Gemini, the backend queries PostgreSQL `balls` and constructs a structured JSON snapshot (`score`, `wickets`, `overs`, `runRate`, `legalBalls` scoped strictly to `current_innings`, plus `batters`, `bowlers`, `topScorer`, `topWicketTaker`, and `last12Balls`). The system prompt strictly instructs the LLM: *"Answer ONLY using the provided JSON match stats. NEVER invent, guess, or estimate numbers. If the data cannot answer the question (e.g., player age, weather, other matches, future predictions), refuse clearly by saying the stored match data does not contain that information."*

### (c) What Breaks First at 100,000 Fans & Scaling Plan
On a single Node.js instance, the first bottlenecks under 100k concurrent fans are:
1. **Single-process WebSocket fan-out & memory/FD pressure:** One event loop holding 100k open sockets causes memory growth and GC pauses during broadcasts.
2. **Reconnect-storm read load on PostgreSQL:** A brief network blip triggering tens of thousands of simultaneous `SELECT ... FROM balls WHERE seq > $2` queries saturates primary DB connections.
3. **In-memory state divergence:** Per-process subscriber `Map`s, chat rate-limit timestamps, and Gemini cooldown flags do not share state across multiple backend replicas.

**Scaling Plan:**
- **Horizontal WS tier + Redis Pub/Sub:** Run multiple stateless API/WS nodes behind an L7 load balancer. Publish `ball`, `commentary_update`, `leaderboard_update`, `chat`, and `match_reset` events to Redis Pub/Sub so each node serializes once and fans out to its local sockets.
- **Replay cache & DB read replicas:** Serve `since=<seq>` replays from a Redis Stream/List for hot matches (falling back to PostgreSQL read replicas with PgBouncer connection pooling).
- **Micro-batching & backpressure:** Batch high-frequency chat broadcasts (e.g., 100–250ms windows) and drop slow consumers that exceed send-buffer thresholds so one slow client never stalls others.
- **Shared rate limiting:** Move chat sliding-window counters (`5 msgs / 10s`) to Redis (`INCR`/`EXPIRE` or Lua script) and enforce per-IP connection limits at the edge.

---

## 4. Key Trade-Offs Made
- **Native `ws` over Socket.IO:** Smaller payload/overhead and direct control over `since=<seq>` replay buffering and single-`JSON.stringify` fan-out, at the cost of implementing reconnect backoff and room `Map`s manually.
- **Single-cycle rolling reset for `demo`:** Cycling `demo` back to innings 1 (after innings 2) while keeping `seq` monotonic avoids unbounded innings (`INN 6`) and keeps active-innings stats clean, at the cost of clearing the previous cycle's balls/predictions on reset.
- **PostgreSQL `FOR UPDATE` locking for `seq`:** Guarantees gap-free ordering per match under concurrent simulator ticks and manual `/simulate` calls; for very high match write throughput, a per-match sequence or event log would scale further.
- **Deterministic keyword moderation & in-memory rate limiting:** Zero external dependency and instant `422`/`429` responses for single-node MVP; production multi-node deployments should move rate limits to Redis and layer ML/perspective moderation asynchronously.
