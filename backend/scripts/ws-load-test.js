const { WebSocket } = require('ws');

const WS_BASE_URL = process.env.WS_URL || 'ws://localhost:8000';
const MATCH_ID = process.env.MATCH_ID || 'demo';
const SINCE = process.env.SINCE || '0';
const CLIENT_COUNT = Number(process.env.CLIENTS) || 50;
const DURATION_MS = Number(process.env.DURATION_MS) || 15000;

const targetUrl = `${WS_BASE_URL}/ws?matchId=${encodeURIComponent(MATCH_ID)}&since=${encodeURIComponent(SINCE)}`;

const clients = [];
const perSeq = new Map(); // seq -> { firstAt, createdAtMs, latencies, fanoutTimes, printed }
let openCount = 0;
let errorCount = 0;
let duplicateCount = 0;
const seenPerClient = Array.from({ length: CLIENT_COUNT }, () => new Set());

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function formatMs(ms) {
  return `${ms.toFixed(1)}ms`;
}

function printSeqStats(seq, stats) {
  if (stats.printed || stats.latencies.length === 0) {
    return;
  }
  stats.printed = true;

  const fanoutMax = Math.max(...stats.fanoutTimes);
  const fanoutAvg = stats.fanoutTimes.reduce((a, b) => a + b, 0) / stats.fanoutTimes.length;
  const fanoutP95 = percentile(stats.fanoutTimes, 95);

  const e2eAvg = stats.latencies.reduce((a, b) => a + b, 0) / stats.latencies.length;
  const e2eP95 = percentile(stats.latencies, 95);
  const e2eMax = Math.max(...stats.latencies);

  const kind = stats.isLive ? 'LIVE' : 'REPLAY';
  console.log(
    `[seq=${seq} ${kind}] delivered=${stats.fanoutTimes.length}/${CLIENT_COUNT}` +
      ` | fanout avg=${formatMs(fanoutAvg)} p95=${formatMs(fanoutP95)} max=${formatMs(fanoutMax)}` +
      ` | since-created avg=${formatMs(e2eAvg)} p95=${formatMs(e2eP95)} max=${formatMs(e2eMax)}`
  );
}

console.log(`Opening ${CLIENT_COUNT} WebSocket clients to ${targetUrl} for ${DURATION_MS}ms...`);

for (let i = 0; i < CLIENT_COUNT; i += 1) {
  const ws = new WebSocket(targetUrl);
  clients.push(ws);

  ws.on('open', () => {
    openCount += 1;
    if (openCount === CLIENT_COUNT) {
      console.log(`All ${CLIENT_COUNT} clients connected.`);
    }
  });

  ws.on('message', (raw) => {
    const receivedAt = performance.now();
    const wallNow = Date.now();
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (_err) {
      return;
    }

    if (msg.type !== 'ball' || typeof msg.seq !== 'number') {
      return;
    }

    if (seenPerClient[i].has(msg.seq)) {
      duplicateCount += 1;
      console.warn(`Duplicate seq=${msg.seq} received by client ${i}`);
      return;
    }
    seenPerClient[i].add(msg.seq);

    let stats = perSeq.get(msg.seq);
    if (!stats) {
      const createdAtMs = msg.created_at ? Date.parse(msg.created_at) : wallNow;
      stats = {
        firstAt: receivedAt,
        createdAtMs,
        isLive: Boolean(msg.scoreboard),
        fanoutTimes: [],
        latencies: [],
        printed: false,
      };
      perSeq.set(msg.seq, stats);
    }

    stats.fanoutTimes.push(receivedAt - stats.firstAt);
    stats.latencies.push(Math.max(0, wallNow - stats.createdAtMs));

    if (stats.fanoutTimes.length === CLIENT_COUNT) {
      printSeqStats(msg.seq, stats);
    }
  });

  ws.on('error', (err) => {
    errorCount += 1;
    console.error(`Client ${i} error:`, err.message);
  });
}

setTimeout(() => {
  console.log('\n--- Summary ---');
  const seqs = Array.from(perSeq.keys()).sort((a, b) => a - b);
  for (const seq of seqs) {
    printSeqStats(seq, perSeq.get(seq));
  }
  console.log(
    `Connected peak=${openCount}/${CLIENT_COUNT}, unique balls seen=${seqs.length}, duplicates=${duplicateCount}, errors=${errorCount}`
  );

  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }
}, DURATION_MS);
