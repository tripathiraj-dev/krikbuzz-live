const fs = require('fs');
const path = require('path');
require('../env');
const pool = require('./pool');

async function initDb() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL environment variable is not set');
  }
  const sqlPath = path.join(__dirname, 'init.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  await pool.query(sql);
}

if (require.main === module) {
  initDb()
    .then(() => {
      console.log('Database schema initialized successfully.');
    })
    .catch((err) => {
      console.error('Failed to initialize database schema:', err.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}

module.exports = { initDb };
