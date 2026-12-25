const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebSocket } = require('ws');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret';

const pool = require('../src/db/pool');
const app = require('../src/app');
const { computeScoreboardFromBalls, formatOvers, calculateRunRate } = require('../src/services/scoreboard');
const { runsToBucket, calculatePredictionPoints } = require('../src/services/predictions');
const { postChatMessage, resetRateLimits } = require('../src/services/chat');
const { signToken } = require('../src/services/authService');
const { attachWsServer, closeWsServer } = require('../src/services/wsHub');
const { simulateNextBall } = require('../src/services/simulator');

test('legal-ball overs math excludes wides and noballs from overs', () => {
  const balls = [
    { runs_batter: 4, runs_extras: 0, is_wicket: false, is_legal_delivery: true },
    { runs_batter: 0, runs_extras: 1, extra_type: 'wide', is_wicket: false, is_legal_delivery: false },
    { runs_batter: 1, runs_extras: 1, extra_type: 'noball', is_wicket: false, is_legal_delivery: false },
    { runs_batter: 0, runs_extras: 0, is_wicket: true, is_legal_delivery: true },
    { runs_batter: 6, runs_extras: 0, is_wicket: false, is_legal_delivery: true },
    { runs_batter: 1, runs_extras: 0, is_wicket: false, is_legal_delivery: true },
    { runs_batter: 2, runs_extras: 0, is_wicket: false, is_legal_delivery: true },
    { runs_batter: 0, runs_extras: 0, is_wicket: false, is_legal_delivery: true },
    { runs_batter: 1, runs_extras: 0, is_wicket: false, is_legal_delivery: true },
  ];

  const sb = computeScoreboardFromBalls(balls);
  assert.equal(sb.runs, 17);
  assert.equal(sb.wickets, 1);
  assert.equal(sb.legalBalls, 7);
  assert.equal(sb.overs, '1.1');
  assert.equal(sb.runRate, Number((17 / (7 / 6)).toFixed(2)));
  assert.equal(formatOvers(6), '1.0');
  assert.equal(calculateRunRate(10, 0), 0);
});

test('prediction bucket mapping and 10/3/0 scoring logic', () => {
  assert.equal(runsToBucket(0), '0-5');
  assert.equal(runsToBucket(5), '0-5');
  assert.equal(runsToBucket(6), '6-10');
  assert.equal(runsToBucket(10), '6-10');
  assert.equal(runsToBucket(11), '11+');
  assert.equal(runsToBucket(24), '11+');

  // Exact matches -> 10
  assert.equal(calculatePredictionPoints('0-5', '0-5'), 10);
  assert.equal(calculatePredictionPoints('6-10', '6-10'), 10);
  assert.equal(calculatePredictionPoints('11+', '11+'), 10);

  // Adjacent buckets -> 3
  assert.equal(calculatePredictionPoints('0-5', '6-10'), 3);
  assert.equal(calculatePredictionPoints('6-10', '0-5'), 3);
  assert.equal(calculatePredictionPoints('6-10', '11+'), 3);
  assert.equal(calculatePredictionPoints('11+', '6-10'), 3);

  // Opposite buckets -> 0
  assert.equal(calculatePredictionPoints('0-5', '11+'), 0);
  assert.equal(calculatePredictionPoints('11+', '0-5'), 0);
});

test('WebSocket reconnect replay returns missed balls in ascending seq order', async () => {
  const origQuery = pool.query;
  const sampleBalls = [1, 2, 3, 4].map((seq) => ({
    id: seq,
    match_id: 'demo',
    innings: 1,
    seq,
    over_number: 1,
    ball_in_over: seq,
    runs_batter: 1,
    runs_extras: 0,
    extra_type: null,
    is_wicket: false,
    is_legal_delivery: true,
    batter: 'Virat Kohli',
    bowler: 'Pat Cummins',
    commentary: `Ball ${seq}`,
    created_at: new Date().toISOString(),
  }));

  pool.query = async (sql, params) => {
    if (sql.includes('FROM balls') && sql.includes('seq > $2')) {
      return {
        rows: sampleBalls.filter((b) => b.match_id === params[0] && b.seq > params[1]),
      };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };

  const server = http.createServer(app);
  attachWsServer(server);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=2`);
    const received = await new Promise((resolve, reject) => {
      const msgs = [];
      const timer = setTimeout(() => reject(new Error('Timed out waiting for replay')), 2000);
      ws.on('message', (raw) => {
        msgs.push(JSON.parse(raw.toString()));
        if (msgs.length === 2) {
          clearTimeout(timer);
          resolve(msgs);
        }
      });
      ws.on('error', reject);
    });
    ws.close();

    assert.deepEqual(
      received.map((m) => m.seq),
      [3, 4]
    );
    assert.equal(received[0].type, 'ball');
    assert.equal(received[1].type, 'ball');
  } finally {
    pool.query = origQuery;
    closeWsServer();
    server.close();
  }
});

test('chat rate limiter rejects the 6th message within 10 seconds with 429', async () => {
  const origQuery = pool.query;
  resetRateLimits();

  pool.query = async (sql, params) => {
    if (sql.includes('SELECT id FROM matches')) {
      return { rows: [{ id: params[0] }] };
    }
    return {
      rows: [
        {
          id: Math.floor(Math.random() * 10000),
          match_id: params[0],
          user_id: params[1],
          text: params[2],
          created_at: new Date().toISOString(),
        },
      ],
    };
  };

  try {
    const user = { id: 77, name: 'Test Fan' };
    for (let i = 1; i <= 5; i += 1) {
      const msg = await postChatMessage({ matchId: 'demo', user, text: `Cheer ${i}` });
      assert.equal(msg.text, `Cheer ${i}`);
    }

    await assert.rejects(
      () => postChatMessage({ matchId: 'demo', user, text: 'Cheer 6' }),
      (err) => err.statusCode === 429
    );

    // Keyword moderation blocks abusive text with 422 even when Gemini is unavailable.
    await assert.rejects(
      () => postChatMessage({ matchId: 'demo', user: { id: 78, name: 'Other' }, text: 'this is spam' }),
      (err) => err.statusCode === 422
    );
  } finally {
    pool.query = origQuery;
    resetRateLimits();
  }
});

test('admin role guard rejects unauthenticated and fan users on POST /api/matches/:id/simulate', async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  const postSimulate = (headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/matches/demo/simulate', method: 'POST', headers },
        (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
        }
      );
      req.on('error', reject);
      req.end();
    });

  try {
    const unauth = await postSimulate();
    assert.equal(unauth.status, 401);

    const fanToken = signToken({ id: 1, email: 'fan@example.com', name: 'Fan', role: 'fan' });
    const fanRes = await postSimulate({ Authorization: `Bearer ${fanToken}` });
    assert.equal(fanRes.status, 403);
  } finally {
    server.close();
  }
});

test('simulator stays strictly in innings 1 and 2 and resets cleanly after innings 2 or >2', async () => {
  const origConnect = pool.connect;
  const origQuery = pool.query;
  const match = { id: 'demo', team_a: 'India', team_b: 'Australia', status: 'live', current_innings: 2 };
  let balls = Array.from({ length: 120 }, (_, i) => ({
    id: i + 1,
    match_id: 'demo',
    innings: 2,
    seq: i + 1,
    over_number: Math.floor(i / 6) + 1,
    ball_in_over: (i % 6) + 1,
    runs_batter: 1,
    runs_extras: 0,
    extra_type: null,
    is_wicket: false,
    is_legal_delivery: true,
    batter: 'A',
    bowler: 'B',
    commentary: '1 run',
  }));
  let predictions = [{ id: 1, match_id: 'demo', innings: 2, over_number: 1 }];
  let nextId = 121;

  const mockQuery = async (sql, params = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
    if (s.startsWith('SELECT id, team_a, team_b, status, current_innings FROM matches WHERE id = $1')) {
      return { rows: [{ ...match }] };
    }
    if (s.includes('MAX(seq)')) {
      const maxSeq = balls.reduce((m, b) => Math.max(m, b.seq), 0);
      return { rows: [{ max_seq: maxSeq }] };
    }
    if (s.startsWith('DELETE FROM balls WHERE match_id = $1')) {
      balls = [];
      return { rows: [] };
    }
    if (s.startsWith('DELETE FROM predictions WHERE match_id = $1')) {
      predictions = [];
      return { rows: [] };
    }
    if (s.startsWith('UPDATE matches SET current_innings =')) {
      match.current_innings = s.includes('= 1') ? 1 : params[0];
      return { rows: [] };
    }
    if (s.includes('AS legal_balls FROM balls WHERE match_id = $1')) {
      const filtered = balls.filter((b) => b.innings === params[1]);
      return {
        rows: [
          filtered.reduce(
            (acc, b) => {
              acc.runs += b.runs_batter + b.runs_extras;
              if (b.is_wicket) acc.wickets += 1;
              if (b.is_legal_delivery) acc.legal_balls += 1;
              return acc;
            },
            { runs: 0, wickets: 0, legal_balls: 0 }
          ),
        ],
      };
    }
    if (s.startsWith('INSERT INTO balls')) {
      const row = {
        id: nextId++,
        match_id: params[0],
        innings: params[1],
        seq: params[2],
        over_number: params[3],
        ball_in_over: params[4],
        runs_batter: params[5],
        runs_extras: params[6],
        extra_type: params[7],
        is_wicket: params[8],
        is_legal_delivery: params[9],
        batter: params[10],
        bowler: params[11],
        commentary: params[12],
        created_at: new Date().toISOString(),
      };
      balls.push(row);
      return { rows: [row] };
    }
    return { rows: [] };
  };

  pool.connect = async () => ({ query: mockQuery, release: () => {} });
  pool.query = mockQuery;

  try {
    // 1. After 20 overs in innings 2, simulator resets cleanly to innings 1 and keeps seq monotonic.
    const resetBall = await simulateNextBall('demo');
    assert.equal(resetBall.innings, 1);
    assert.equal(resetBall.seq, 121);
    assert.equal(resetBall.over_number, 1);
    assert.equal(resetBall.ball_in_over, 1);
    assert.equal(match.current_innings, 1);
    assert.equal(predictions.length, 0);

    // 2. Self-heals an already-corrupted match stuck at innings 6 back to innings 1.
    match.current_innings = 6;
    const healedBall = await simulateNextBall('demo');
    assert.equal(healedBall.innings, 1);
    assert.equal(healedBall.seq, 122);
    assert.equal(match.current_innings, 1);
  } finally {
    // Allow fire-and-forget commentary update to settle against mockQuery.
    await new Promise((r) => setTimeout(r, 20));
    pool.connect = origConnect;
    pool.query = origQuery;
  }
});
