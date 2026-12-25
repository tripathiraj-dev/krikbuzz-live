const pool = require('../db/pool');
const { getMatchScoreboard } = require('./scoreboard');
const { broadcastBall, broadcastEvent } = require('./wsHub');
const { scoreCompletedOver } = require('./predictions');
const { generateAndBroadcastCommentary } = require('./ai');

const MAX_LEGAL_BALLS_PER_INNINGS = 20 * 6; // 20 overs
const MAX_WICKETS_PER_INNINGS = 10;
const MAX_INNINGS = 2;

const TEAM_ROSTERS = {
  India: {
    batters: [
      'Rohit Sharma',
      'Yashasvi Jaiswal',
      'Virat Kohli',
      'Suryakumar Yadav',
      'Rishabh Pant',
      'Hardik Pandya',
      'Ravindra Jadeja',
      'Axar Patel',
      'Kuldeep Yadav',
      'Jasprit Bumrah',
      'Mohammed Siraj',
    ],
    bowlers: [
      'Jasprit Bumrah',
      'Mohammed Siraj',
      'Arshdeep Singh',
      'Hardik Pandya',
      'Ravindra Jadeja',
      'Kuldeep Yadav',
    ],
  },
  Australia: {
    batters: [
      'Travis Head',
      'Mitchell Marsh',
      'Steve Smith',
      'Marnus Labuschagne',
      'Glenn Maxwell',
      'Josh Inglis',
      'Marcus Stoinis',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
    ],
    bowlers: [
      'Pat Cummins',
      'Mitchell Starc',
      'Josh Hazlewood',
      'Adam Zampa',
      'Glenn Maxwell',
      'Marcus Stoinis',
    ],
  },
};

function getRoster(teamName) {
  if (TEAM_ROSTERS[teamName]) {
    return TEAM_ROSTERS[teamName];
  }
  return {
    batters: Array.from({ length: 11 }, (_, i) => `${teamName} Batter ${i + 1}`),
    bowlers: Array.from({ length: 6 }, (_, i) => `${teamName} Bowler ${i + 1}`),
  };
}

function createNotFoundError(message) {
  const err = new Error(message);
  err.statusCode = 404;
  return err;
}

// Weighted outcomes: 0, 1, 2, 3, 4, 6, wide, noball, wicket
const DELIVERY_WEIGHTS = [
  { type: '0', weight: 32 },
  { type: '1', weight: 30 },
  { type: '2', weight: 10 },
  { type: '3', weight: 2 },
  { type: '4', weight: 11 },
  { type: '6', weight: 5 },
  { type: 'wide', weight: 4 },
  { type: 'noball', weight: 2 },
  { type: 'wicket', weight: 4 },
];

const TOTAL_WEIGHT = DELIVERY_WEIGHTS.reduce((sum, item) => sum + item.weight, 0);

function pickOutcome(rng = Math.random) {
  let roll = rng() * TOTAL_WEIGHT;
  for (const item of DELIVERY_WEIGHTS) {
    roll -= item.weight;
    if (roll < 0) {
      return item.type;
    }
  }
  return '0';
}

function generateDelivery({ batter, bowler, overNumber, ballInOver, rng = Math.random }) {
  const outcome = pickOutcome(rng);
  const label = `${overNumber - 1}.${ballInOver}`;

  switch (outcome) {
    case '0':
      return {
        runs_batter: 0,
        runs_extras: 0,
        extra_type: null,
        is_wicket: false,
        is_legal_delivery: true,
        commentary: `${label} ${bowler} to ${batter}, no run. Good length delivery, defended back.`,
      };
    case '1':
      return {
        runs_batter: 1,
        runs_extras: 0,
        extra_type: null,
        is_wicket: false,
        is_legal_delivery: true,
        commentary: `${label} ${bowler} to ${batter}, 1 run. Worked into the gap for a quick single.`,
      };
    case '2':
      return {
        runs_batter: 2,
        runs_extras: 0,
        extra_type: null,
        is_wicket: false,
        is_legal_delivery: true,
        commentary: `${label} ${bowler} to ${batter}, 2 runs. Placed nicely into the deep, easy brace.`,
      };
    case '3':
      return {
        runs_batter: 3,
        runs_extras: 0,
        extra_type: null,
        is_wicket: false,
        is_legal_delivery: true,
        commentary: `${label} ${bowler} to ${batter}, 3 runs. Timed through the covers and hauled back before the rope.`,
      };
    case '4':
      return {
        runs_batter: 4,
        runs_extras: 0,
        extra_type: null,
        is_wicket: false,
        is_legal_delivery: true,
        commentary: `${label} ${bowler} to ${batter}, FOUR! Cracked away to the boundary rope.`,
      };
    case '6':
      return {
        runs_batter: 6,
        runs_extras: 0,
        extra_type: null,
        is_wicket: false,
        is_legal_delivery: true,
        commentary: `${label} ${bowler} to ${batter}, SIX! Launched clean over the ropes.`,
      };
    case 'wide':
      return {
        runs_batter: 0,
        runs_extras: 1,
        extra_type: 'wide',
        is_wicket: false,
        is_legal_delivery: false,
        commentary: `${label} ${bowler} to ${batter}, WIDE. Strays down the leg side, extra delivery to come.`,
      };
    case 'noball': {
      const batRunsRoll = rng();
      const runsBatter = batRunsRoll < 0.5 ? 0 : batRunsRoll < 0.85 ? 1 : 4;
      const suffix = runsBatter === 0 ? 'defended.' : runsBatter === 1 ? 'single taken.' : 'slammed for FOUR!';
      return {
        runs_batter: runsBatter,
        runs_extras: 1,
        extra_type: 'noball',
        is_wicket: false,
        is_legal_delivery: false,
        commentary: `${label} ${bowler} to ${batter}, NO BALL! Overstepped, ${suffix} Free hit next.`,
      };
    }
    case 'wicket':
      return {
        runs_batter: 0,
        runs_extras: 0,
        extra_type: null,
        is_wicket: true,
        is_legal_delivery: true,
        commentary: `${label} ${bowler} to ${batter}, WICKET! Breakthrough for the bowling side.`,
      };
    default:
      return {
        runs_batter: 0,
        runs_extras: 0,
        extra_type: null,
        is_wicket: false,
        is_legal_delivery: true,
        commentary: `${label} ${bowler} to ${batter}, no run.`,
      };
  }
}

async function simulateNextBall(matchId) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Lock the match row so concurrent simulator ticks and manual triggers serialize seq assignment.
    const matchResult = await client.query(
      `SELECT id, team_a, team_b, status, current_innings
       FROM matches
       WHERE id = $1
       FOR UPDATE`,
      [matchId]
    );

    if (matchResult.rows.length === 0) {
      throw createNotFoundError(`Match '${matchId}' not found`);
    }

    const match = matchResult.rows[0];
    let currentInnings = Number(match.current_innings) || 1;
    let matchReset = false;

    const seqResult = await client.query(
      `SELECT COALESCE(MAX(seq), 0)::int AS max_seq
       FROM balls
       WHERE match_id = $1`,
      [matchId]
    );
    const nextSeq = seqResult.rows[0].max_seq + 1;

    // Self-heal any match left past innings 2 (e.g., older unbounded rollover).
    if (currentInnings > MAX_INNINGS) {
      currentInnings = 1;
      matchReset = true;
      await client.query('DELETE FROM balls WHERE match_id = $1', [matchId]);
      await client.query('DELETE FROM predictions WHERE match_id = $1', [matchId]);
      await client.query(
        `UPDATE matches
         SET current_innings = 1
         WHERE id = $1`,
        [matchId]
      );
    }

    const inningsStats = matchReset
      ? { legalBalls: 0, wickets: 0 }
      : await getMatchScoreboard(matchId, currentInnings, client);
    let inningsLegalBalls = inningsStats.legalBalls;
    let inningsWickets = inningsStats.wickets;

    if (
      inningsLegalBalls >= MAX_LEGAL_BALLS_PER_INNINGS ||
      inningsWickets >= MAX_WICKETS_PER_INNINGS
    ) {
      if (currentInnings >= MAX_INNINGS) {
        // Cycle cleanly back to a fresh innings 1 while keeping seq strictly increasing.
        currentInnings = 1;
        matchReset = true;
        await client.query('DELETE FROM balls WHERE match_id = $1', [matchId]);
        await client.query('DELETE FROM predictions WHERE match_id = $1', [matchId]);
      } else {
        currentInnings += 1;
      }

      await client.query(
        `UPDATE matches
         SET current_innings = $1
         WHERE id = $2`,
        [currentInnings, matchId]
      );
      inningsLegalBalls = 0;
      inningsWickets = 0;
    }

    const overNumber = Math.floor(inningsLegalBalls / 6) + 1;
    const ballInOver = (inningsLegalBalls % 6) + 1;

    const battingTeam = currentInnings % 2 === 1 ? match.team_a : match.team_b;
    const bowlingTeam = currentInnings % 2 === 1 ? match.team_b : match.team_a;

    const battingRoster = getRoster(battingTeam).batters;
    const bowlingRoster = getRoster(bowlingTeam).bowlers;

    const batterIndex = Math.min(inningsWickets + (inningsLegalBalls % 2), battingRoster.length - 1);
    const batter = battingRoster[batterIndex];
    const bowler = bowlingRoster[(overNumber - 1) % bowlingRoster.length];

    const delivery = generateDelivery({ batter, bowler, overNumber, ballInOver });

    const insertResult = await client.query(
      `INSERT INTO balls (
         match_id,
         innings,
         seq,
         over_number,
         ball_in_over,
         runs_batter,
         runs_extras,
         extra_type,
         is_wicket,
         is_legal_delivery,
         batter,
         bowler,
         commentary
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id, match_id, innings, seq, over_number, ball_in_over,
                 runs_batter, runs_extras, extra_type, is_wicket,
                 is_legal_delivery, batter, bowler, commentary, created_at`,
      [
        matchId,
        currentInnings,
        nextSeq,
        overNumber,
        ballInOver,
        delivery.runs_batter,
        delivery.runs_extras,
        delivery.extra_type,
        delivery.is_wicket,
        delivery.is_legal_delivery,
        batter,
        bowler,
        delivery.commentary,
      ]
    );

    const insertedBall = insertResult.rows[0];
    const scoreboard = await getMatchScoreboard(matchId, currentInnings, client);

    const overCompleted = insertedBall.is_legal_delivery && Number(insertedBall.ball_in_over) === 6;
    if (overCompleted) {
      await scoreCompletedOver(matchId, currentInnings, overNumber, client);
    }

    await client.query('COMMIT');
    if (matchReset) {
      broadcastEvent(matchId, {
        type: 'match_reset',
        matchId,
        currentInnings: 1,
      });
    }
    broadcastBall(matchId, insertedBall, scoreboard);
    if (overCompleted || matchReset) {
      broadcastEvent(matchId, {
        type: 'leaderboard_update',
        matchId,
        over: overNumber,
      });
    }
    // Fire-and-forget AI commentary enrichment so ball broadcast is never blocked.
    generateAndBroadcastCommentary(insertedBall).catch((err) => {
      console.error(`Async commentary update failed for match '${matchId}' seq=${insertedBall.seq}:`, err.message);
    });
    return insertedBall;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

let simulatorTimer = null;

function startSimulator({ matchId = 'demo', intervalMs = 3000 } = {}) {
  if (simulatorTimer) {
    return simulatorTimer;
  }

  let inFlight = false;

  simulatorTimer = setInterval(async () => {
    if (inFlight) {
      return;
    }
    inFlight = true;
    try {
      await simulateNextBall(matchId);
    } catch (err) {
      console.error(`Simulator tick failed for match '${matchId}':`, err.message);
    } finally {
      inFlight = false;
    }
  }, intervalMs);

  return simulatorTimer;
}

function stopSimulator() {
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
}

module.exports = {
  MAX_LEGAL_BALLS_PER_INNINGS,
  MAX_WICKETS_PER_INNINGS,
  generateDelivery,
  simulateNextBall,
  startSimulator,
  stopSimulator,
};
