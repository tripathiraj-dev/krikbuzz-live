import { useState, useEffect, useMemo, useCallback } from 'react';
import { apiFetch } from './api/client';
import { useMatchSocket } from './hooks/useMatchSocket';
import ScoreboardHeader from './components/ScoreboardHeader';
import LiveFeed from './components/LiveFeed';
import PredictAndRank from './components/PredictAndRank';
import FanChat from './components/FanChat';
import AskMatch from './components/AskMatch';
import AuthModal from './components/AuthModal';

const MATCH_ID = 'demo';

const TABS = [
  { id: 'feed', label: 'Live Feed' },
  { id: 'predict', label: 'Predict & Rank' },
  { id: 'chat', label: 'Fan Chat' },
  { id: 'ask', label: 'Ask Match' },
];

function computeScoreboard(balls, innings) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const ball of balls) {
    if (Number(ball.innings) !== innings) continue;
    runs += (Number(ball.runs_batter) || 0) + (Number(ball.runs_extras) || 0);
    if (ball.is_wicket) wickets += 1;
    if (ball.is_legal_delivery) legalBalls += 1;
  }

  return {
    runs,
    wickets,
    legalBalls,
    overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`,
    runRate: legalBalls === 0 ? 0 : Number((runs / (legalBalls / 6)).toFixed(2)),
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState('feed');
  const [match, setMatch] = useState({
    id: MATCH_ID,
    team_a: 'India',
    team_b: 'Australia',
    status: 'live',
    current_innings: 1,
  });
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [leaderboardRefreshKey, setLeaderboardRefreshKey] = useState(0);
  const [chatMessages, setChatMessages] = useState([]);

  const handleOpenAuth = useCallback(() => setAuthModalOpen(true), []);
  const handleCloseAuth = useCallback(() => setAuthModalOpen(false), []);

  const handleLeaderboardUpdate = useCallback(() => {
    setLeaderboardRefreshKey((k) => k + 1);
  }, []);

  const handleChatMessage = useCallback((message) => {
    setChatMessages((prev) => {
      if (message.id && prev.some((m) => m.id === message.id)) {
        return prev;
      }
      return [...prev, message];
    });
  }, []);

  const { balls, scoreboard: wsScoreboard, connectionStatus, lastSeq, initialLoading, error } =
    useMatchSocket(MATCH_ID, {
      onLeaderboardUpdate: handleLeaderboardUpdate,
      onChatMessage: handleChatMessage,
    });

  useEffect(() => {
    apiFetch('/api/matches')
      .then((data) => {
        const found = (data?.matches || []).find((m) => m.id === MATCH_ID);
        if (found) setMatch(found);
      })
      .catch(() => {
        // Header falls back to default demo match metadata gracefully.
      });

    apiFetch(`/api/matches/${encodeURIComponent(MATCH_ID)}/chat`)
      .then((data) => {
        if (Array.isArray(data?.messages)) {
          setChatMessages(data.messages);
        }
      })
      .catch(() => {
        // Chat falls back to live-only messages if history fetch fails.
      });
  }, []);

  const currentInnings = useMemo(() => {
    if (balls.length > 0) {
      return Number(balls[balls.length - 1].innings) || 1;
    }
    return Number(match?.current_innings) || 1;
  }, [balls, match]);

  const scoreboard = useMemo(() => {
    if (wsScoreboard) return wsScoreboard;
    if (balls.length > 0) return computeScoreboard(balls, currentInnings);
    return match?.scoreboard || { runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 };
  }, [wsScoreboard, balls, currentInnings, match]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <ScoreboardHeader
        match={match}
        scoreboard={scoreboard}
        currentInnings={currentInnings}
        connectionStatus={connectionStatus}
        onOpenAuth={handleOpenAuth}
      />

      <main className="mx-auto max-w-3xl px-3 pb-10 pt-3 sm:px-4">
        {/* Mobile-first tab bar */}
        <nav
          aria-label="Match centre sections"
          className="mb-4 flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/90 p-1"
          role="tablist"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`tab-${tab.id}`}
                aria-selected={active}
                aria-controls={`panel-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`shrink-0 flex-1 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition sm:text-sm ${
                  active
                    ? 'bg-emerald-500 text-slate-950 shadow'
                    : 'text-slate-400 hover:bg-slate-800/70 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        <div
          id={`panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`tab-${activeTab}`}
        >
          {activeTab === 'feed' && (
            <LiveFeed
              balls={balls}
              initialLoading={initialLoading}
              error={error}
              lastSeq={lastSeq}
            />
          )}

          {activeTab === 'predict' && (
            <PredictAndRank
              matchId={MATCH_ID}
              currentInnings={currentInnings}
              currentLegalBalls={scoreboard.legalBalls}
              leaderboardRefreshKey={leaderboardRefreshKey}
              onRequireAuth={() => setAuthModalOpen(true)}
            />
          )}

          {activeTab === 'chat' && (
            <FanChat
              matchId={MATCH_ID}
              messages={chatMessages}
              onMessageSent={handleChatMessage}
              onRequireAuth={() => setAuthModalOpen(true)}
            />
          )}

          {activeTab === 'ask' && (
            <AskMatch
              matchId={MATCH_ID}
              onRequireAuth={() => setAuthModalOpen(true)}
            />
          )}
        </div>
      </main>

      <AuthModal
        isOpen={authModalOpen}
        onClose={handleCloseAuth}
      />
    </div>
  );
}
