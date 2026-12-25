const http = require('http');
require('./env');
const app = require('./app');
const pool = require('./db/pool');
const { seedDemoMatch, DEMO_MATCH } = require('./db/seed');
const { startSimulator, stopSimulator } = require('./services/simulator');
const { attachWsServer, closeWsServer } = require('./services/wsHub');

const port = Number(process.env.PORT) || 8000;
const simulatorIntervalMs = Number(process.env.SIMULATOR_INTERVAL_MS) || 3000;

async function start() {
  const server = http.createServer(app);
  attachWsServer(server);

  server.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port} (WebSocket at /ws)`);
  });

  try {
    await seedDemoMatch();
    console.log(`Seeded always-live match '${DEMO_MATCH.id}' (${DEMO_MATCH.team_a} vs ${DEMO_MATCH.team_b}).`);
    startSimulator({ matchId: DEMO_MATCH.id, intervalMs: simulatorIntervalMs });
    console.log(`Started ball simulator for match '${DEMO_MATCH.id}' (every ${simulatorIntervalMs}ms).`);
  } catch (err) {
    console.error('Failed to seed demo match or start simulator:', err.message);
  }

  const shutdown = async () => {
    stopSimulator();
    closeWsServer();
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start();
