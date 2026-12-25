import { useState, useRef, useEffect } from 'react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import Spinner from './Spinner';

const QUICK_QUESTIONS = [
  'Who is the top scorer?',
  'Current run rate?',
  'Who has the most wickets?',
  'Summarize the last few balls',
];

export default function AskMatch({ matchId, onRequireAuth }) {
  const { token, isAuthenticated } = useAuth();
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState([]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [items.length, asking]);

  async function submitQuestion(qText) {
    setError('');
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }

    const trimmed = qText.trim();
    if (!trimmed || asking) return;

    setQuestion('');
    setItems((prev) => [...prev, { id: `q-${Date.now()}`, role: 'user', text: trimmed }]);
    setAsking(true);

    try {
      const data = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
        method: 'POST',
        token,
        body: { question: trimmed },
      });
      setItems((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: data?.answer || 'No answer returned.',
        },
      ]);
    } catch (err) {
      setError(err.message || 'Failed to get an answer.');
    } finally {
      setAsking(false);
    }
  }

  return (
    <section
      aria-label="Ask the match AI"
      className="flex h-[calc(100vh-14.5rem)] min-h-[380px] max-h-[620px] flex-col rounded-2xl border border-slate-800 bg-slate-900/80"
    >
      <div className="border-b border-slate-800 px-4 py-3">
        <h2 className="text-sm font-bold text-white">Ask the Match</h2>
        <p className="text-[11px] text-slate-400">
          Grounded strictly in stored ball-by-ball stats — zero guesswork.
        </p>
      </div>

      {/* Quick questions */}
      <div className="flex gap-2 overflow-x-auto border-b border-slate-800/70 px-4 py-2.5">
        {QUICK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => submitQuestion(q)}
            disabled={asking}
            className="shrink-0 rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-xs font-medium text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      <div
        className="flex-1 space-y-3 overflow-y-auto px-4 py-3"
        aria-live="polite"
        aria-relevant="additions"
      >
        {items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-sm font-medium text-slate-300">Ask anything about this match</p>
            <p className="mt-1 max-w-xs text-xs text-slate-500">
              Try a quick question above or ask about batter strike rates, bowler economy, or recent
              overs.
            </p>
          </div>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className={`flex ${item.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[85%] break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                  item.role === 'user'
                    ? 'rounded-tr-sm bg-emerald-500 text-slate-950'
                    : 'rounded-tl-sm border border-slate-700 bg-slate-800 text-slate-100'
                }`}
              >
                {item.text}
              </div>
            </div>
          ))
        )}

        {asking && (
          <div className="flex justify-start">
            <div className="inline-flex items-center gap-2 rounded-2xl rounded-tl-sm border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-xs text-slate-300">
              <Spinner size="sm" label="Analyzing match stats..." />
              <span>Checking match stats...</span>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-slate-800 p-3">
        {error && (
          <div
            role="alert"
            className="mb-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {error}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitQuestion(question);
          }}
          className="flex items-center gap-2"
        >
          <label htmlFor="ask-input" className="sr-only">
            Ask a question about the match
          </label>
          <input
            id="ask-input"
            type="text"
            maxLength={500}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={isAuthenticated ? 'Ask about scores, batters, bowlers...' : 'Sign in to ask the match...'}
            className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={asking || (isAuthenticated && !question.trim())}
            className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500 px-4 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Ask
          </button>
        </form>
      </div>
    </section>
  );
}
