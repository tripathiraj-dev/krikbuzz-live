import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import Spinner from './Spinner';

const BUCKETS = [
  { id: '0-5', label: '0–5 runs', hint: 'Tight over' },
  { id: '6-10', label: '6–10 runs', hint: 'Balanced' },
  { id: '11+', label: '11+ runs', hint: 'Big over' },
];

export default function PredictAndRank({
  matchId,
  currentInnings,
  currentLegalBalls,
  leaderboardRefreshKey,
  onRequireAuth,
}) {
  const { token, isAuthenticated, user } = useAuth();
  const [selectedBucket, setSelectedBucket] = useState('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');
  const [lockedOvers, setLockedOvers] = useState({});
  const [submittedOvers, setSubmittedOvers] = useState({});

  const [leaderboard, setLeaderboard] = useState([]);
  const [lbLoading, setLbLoading] = useState(true);
  const [lbError, setLbError] = useState('');

  const upcomingOver = Math.floor((currentLegalBalls || 0) / 6) + 2;
  const overKey = `${currentInnings}-${upcomingOver}`;
  const isLocked = Boolean(lockedOvers[overKey]);
  const existingPick = submittedOvers[overKey];

  const loadLeaderboard = useCallback(async () => {
    setLbError('');
    try {
      const data = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
      setLeaderboard(Array.isArray(data?.leaderboard) ? data.leaderboard : []);
    } catch (err) {
      setLbError(err.message || 'Failed to load leaderboard');
    } finally {
      setLbLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    loadLeaderboard();
  }, [loadLeaderboard, leaderboardRefreshKey]);

  async function handlePredict(e) {
    e.preventDefault();
    setSubmitError('');
    setSubmitSuccess('');

    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }

    setSubmitting(true);
    try {
      await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
        method: 'POST',
        token,
        body: {
          innings: currentInnings,
          over: upcomingOver,
          bucket: selectedBucket,
        },
      });
      setSubmittedOvers((prev) => ({ ...prev, [overKey]: selectedBucket }));
      setSubmitSuccess(`Locked in ${selectedBucket} runs for Over ${upcomingOver}!`);
    } catch (err) {
      if (err.status === 409) {
        if ((err.message || '').toLowerCase().includes('locked')) {
          setLockedOvers((prev) => ({ ...prev, [overKey]: true }));
        }
        setSubmitError(err.message || 'Predictions are locked for this over.');
      } else {
        setSubmitError(err.message || 'Could not submit prediction.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section aria-label="Over predictions and leaderboard" className="space-y-4">
      {/* Prediction Card */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-white">Predict Over {upcomingOver}</h2>
            <p className="text-xs text-slate-400">
              Innings {currentInnings} • 10 pts exact, 3 pts adjacent, 0 pts opposite
            </p>
          </div>
          {isLocked ? (
            <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-rose-300">
              Locked
            </span>
          ) : existingPick ? (
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              Picked: {existingPick}
            </span>
          ) : (
            <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-sky-300">
              Open
            </span>
          )}
        </div>

        <form onSubmit={handlePredict} className="space-y-3">
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Run bucket">
            {BUCKETS.map((b) => {
              const active = selectedBucket === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={isLocked || Boolean(existingPick)}
                  onClick={() => setSelectedBucket(b.id)}
                  className={`rounded-xl border px-2 py-3 text-center transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    active
                      ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <div className="tabular-nums text-sm font-bold">{b.label}</div>
                  <div className="mt-0.5 text-[10px] text-slate-400">{b.hint}</div>
                </button>
              );
            })}
          </div>

          {submitError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            >
              {submitError}
            </div>
          )}

          {submitSuccess && (
            <div
              role="status"
              className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
            >
              {submitSuccess}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || isLocked || Boolean(existingPick)}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting && <Spinner size="sm" label="Submitting prediction..." />}
            {!isAuthenticated
              ? 'Sign in to Predict'
              : isLocked
                ? 'Over Locked'
                : existingPick
                  ? `Predicted ${existingPick}`
                  : `Lock Prediction (${selectedBucket})`}
          </button>
        </form>
      </div>

      {/* Leaderboard Card */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold text-white">Live Leaderboard</h2>
          <button
            type="button"
            onClick={loadLeaderboard}
            className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
          >
            Refresh
          </button>
        </div>

        {lbLoading ? (
          <div className="flex items-center justify-center py-8 text-slate-400">
            <Spinner label="Loading leaderboard..." />
          </div>
        ) : lbError ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200"
          >
            {lbError}
          </div>
        ) : leaderboard.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 py-8 text-center">
            <p className="text-sm text-slate-300">No predictions scored yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Lock a prediction above to claim the top spot!
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-2 pr-2 font-semibold">#</th>
                  <th className="py-2 pr-2 font-semibold">Fan</th>
                  <th className="py-2 pr-2 text-right font-semibold">Exact</th>
                  <th className="py-2 text-right font-semibold">Pts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {leaderboard.map((row, idx) => {
                  const isMe = user && Number(user.id) === Number(row.userId);
                  return (
                    <tr
                      key={row.userId}
                      className={isMe ? 'bg-emerald-500/10 text-emerald-100' : 'text-slate-200'}
                    >
                      <td className="tabular-nums py-2.5 pr-2 font-semibold text-slate-400">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 pr-2 font-medium">
                        {row.name}
                        {isMe && (
                          <span className="ml-1.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                            You
                          </span>
                        )}
                      </td>
                      <td className="tabular-nums py-2.5 pr-2 text-right text-slate-400">
                        {row.correctCount}
                      </td>
                      <td className="tabular-nums py-2.5 text-right font-bold text-emerald-400">
                        {row.totalPoints}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
