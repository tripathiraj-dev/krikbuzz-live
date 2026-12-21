const pool = require('./pool');

const DEMO_MATCH = {
  id: 'demo',
  team_a: 'India',
  team_b: 'Australia',
  status: 'live',
  current_innings: 1,
};

async function seedDemoMatch() {
  const { rows } = await pool.query(
    `INSERT INTO matches (id, team_a, team_b, status, current_innings)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (id) DO NOTHING
     RETURNING id, team_a, team_b, status, current_innings, created_at`,
    [
      DEMO_MATCH.id,
      DEMO_MATCH.team_a,
      DEMO_MATCH.team_b,
      DEMO_MATCH.status,
      DEMO_MATCH.current_innings,
    ]
  );

  return rows[0] || null;
}

module.exports = {
  DEMO_MATCH,
  seedDemoMatch,
};
