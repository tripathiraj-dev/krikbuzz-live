const { Pool } = require('pg');
require('../env');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

module.exports = pool;
