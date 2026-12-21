const pool = require('../db/pool');

function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function calculateRunRate(runs, legalBalls) {
  if (legalBalls === 0) {
    return 0;
  }
  return Number((runs / (legalBalls / 6)).toFixed(2));
}

function formatScoreboard({ runs = 0, wickets = 0, legalBalls = 0 }) {
  const totalRuns = Number(runs) || 0;
  const totalWickets = Number(wickets) || 0;
  const totalLegalBalls = Number(legalBalls) || 0;

  return {
    runs: totalRuns,
    wickets: totalWickets,
    legalBalls: totalLegalBalls,
    overs: formatOvers(totalLegalBalls),
    runRate: calculateRunRate(totalRuns, totalLegalBalls),
  };
}

function computeScoreboardFromBalls(balls = []) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const ball of balls) {
    runs += (Number(ball.runs_batter) || 0) + (Number(ball.runs_extras) || 0);
    if (ball.is_wicket) {
      wickets += 1;
    }
    if (ball.is_legal_delivery) {
      legalBalls += 1;
    }
  }

  return formatScoreboard({ runs, wickets, legalBalls });
}

async function getMatchScoreboard(matchId, innings = null, client = pool) {
  const params = [matchId];
  let inningsClause = '';

  if (innings !== null && innings !== undefined) {
    params.push(innings);
    inningsClause = 'AND innings = $2';
  }

  const { rows } = await client.query(
    `SELECT
       COALESCE(SUM(runs_batter + runs_extras), 0)::int AS runs,
       COUNT(*) FILTER (WHERE is_wicket)::int AS wickets,
       COUNT(*) FILTER (WHERE is_legal_delivery)::int AS legal_balls
     FROM balls
     WHERE match_id = $1 ${inningsClause}`,
    params
  );

  const row = rows[0] || { runs: 0, wickets: 0, legal_balls: 0 };
  return formatScoreboard({
    runs: row.runs,
    wickets: row.wickets,
    legalBalls: row.legal_balls,
  });
}

module.exports = {
  formatOvers,
  calculateRunRate,
  computeScoreboardFromBalls,
  getMatchScoreboard,
};
