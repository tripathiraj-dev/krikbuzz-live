import { useEffect, useRef, useState, useCallback } from 'react';
import { WS_URL, apiFetch } from '../api/client';

const MAX_BACKOFF_MS = 16000;
const BASE_BACKOFF_MS = 1000;

function seqStorageKey(matchId) {
  return `krikbuzz_last_seq_${matchId}`;
}

function readStoredSeq(matchId) {
  try {
    const raw = localStorage.getItem(seqStorageKey(matchId));
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeStoredSeq(matchId, seq) {
  try {
    localStorage.setItem(seqStorageKey(matchId), String(seq));
  } catch {
    // ignore storage quota errors
  }
}

export function useMatchSocket(matchId, { onLeaderboardUpdate, onChatMessage } = {}) {
  const [balls, setBalls] = useState([]);
  const [scoreboard, setScoreboard] = useState(null);
  const [connectionStatus, setConnectionStatus] = useState('connecting'); // connecting | live | reconnecting
  const [lastSeq, setLastSeq] = useState(() => readStoredSeq(matchId));
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState(null);

  const seenSeqsRef = useRef(new Set());
  const lastSeqRef = useRef(readStoredSeq(matchId));
  const onLeaderboardRef = useRef(onLeaderboardUpdate);
  const onChatRef = useRef(onChatMessage);

  useEffect(() => {
    onLeaderboardRef.current = onLeaderboardUpdate;
  }, [onLeaderboardUpdate]);

  useEffect(() => {
    onChatRef.current = onChatMessage;
  }, [onChatMessage]);

  const upsertBalls = useCallback(
    (incoming) => {
      if (!incoming || incoming.length === 0) return;

      setBalls((prev) => {
        const bySeq = new Map(prev.map((b) => [Number(b.seq), b]));
        let changed = false;

        for (const ball of incoming) {
          const seq = Number(ball.seq);
          if (!Number.isFinite(seq)) continue;
          if (!seenSeqsRef.current.has(seq)) {
            seenSeqsRef.current.add(seq);
            bySeq.set(seq, { ...ball, seq });
            changed = true;
          }
          if (seq > lastSeqRef.current) {
            lastSeqRef.current = seq;
            writeStoredSeq(matchId, seq);
            setLastSeq(seq);
          }
        }

        if (!changed) return prev;
        return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
      });
    },
    [matchId]
  );

  // Hydrate full ball history once on mount so returning users with a saved lastSeq still see prior balls.
  useEffect(() => {
    let active = true;
    setInitialLoading(true);
    setError(null);

    apiFetch(`/api/matches/${encodeURIComponent(matchId)}/balls?since=0`)
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data?.balls) ? data.balls : [];
        upsertBalls(list);
        setInitialLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message || 'Failed to load match history');
        setInitialLoading(false);
      });

    return () => {
      active = false;
    };
  }, [matchId, upsertBalls]);

  // Persistent WebSocket connection with exponential backoff reconnect.
  useEffect(() => {
    let unmounted = false;
    let ws = null;
    let reconnectTimer = null;
    let attempt = 0;

    function connect() {
      if (unmounted) return;

      setConnectionStatus(attempt === 0 ? 'connecting' : 'reconnecting');
      const since = lastSeqRef.current;
      const url = `${WS_URL}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;

      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (unmounted) {
          ws.close();
          return;
        }
        attempt = 0;
        setConnectionStatus('live');
        setError(null);
      };

      ws.onmessage = (event) => {
        if (unmounted) return;
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === 'ball') {
          const { type: _type, scoreboard: nextScoreboard, ...ballFields } = msg;
          upsertBalls([ballFields]);
          if (nextScoreboard) {
            setScoreboard(nextScoreboard);
          }
        } else if (msg.type === 'commentary_update') {
          const seq = Number(msg.seq);
          if (Number.isFinite(seq) && typeof msg.commentary === 'string') {
            setBalls((prev) =>
              prev.map((b) => (b.seq === seq ? { ...b, commentary: msg.commentary } : b))
            );
          }
        } else if (msg.type === 'leaderboard_update') {
          if (onLeaderboardRef.current) {
            onLeaderboardRef.current(msg);
          }
        } else if (msg.type === 'chat' && msg.message) {
          if (onChatRef.current) {
            onChatRef.current(msg.message);
          }
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        scheduleReconnect();
      };

      ws.onerror = () => {
        if (unmounted) return;
        try {
          ws.close();
        } catch {
          // ignore
        }
      };
    }

    function scheduleReconnect() {
      if (unmounted) return;
      setConnectionStatus('reconnecting');
      const delay = Math.min(BASE_BACKOFF_MS * Math.pow(2, attempt), MAX_BACKOFF_MS);
      attempt += 1;
      reconnectTimer = setTimeout(connect, delay);
    }

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        ws.onclose = null;
        ws.onerror = null;
        ws.close();
      }
    };
  }, [matchId, upsertBalls]);

  return {
    balls,
    scoreboard,
    connectionStatus,
    lastSeq,
    initialLoading,
    error,
  };
}
