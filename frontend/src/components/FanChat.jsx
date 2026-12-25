import { useState, useRef, useEffect } from 'react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import Spinner from './Spinner';

export default function FanChat({ matchId, messages, onMessageSent, onRequireAuth }) {
  const { token, isAuthenticated, user } = useAuth();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');

    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }

    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    try {
      const data = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
        method: 'POST',
        token,
        body: { text: trimmed },
      });
      setText('');
      if (data?.message && onMessageSent) {
        onMessageSent(data.message);
      }
    } catch (err) {
      if (err.status === 422) {
        setError('Message blocked by moderation. Please keep chat respectful.');
      } else if (err.status === 429) {
        setError('Slow down! Rate limit is 5 messages per 10 seconds.');
      } else {
        setError(err.message || 'Failed to send message.');
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <section
      aria-label="Fan chat"
      className="flex h-[calc(100vh-14.5rem)] min-h-[380px] max-h-[620px] flex-col rounded-2xl border border-slate-800 bg-slate-900/80"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <h2 className="text-sm font-bold text-white">Fan Chat</h2>
        <span className="text-[11px] text-slate-400">5 msgs / 10s • Moderated</span>
      </div>

      <div
        className="flex-1 space-y-2.5 overflow-y-auto px-4 py-3"
        aria-live="polite"
        aria-relevant="additions"
      >
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-sm font-medium text-slate-300">No messages yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Start cheering for your team — messages appear live for everyone!
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isMe = user && Number(user.id) === Number(msg.user_id);
            return (
              <div
                key={msg.id || `${msg.user_id}-${msg.created_at}`}
                className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
              >
                <span className="mb-0.5 text-[10px] font-medium text-slate-400">
                  {msg.userName || msg.user_name || (isMe ? 'You' : `Fan #${msg.user_id}`)}
                </span>
                <div
                  className={`max-w-[85%] break-words rounded-2xl px-3.5 py-2 text-sm ${
                    isMe
                      ? 'rounded-tr-sm bg-emerald-500 text-slate-950'
                      : 'rounded-tl-sm border border-slate-700 bg-slate-800 text-slate-100'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            );
          })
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

        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <label htmlFor="chat-input" className="sr-only">
            Chat message
          </label>
          <input
            id="chat-input"
            type="text"
            maxLength={500}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={isAuthenticated ? 'Type a message...' : 'Sign in to join fan chat...'}
            className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || (isAuthenticated && !text.trim())}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {sending ? <Spinner size="sm" label="Sending..." /> : 'Send'}
          </button>
        </form>
      </div>
    </section>
  );
}
