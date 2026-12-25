const pool = require('../db/pool');
const { formatOvers, calculateRunRate, computeScoreboardFromBalls } = require('./scoreboard');
const { broadcastEvent } = require('./wsHub');

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_TIMEOUT_MS = 10000;
const GEMINI_RATE_LIMIT_COOLDOWN_MS = 10000;

let geminiCooldownUntil = 0;
const QA_SYSTEM_INSTRUCTION =
  'Answer ONLY using the provided JSON match stats. NEVER invent, guess, or estimate numbers. If the data cannot answer the question (e.g., player age, weather, other matches, future predictions), refuse clearly by saying the stored match data does not contain that information.';
const COMMENTARY_SYSTEM_INSTRUCTION =
  'You are a lively cricket commentator. Write EXACTLY 1 punchy cricket commentary line using ONLY the provided ball JSON (batter, bowler, runs, extras, wicket, over). Do not invent players, venues, or extra facts. Do not wrap in quotes.';
const MODERATION_SYSTEM_INSTRUCTION =
  'You are a strict cricket fan chat moderator. Reply with EXACTLY one word: "BLOCK" if the message contains abuse, harassment, slurs, hate speech, threats, severe profanity, or spam/scam links; otherwise reply "ALLOW".';

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getGeminiConfig() {
  return {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
  };
}

function normalizeOneLine(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
}

function formatBallForPrompt(ball) {
  const overNumber = Number(ball.over_number) || 1;
  const ballInOver = Number(ball.ball_in_over) || 1;
  return {
    batter: ball.batter,
    bowler: ball.bowler,
    runs: (Number(ball.runs_batter) || 0) + (Number(ball.runs_extras) || 0),
    runsBatter: Number(ball.runs_batter) || 0,
    extras: {
      runs: Number(ball.runs_extras) || 0,
      type: ball.extra_type || null,
    },
    wicket: Boolean(ball.is_wicket),
    over: `${overNumber - 1}.${ballInOver}`,
    isLegalDelivery: Boolean(ball.is_legal_delivery),
  };
}

function buildFallbackCommentary(ball) {
  if (ball.commentary && normalizeOneLine(ball.commentary)) {
    return normalizeOneLine(ball.commentary);
  }
  const info = formatBallForPrompt(ball);
  if (info.wicket) {
    return `${info.over} ${info.bowler} to ${info.batter}, WICKET! Huge breakthrough.`;
  }
  if (info.extras.type === 'wide') {
    return `${info.over} ${info.bowler} to ${info.batter}, WIDE! Extra run conceded.`;
  }
  if (info.extras.type === 'noball') {
    return `${info.over} ${info.bowler} to ${info.batter}, NO BALL! ${info.runs} run(s) added.`;
  }
  if (info.runsBatter === 6) {
    return `${info.over} ${info.bowler} to ${info.batter}, SIX! Launched into the stands.`;
  }
  if (info.runsBatter === 4) {
    return `${info.over} ${info.bowler} to ${info.batter}, FOUR! Pierces the field to the rope.`;
  }
  if (info.runs === 0) {
    return `${info.over} ${info.bowler} to ${info.batter}, dot ball. Tight line and length.`;
  }
  return `${info.over} ${info.bowler} to ${info.batter}, ${info.runs} run${info.runs === 1 ? '' : 's'}.`;
}

async function callGemini({ systemInstruction, prompt, temperature = 0.7, maxOutputTokens = 256 }) {
  const { apiKey, model } = getGeminiConfig();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured');
    err.code = 'GEMINI_MISSING_KEY';
    throw err;
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature,
        maxOutputTokens,
      },
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const err = new Error(`Gemini API error ${response.status}: ${errText || response.statusText}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts
    ?.map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim();

  if (!text) {
    throw new Error('Gemini API returned an empty response');
  }

  return text;
}

async function generateCommentary(ball) {
  if (Date.now() < geminiCooldownUntil) {
    return buildFallbackCommentary(ball);
  }

  const ballJson = formatBallForPrompt(ball);
  try {
    const rawLine = await callGemini({
      systemInstruction: COMMENTARY_SYSTEM_INSTRUCTION,
      prompt: `Write 1 punchy cricket commentary line for this delivery:\n${JSON.stringify(ballJson)}`,
      temperature: 0.8,
      maxOutputTokens: 80,
    });
    const line = normalizeOneLine(rawLine);
    return line || buildFallbackCommentary(ball);
  } catch (err) {
    if (err.status === 429) {
      geminiCooldownUntil = Date.now() + GEMINI_RATE_LIMIT_COOLDOWN_MS;
      console.warn(
        `Gemini commentary rate-limited (429); cooling down for ${GEMINI_RATE_LIMIT_COOLDOWN_MS / 1000}s.`
      );
    } else if (err.code !== 'GEMINI_MISSING_KEY') {
      console.error(`Gemini commentary failed for match '${ball.match_id}' seq=${ball.seq}:`, err.message);
    }
    return buildFallbackCommentary(ball);
  }
}

async function generateAndBroadcastCommentary(ball) {
  const line = await generateCommentary(ball);

  if (ball.id !== undefined && ball.id !== null) {
    await pool.query('UPDATE balls SET commentary = $1 WHERE id = $2', [line, ball.id]);
  } else {
    await pool.query('UPDATE balls SET commentary = $1 WHERE match_id = $2 AND seq = $3', [
      line,
      ball.match_id,
      ball.seq,
    ]);
  }

  broadcastEvent(ball.match_id, {
    type: 'commentary_update',
    seq: Number(ball.seq),
    commentary: line,
  });

  return line;
}

function buildMatchStatsSnapshot(match, balls = []) {
  const currentInnings = Number(match.current_innings) || 1;
  const currentInningsBalls = balls.filter((b) => Number(b.innings) === currentInnings);
  const currentScoreboard = computeScoreboardFromBalls(currentInningsBalls);
  const overallScoreboard = computeScoreboardFromBalls(balls);

  const batterMap = new Map();
  const bowlerMap = new Map();

  for (const ball of balls) {
    const runsBatter = Number(ball.runs_batter) || 0;
    const runsExtras = Number(ball.runs_extras) || 0;
    const totalRuns = runsBatter + runsExtras;
    const isWide = ball.extra_type === 'wide';
    const isLegal = Boolean(ball.is_legal_delivery);
    const isWicket = Boolean(ball.is_wicket);

    if (ball.batter) {
      let bStats = batterMap.get(ball.batter);
      if (!bStats) {
        bStats = { name: ball.batter, runs: 0, balls: 0, fours: 0, sixes: 0 };
        batterMap.set(ball.batter, bStats);
      }
      bStats.runs += runsBatter;
      if (!isWide) {
        bStats.balls += 1;
      }
      if (runsBatter === 4) {
        bStats.fours += 1;
      }
      if (runsBatter === 6) {
        bStats.sixes += 1;
      }
    }

    if (ball.bowler) {
      let bwStats = bowlerMap.get(ball.bowler);
      if (!bwStats) {
        bwStats = { name: ball.bowler, wickets: 0, runs: 0, legalBalls: 0 };
        bowlerMap.set(ball.bowler, bwStats);
      }
      bwStats.runs += totalRuns;
      if (isWicket) {
        bwStats.wickets += 1;
      }
      if (isLegal) {
        bwStats.legalBalls += 1;
      }
    }
  }

  const batters = Array.from(batterMap.values())
    .map((b) => ({
      ...b,
      strikeRate: b.balls === 0 ? 0 : Number(((b.runs / b.balls) * 100).toFixed(2)),
    }))
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls || a.name.localeCompare(b.name));

  const bowlers = Array.from(bowlerMap.values())
    .map((bw) => ({
      ...bw,
      overs: formatOvers(bw.legalBalls),
      economy: calculateRunRate(bw.runs, bw.legalBalls),
    }))
    .sort((a, b) => b.wickets - a.wickets || a.economy - b.economy || a.name.localeCompare(b.name));

  const topScorer = batters.length > 0 ? batters[0] : null;
  const topWicketTaker = bowlers.length > 0 && bowlers[0].wickets > 0 ? bowlers[0] : null;

  const last12Balls = balls.slice(-12).map((ball) => ({
    seq: Number(ball.seq),
    innings: Number(ball.innings),
    over: `${(Number(ball.over_number) || 1) - 1}.${Number(ball.ball_in_over) || 1}`,
    batter: ball.batter,
    bowler: ball.bowler,
    runsBatter: Number(ball.runs_batter) || 0,
    runsExtras: Number(ball.runs_extras) || 0,
    extraType: ball.extra_type || null,
    isWicket: Boolean(ball.is_wicket),
    isLegalDelivery: Boolean(ball.is_legal_delivery),
    commentary: ball.commentary || null,
  }));

  return {
    match: {
      id: match.id,
      teamA: match.team_a,
      teamB: match.team_b,
      status: match.status,
      currentInnings,
    },
    score: currentScoreboard.runs,
    wickets: currentScoreboard.wickets,
    overs: currentScoreboard.overs,
    runRate: currentScoreboard.runRate,
    legalBalls: currentScoreboard.legalBalls,
    overallTotals: overallScoreboard,
    batters,
    bowlers,
    topScorer,
    topWicketTaker,
    last12Balls,
  };
}

function buildDeterministicAnswer(snapshot, question) {
  const q = String(question || '').toLowerCase();

  // Refuse clearly out-of-scope questions using only stored match data.
  if (
    /\b(weather|rain|temperature|age|birthday|born|height|wife|salary|net worth|stadium|pitch|crowd|umpire|toss|sponsor|next match|who will win|predict|prediction|tomorrow|yesterday|ipl|world cup|ranking)\b/.test(
      q
    )
  ) {
    return 'The stored match data does not contain that information.';
  }

  const battingTeam =
    snapshot.match.currentInnings % 2 === 1 ? snapshot.match.teamA : snapshot.match.teamB;

  if (/\b(top scorer|most runs|highest scorer|leading scorer|best batter|who scored the most)\b/.test(q)) {
    if (!snapshot.topScorer) {
      return 'No batting stats are recorded yet in the stored match data.';
    }
    const ts = snapshot.topScorer;
    return `${ts.name} is the top scorer with ${ts.runs} runs off ${ts.balls} balls (4s: ${ts.fours}, 6s: ${ts.sixes}, SR: ${ts.strikeRate}).`;
  }

  if (/\b(most wickets|top wicket|leading wicket|best bowler|who took the most)\b/.test(q)) {
    if (!snapshot.topWicketTaker) {
      return 'No wickets have been taken yet in the stored match data.';
    }
    const tw = snapshot.topWicketTaker;
    return `${tw.name} is the top wicket-taker with ${tw.wickets} wicket${tw.wickets === 1 ? '' : 's'} for ${tw.runs} runs in ${tw.overs} overs (economy: ${tw.economy}).`;
  }

  if (/\b(run rate|crr|scoring rate)\b/.test(q)) {
    return `${battingTeam} have a current run rate of ${snapshot.runRate} (${snapshot.score}/${snapshot.wickets} in ${snapshot.overs} overs, innings ${snapshot.match.currentInnings}).`;
  }

  if (/\b(last|recent|summarize|summary)\b/.test(q) && /\b(ball|balls|over|overs|few)\b/.test(q)) {
    if (snapshot.last12Balls.length === 0) {
      return 'No deliveries have been bowled yet in the stored match data.';
    }
    const summary = snapshot.last12Balls
      .slice(-6)
      .map((b) => {
        if (b.isWicket) return 'W';
        if (b.extraType === 'wide') return 'WD';
        if (b.extraType === 'noball') return 'NB';
        return String(b.runsBatter + b.runsExtras);
      })
      .join(', ');
    return `Last ${Math.min(6, snapshot.last12Balls.length)} deliveries: ${summary}. Current score: ${battingTeam} ${snapshot.score}/${snapshot.wickets} (${snapshot.overs} overs, CRR ${snapshot.runRate}).`;
  }

  if (/\b(score|wickets|overs|status|match)\b/.test(q)) {
    return `${battingTeam} are ${snapshot.score}/${snapshot.wickets} in ${snapshot.overs} overs (innings ${snapshot.match.currentInnings}, CRR ${snapshot.runRate}).`;
  }

  return null;
}

async function askMatchQuestion(matchId, question) {
  const normalizedQuestion = typeof question === 'string' ? question.trim() : '';
  if (!normalizedQuestion) {
    throw createHttpError(400, '"question" is required');
  }
  if (normalizedQuestion.length > 500) {
    throw createHttpError(400, '"question" must be 500 characters or fewer');
  }

  const matchResult = await pool.query(
    `SELECT id, team_a, team_b, status, current_innings
     FROM matches
     WHERE id = $1`,
    [matchId]
  );

  if (matchResult.rows.length === 0) {
    throw createHttpError(404, `Match '${matchId}' not found`);
  }

  const match = matchResult.rows[0];
  const { rows: balls } = await pool.query(
    `SELECT id, match_id, innings, seq, over_number, ball_in_over,
            runs_batter, runs_extras, extra_type, is_wicket,
            is_legal_delivery, batter, bowler, commentary, created_at
     FROM balls
     WHERE match_id = $1
     ORDER BY seq ASC`,
    [matchId]
  );

  const snapshot = buildMatchStatsSnapshot(match, balls);

  // Skip Gemini call during 429 cooldown and answer directly from grounded DB stats.
  if (Date.now() < geminiCooldownUntil) {
    return (
      buildDeterministicAnswer(snapshot, normalizedQuestion) ||
      'The stored match data does not contain that information.'
    );
  }

  try {
    const answer = await callGemini({
      systemInstruction: QA_SYSTEM_INSTRUCTION,
      prompt: `Match stats JSON:\n${JSON.stringify(snapshot)}\n\nQuestion: ${normalizedQuestion}`,
      temperature: 0.1,
      maxOutputTokens: 300,
    });
    return answer.trim();
  } catch (err) {
    if (err.status === 429) {
      geminiCooldownUntil = Date.now() + GEMINI_RATE_LIMIT_COOLDOWN_MS;
      console.warn(
        `Gemini Q&A rate-limited (429); cooling down for ${GEMINI_RATE_LIMIT_COOLDOWN_MS / 1000}s.`
      );
    } else if (err.code !== 'GEMINI_MISSING_KEY') {
      console.error(`Gemini Q&A failed for match '${matchId}':`, err.message);
    }

    const fallback = buildDeterministicAnswer(snapshot, normalizedQuestion);
    if (fallback) {
      return fallback;
    }

    return 'The stored match data does not contain that information.';
  }
}

async function moderateChatWithAI(text) {
  if (Date.now() < geminiCooldownUntil) {
    return { allowed: true, skipped: true };
  }

  try {
    const raw = await callGemini({
      systemInstruction: MODERATION_SYSTEM_INSTRUCTION,
      prompt: `Message to moderate:\n${text}`,
      temperature: 0,
      maxOutputTokens: 10,
    });
    const verdict = raw.trim().toUpperCase();
    return { allowed: !verdict.startsWith('BLOCK'), skipped: false };
  } catch (err) {
    if (err.status === 429) {
      geminiCooldownUntil = Date.now() + GEMINI_RATE_LIMIT_COOLDOWN_MS;
    }
    // Fail open on missing key / transient API errors; keyword filter still protects chat.
    return { allowed: true, skipped: true };
  }
}

module.exports = {
  QA_SYSTEM_INSTRUCTION,
  buildFallbackCommentary,
  buildMatchStatsSnapshot,
  generateCommentary,
  generateAndBroadcastCommentary,
  askMatchQuestion,
  moderateChatWithAI,
};
