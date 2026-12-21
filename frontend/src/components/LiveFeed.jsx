import Spinner from './Spinner';

function getBallBadge(ball) {
  if (ball.is_wicket) {
    return { label: 'W', cls: 'bg-rose-500 text-white border-rose-400' };
  }
  if (ball.extra_type === 'wide') {
    return { label: 'WD', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' };
  }
  if (ball.extra_type === 'noball') {
    return { label: 'NB', cls: 'bg-orange-500/20 text-orange-300 border-orange-500/40' };
  }
  if (ball.runs_batter === 6) {
    return { label: '6', cls: 'bg-emerald-500 text-slate-950 border-emerald-400' };
  }
  if (ball.runs_batter === 4) {
    return { label: '4', cls: 'bg-sky-500 text-slate-950 border-sky-400' };
  }
  if (ball.runs_batter === 0 && ball.runs_extras === 0) {
    return { label: '•', cls: 'bg-slate-800 text-slate-400 border-slate-700' };
  }
  return {
    label: String(ball.runs_batter + ball.runs_extras),
    cls: 'bg-slate-800 text-slate-100 border-slate-600',
  };
}

export default function LiveFeed({ balls, initialLoading, error, lastSeq }) {
  if (initialLoading && balls.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-slate-800 bg-slate-900/50 py-14 text-slate-400">
        <Spinner size="lg" label="Loading live commentary..." />
        <p className="text-sm">Connecting to live commentary...</p>
      </div>
    );
  }

  if (error && balls.length === 0) {
    return (
      <div
        role="alert"
        className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200"
      >
        {error}
      </div>
    );
  }

  if (balls.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-10 text-center">
        <p className="text-sm font-medium text-slate-200">Waiting for the first delivery</p>
        <p className="mt-1 text-xs text-slate-400">
          Balls appear here automatically every few seconds as they are bowled.
        </p>
      </div>
    );
  }

  const ordered = [...balls].reverse();
  const recentSix = balls.slice(-8);

  return (
    <section aria-label="Ball by ball live feed" className="space-y-4">
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200"
        >
          {error}
        </div>
      )}

      {/* Recent deliveries strip */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Recent balls
          </span>
          <span className="tabular-nums text-[11px] text-slate-500">seq #{lastSeq}</span>
        </div>
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {recentSix.map((ball) => {
            const badge = getBallBadge(ball);
            return (
              <div
                key={ball.seq}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-xs font-bold tabular-nums ${badge.cls}`}
                title={`${ball.over_number - 1}.${ball.ball_in_over} ${ball.bowler} to ${ball.batter}`}
              >
                {badge.label}
              </div>
            );
          })}
        </div>
      </div>

      {/* Ball-by-ball commentary list */}
      <ul className="space-y-2.5" aria-live="polite" aria-relevant="additions text">
        {ordered.map((ball) => {
          const badge = getBallBadge(ball);
          const overLabel = `${Math.max(0, (Number(ball.over_number) || 1) - 1)}.${ball.ball_in_over}`;

          return (
            <li
              key={ball.seq}
              className="flex items-start gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 transition hover:border-slate-700"
            >
              <div className="flex shrink-0 flex-col items-center gap-1">
                <span
                  className={`flex h-9 w-9 items-center justify-center rounded-full border text-xs font-bold tabular-nums ${badge.cls}`}
                >
                  {badge.label}
                </span>
                <span className="tabular-nums text-[11px] font-medium text-slate-400">
                  {overLabel}
                </span>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                  <span className="font-semibold text-slate-200">{ball.bowler}</span>
                  <span className="text-slate-500">to</span>
                  <span className="font-semibold text-emerald-300">{ball.batter}</span>
                  <span className="ml-auto text-[10px] uppercase tracking-wider text-slate-500">
                    Inn {ball.innings}
                  </span>
                </div>
                <p className="mt-1 text-sm leading-relaxed text-slate-300">
                  {ball.commentary || 'Updating commentary...'}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
