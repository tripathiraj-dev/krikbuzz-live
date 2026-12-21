const pool = require('../db/pool');

const VALID_BUCKETS = ['0-5', '6-10', '11+'];
const BUCKET_INDEX = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function runsToBucket(totalRuns) {
  if (totalRuns <= 5) {
    return '0-5';
  }
  if (totalRuns <= 10) {
    return '6-10';
  }
  return '11+';
}

function calculatePredictionPoints(predictedBucket, actualBucket) {
  const diff = Math.abs(BUCKET_INDEX[predictedBucket] - BUCKET_INDEX[actualBucket]);
  if (diff === 0) {
    return 10;
  }
  if (diff === 1) {
    return 3;
  }
  return 0;
}

function parsePositiveInt(value, fieldName) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) {
    return value;
  }
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) {
    return Number(value.trim());
  }
  throw createHttpError(400, `"${fieldName}" must be a positive integer`);
}

async function submitPrediction({ userId, matchId, innings, over, bucket }) {
  const parsedInnings = parsePositiveInt(innings, 'innings');
  const parsedOver = parsePositiveInt(over, 'over');

  if (typeof bucket !== 'string' || !VALID_BUCKETS.includes(bucket)) {
    throw createHttpError(400, `"bucket" must be one of: ${VALID_BUCKETS.join(', ')}`);
  }

  const matchResult = await pool.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchResult.rows.length === 0) {
    throw createHttpError(404, `Match '${matchId}' not found`);
  }

  // Lock check: reject if any ball exists in or past (innings, over).
  const lockCheck = await pool.query(
    `SELECT 1
     FROM balls
     WHERE match_id = $1
       AND (innings > $2 OR (innings = $2 AND over_number >= $3))
     LIMIT 1`,
    [matchId, parsedInnings, parsedOver]
  );

  if (lockCheck.rows.length > 0) {
    throw createHttpError(409, `Predictions are locked for innings ${parsedInnings}, over ${parsedOver}`);
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO predictions (user_id, match_id, innings, over_number, bucket)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, user_id, match_id, innings, over_number, bucket, points_awarded, created_at`,
      [userId, matchId, parsedInnings, parsedOver, bucket]
    );
    return rows[0];
  } catch (err) {
    if (err.code === '23505') {
      throw createHttpError(409, `You have already predicted innings ${parsedInnings}, over ${parsedOver}`);
    }
    throw err;
  }
}

async function scoreCompletedOver(matchId, innings, overNumber, client = pool) {
  const runsResult = await client.query(
    `SELECT COALESCE(SUM(runs_batter + runs_extras), 0)::int AS total_runs
     FROM balls
     WHERE match_id = $1 AND innings = $2 AND over_number = $3`,
    [matchId, innings, overNumber]
  );

  const totalRuns = Number(runsResult.rows[0]?.total_runs) || 0;
  const actualBucket = runsToBucket(totalRuns);

  const updatedResult = await client.query(
    `UPDATE predictions
     SET points_awarded = CASE
       WHEN bucket = $4 THEN 10
       WHEN (bucket = '0-5' AND $4 = '6-10')
         OR (bucket = '6-10' AND $4 IN ('0-5', '11+'))
         OR (bucket = '11+' AND $4 = '6-10') THEN 3
       ELSE 0
     END
     WHERE match_id = $1 AND innings = $2 AND over_number = $3
     RETURNING id`,
    [matchId, innings, overNumber, actualBucket]
  );

  return {
    innings,
    over: overNumber,
    totalRuns,
    actualBucket,
    scoredCount: updatedResult.rows.length,
  };
}

async function getLeaderboard(matchId) {
  const matchResult = await pool.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchResult.rows.length === 0) {
    throw createHttpError(404, `Match '${matchId}' not found`);
  }

  const { rows } = await pool.query(
    `SELECT
       u.id AS "userId",
       u.name,
       COALESCE(SUM(p.points_awarded), 0)::int AS "totalPoints",
       COUNT(*) FILTER (WHERE p.points_awarded = 10)::int AS "correctCount"
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1
     GROUP BY u.id, u.name
     ORDER BY "totalPoints" DESC, "correctCount" DESC, u.id ASC`,
    [matchId]
  );

  return rows;
}

module.exports = {
  VALID_BUCKETS,
  runsToBucket,
  calculatePredictionPoints,
  submitPrediction,
  scoreCompletedOver,
  getLeaderboard,
};
