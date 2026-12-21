const { WebSocketServer, WebSocket } = require('ws');
const pool = require('../db/pool');

// Map<matchId, Set<{ ws, replaying, buffer, lastSentSeq, closed }>>
const subscribers = new Map();
let wss = null;

function addSubscriber(matchId, entry) {
  let set = subscribers.get(matchId);
  if (!set) {
    set = new Set();
    subscribers.set(matchId, set);
  }
  set.add(entry);
}

function removeSubscriber(matchId, entry) {
  entry.closed = true;
  entry.buffer.length = 0;
  const set = subscribers.get(matchId);
  if (!set) {
    return;
  }
  set.delete(entry);
  if (set.size === 0) {
    subscribers.delete(matchId);
  }
}

function safeSend(matchId, entry, payload) {
  if (entry.closed || entry.ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    entry.ws.send(payload);
    return true;
  } catch (_err) {
    removeSubscriber(matchId, entry);
    return false;
  }
}

function broadcastBall(matchId, ball, scoreboard) {
  const set = subscribers.get(matchId);
  if (!set || set.size === 0) {
    return 0;
  }

  const seq = Number(ball.seq);
  // Stringify once per broadcast and share across all subscribers.
  const payload = JSON.stringify({
    type: 'ball',
    ...ball,
    seq,
    scoreboard,
  });

  let delivered = 0;
  for (const entry of Array.from(set)) {
    if (entry.closed || entry.ws.readyState !== WebSocket.OPEN) {
      removeSubscriber(matchId, entry);
      continue;
    }

    if (entry.replaying) {
      entry.buffer.push({ seq, payload });
      continue;
    }

    if (seq > entry.lastSentSeq) {
      if (safeSend(matchId, entry, payload)) {
        entry.lastSentSeq = seq;
        delivered += 1;
      }
    }
  }

  return delivered;
}

function broadcastEvent(matchId, event) {
  const set = subscribers.get(matchId);
  if (!set || set.size === 0) {
    return 0;
  }

  const payload = JSON.stringify(event);
  let delivered = 0;
  for (const entry of Array.from(set)) {
    if (entry.closed || entry.ws.readyState !== WebSocket.OPEN) {
      removeSubscriber(matchId, entry);
      continue;
    }

    if (safeSend(matchId, entry, payload)) {
      delivered += 1;
    }
  }

  return delivered;
}

function parseConnectionParams(reqUrl) {
  const parsed = new URL(reqUrl || '/', 'http://localhost');
  const matchId = (parsed.searchParams.get('matchId') || '').trim();
  const rawSince = parsed.searchParams.get('since');

  if (!matchId) {
    return { error: 'Query parameter "matchId" is required' };
  }

  let since = 0;
  if (rawSince !== null && rawSince !== '') {
    if (!/^\d+$/.test(rawSince)) {
      return { error: 'Query parameter "since" must be a non-negative integer' };
    }
    since = Number(rawSince);
  }

  return { matchId, since };
}

async function handleConnection(ws, req) {
  const { matchId, since, error } = parseConnectionParams(req.url);
  if (error) {
    ws.close(1008, error);
    return;
  }

  const entry = {
    ws,
    replaying: true,
    buffer: [],
    lastSentSeq: since,
    closed: false,
  };

  // Register before the async replay query so live broadcasts are buffered rather than lost.
  addSubscriber(matchId, entry);

  const cleanup = () => removeSubscriber(matchId, entry);
  ws.on('close', cleanup);
  ws.on('error', cleanup);

  try {
    const { rows } = await pool.query(
      `SELECT id, match_id, innings, seq, over_number, ball_in_over,
              runs_batter, runs_extras, extra_type, is_wicket,
              is_legal_delivery, batter, bowler, commentary, created_at
       FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [matchId, since]
    );

    if (entry.closed || ws.readyState !== WebSocket.OPEN) {
      cleanup();
      return;
    }

    for (const ball of rows) {
      const seq = Number(ball.seq);
      if (seq > entry.lastSentSeq) {
        const payload = JSON.stringify({
          type: 'ball',
          ...ball,
          seq,
        });
        if (!safeSend(matchId, entry, payload)) {
          return;
        }
        entry.lastSentSeq = seq;
      }
    }

    // Flush any live balls buffered during replay in strict seq order, deduplicating overlaps.
    if (entry.buffer.length > 0) {
      entry.buffer.sort((a, b) => a.seq - b.seq);
      for (const item of entry.buffer) {
        if (item.seq > entry.lastSentSeq) {
          if (!safeSend(matchId, entry, item.payload)) {
            return;
          }
          entry.lastSentSeq = item.seq;
        }
      }
      entry.buffer.length = 0;
    }

    entry.replaying = false;
  } catch (err) {
    console.error(`WebSocket replay failed for match '${matchId}':`, err.message);
    cleanup();
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(1011, 'Failed to replay match balls');
    }
  }
}

function attachWsServer(server) {
  if (wss) {
    return wss;
  }

  wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', handleConnection);
  return wss;
}

function closeWsServer() {
  for (const [matchId, set] of Array.from(subscribers.entries())) {
    for (const entry of Array.from(set)) {
      removeSubscriber(matchId, entry);
      if (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING) {
        entry.ws.close(1001, 'Server shutting down');
      }
    }
  }
  subscribers.clear();

  if (wss) {
    const activeWss = wss;
    wss = null;
    activeWss.close();
  }
}

function getSubscriberCount(matchId) {
  if (matchId !== undefined) {
    const set = subscribers.get(matchId);
    return set ? set.size : 0;
  }
  let total = 0;
  for (const set of subscribers.values()) {
    total += set.size;
  }
  return total;
}

module.exports = {
  attachWsServer,
  closeWsServer,
  broadcastBall,
  broadcastEvent,
  getSubscriberCount,
};
