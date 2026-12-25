import { useAuth } from '../context/AuthContext';

export default function ScoreboardHeader({
  match,
  scoreboard,
  currentInnings,
  connectionStatus,
  onOpenAuth,
}) {
  const { user, isAuthenticated, logout } = useAuth();

  const teamA = match?.team_a || 'India';
  const teamB = match?.team_b || 'Australia';
  const battingTeam = currentInnings % 2 === 1 ? teamA : teamB;
  const bowlingTeam = currentInnings % 2 === 1 ? teamB : teamA;

  const runs = scoreboard?.runs ?? 0;
  const wickets = scoreboard?.wickets ?? 0;
  const overs = scoreboard?.overs ?? '0.0';
  const runRate = typeof scoreboard?.runRate === 'number' ? scoreboard.runRate.toFixed(2) : '0.00';

  const statusBadge = {
    live: {
      dot: 'bg-emerald-400 animate-pulse',
      pill: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
      text: 'LIVE',
    },
    reconnecting: {
      dot: 'bg-amber-400 animate-ping',
      pill: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      text: 'RECONNECTING',
    },
    connecting: {
      dot: 'bg-sky-400 animate-pulse',
      pill: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
      text: 'CONNECTING',
    },
  }[connectionStatus] || {
    dot: 'bg-slate-400',
    pill: 'border-slate-700 bg-slate-800 text-slate-300',
    text: 'OFFLINE',
  };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-slate-950/95 backdrop-blur-md">
      <div className="mx-auto max-w-3xl px-4 py-3">
        {/* Top brand & auth row */}
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500 text-xs font-black text-slate-950 shadow-sm">
              KB
            </div>
            <span className="whitespace-nowrap text-sm font-bold tracking-tight text-white">
              Krikbuzz <span className="text-emerald-400">Live</span>
            </span>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider ${statusBadge.pill}`}
              aria-live="polite"
            >
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusBadge.dot}`} aria-hidden="true" />
              {statusBadge.text}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {isAuthenticated ? (
              <>
                <span className="hidden max-w-[120px] truncate text-xs text-slate-300 sm:inline">
                  {user.name}
                </span>
                <button
                  type="button"
                  onClick={logout}
                  className="whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:text-white"
                >
                  Logout
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="whitespace-nowrap rounded-lg bg-emerald-500 px-3 py-1 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
              >
                Sign in
              </button>
            )}
          </div>
        </div>

        {/* Score row */}
        <div className="flex items-end justify-between gap-2.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-2.5 sm:gap-3 sm:px-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-medium uppercase tracking-wide text-slate-400 sm:text-xs">
              <span className="whitespace-nowrap">
                {teamA} <span className="text-slate-600">vs</span> {teamB}
              </span>
              <span className="whitespace-nowrap rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                Inn {currentInnings}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="whitespace-nowrap text-sm font-bold text-white sm:text-base">
                {battingTeam}
              </span>
              <span className="tabular-nums whitespace-nowrap text-xl font-extrabold tracking-tight text-emerald-400 sm:text-2xl">
                {runs}/{wickets}
              </span>
              <span className="tabular-nums whitespace-nowrap text-xs font-medium text-slate-300 sm:text-sm">
                ({overs})
              </span>
            </div>
          </div>

          <div className="shrink-0 text-right">
            <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">CRR</p>
            <p className="tabular-nums whitespace-nowrap text-base font-bold text-white sm:text-lg">
              {runRate}
            </p>
            <p className="whitespace-nowrap text-[10px] text-slate-500">vs {bowlingTeam}</p>
          </div>
        </div>
      </div>
    </header>
  );
}
