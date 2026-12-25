const express = require('express');
const pool = require('../db/pool');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { getMatchScoreboard } = require('../services/scoreboard');
const { simulateNextBall } = require('../services/simulator');
const { submitPrediction, getLeaderboard } = require('../services/predictions');
const { askMatchQuestion } = require('../services/ai');
const { postChatMessage, getChatMessages } = require('../services/chat');

const router = express.Router();

router.get('/', async (_req, res, next) => {
  try {
    const { rows: matches } = await pool.query(
      `SELECT id, team_a, team_b, status, current_innings, created_at
       FROM matches
       ORDER BY created_at ASC, id ASC`
    );

    const enriched = await Promise.all(
      matches.map(async (match) => ({
        ...match,
        scoreboard: await getMatchScoreboard(match.id, match.current_innings),
      }))
    );

    res.json({ matches: enriched });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/balls', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const rawSince = req.query.since;
    let since = 0;

    if (rawSince !== undefined && rawSince !== '') {
      if (typeof rawSince !== 'string' || !/^\d+$/.test(rawSince)) {
        return res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer' });
      }
      since = Number(rawSince);
    }

    const matchCheck = await pool.query('SELECT id FROM matches WHERE id = $1', [matchId]);
    if (matchCheck.rows.length === 0) {
      return res.status(404).json({ error: `Match '${matchId}' not found` });
    }

    const { rows } = await pool.query(
      `SELECT id, match_id, innings, seq, over_number, ball_in_over,
              runs_batter, runs_extras, extra_type, is_wicket,
              is_legal_delivery, batter, bowler, commentary, created_at
       FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [matchId, since]
    );

    return res.json({ balls: rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const ball = await simulateNextBall(matchId);
    const scoreboard = await getMatchScoreboard(matchId, ball.innings);
    res.status(201).json({ ball, scoreboard });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/predictions', requireAuth, async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const { innings, over, bucket } = req.body || {};
    const prediction = await submitPrediction({
      userId: req.user.id,
      matchId,
      innings,
      over,
      bucket,
    });
    res.status(201).json({ prediction });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/leaderboard', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const leaderboard = await getLeaderboard(matchId);
    res.json({ leaderboard });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/ask', requireAuth, async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const { question } = req.body || {};
    const answer = await askMatchQuestion(matchId, question);
    res.json({ answer });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/chat', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const messages = await getChatMessages(matchId);
    res.json({ messages });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/chat', requireAuth, async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const { text } = req.body || {};
    const message = await postChatMessage({
      matchId,
      user: req.user,
      text,
    });
    res.status(201).json({ message });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
