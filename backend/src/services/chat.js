const pool = require('../db/pool');
const { broadcastEvent } = require('./wsHub');

const RATE_LIMIT_MAX_MESSAGES = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;

// Map<userId, number[] of timestamps>
const userMessageTimestamps = new Map();

// Basic keyword moderation list for chat messages
const BLOCKED_TERMS = [
  'spam',
  'scam',
  'slur',
  'hate',
  'idiot',
  'stupid',
  'bastard',
  'fuck',
  'shit',
  'bitch',
  'asshole',
];

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function checkRateLimit(userId, now = Date.now()) {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const timestamps = (userMessageTimestamps.get(userId) || []).filter((ts) => ts > cutoff);

  if (timestamps.length >= RATE_LIMIT_MAX_MESSAGES) {
    userMessageTimestamps.set(userId, timestamps);
    throw createHttpError(429, 'Rate limit exceeded: max 5 messages per 10 seconds');
  }

  timestamps.push(now);
  userMessageTimestamps.set(userId, timestamps);
}

function moderateMessage(text) {
  const lower = text.toLowerCase();
  for (const term of BLOCKED_TERMS) {
    const pattern = new RegExp(`\\b${term}\\b`, 'i');
    if (pattern.test(lower)) {
      throw createHttpError(422, 'Message rejected by moderation');
    }
  }
}

async function postChatMessage({ matchId, user, text }) {
  const normalizedText = typeof text === 'string' ? text.trim() : '';
  if (!normalizedText) {
    throw createHttpError(400, '"text" is required');
  }
  if (normalizedText.length > 500) {
    throw createHttpError(400, '"text" must be 500 characters or fewer');
  }

  checkRateLimit(user.id);
  moderateMessage(normalizedText);

  const matchCheck = await pool.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchCheck.rows.length === 0) {
    throw createHttpError(404, `Match '${matchId}' not found`);
  }

  const { rows } = await pool.query(
    `INSERT INTO chat_messages (match_id, user_id, text)
     VALUES ($1, $2, $3)
     RETURNING id, match_id, user_id, text, created_at`,
    [matchId, user.id, normalizedText]
  );

  const message = {
    ...rows[0],
    userName: user.name,
  };

  broadcastEvent(matchId, {
    type: 'chat',
    message,
  });

  return message;
}

function resetRateLimits() {
  userMessageTimestamps.clear();
}

module.exports = {
  RATE_LIMIT_MAX_MESSAGES,
  RATE_LIMIT_WINDOW_MS,
  postChatMessage,
  resetRateLimits,
};
