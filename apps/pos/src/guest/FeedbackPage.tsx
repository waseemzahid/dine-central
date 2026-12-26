import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { call, send } from './api';
import { Brand, Notice, Shell, btnPrimary, field } from './ui';
import { tr } from '../lib/i18n';

const WORDS = ['', 'Not good', 'Could be better', 'Fine', 'Very good', 'Loved it'];

/** The after-meal question from the WhatsApp message (Day 34): stars and a few words. */
export function FeedbackPage() {
  const { token = '' } = useParams();
  const fb = useQuery({
    queryKey: ['feedback', token],
    queryFn: () =>
      call<{ restaurant: { name: string; logoUrl: string | null }; answered: boolean }>(
        `/feedback/${token}`,
      ),
  });
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await send(`/feedback/${token}`, { rating, comment: comment.trim() || null });
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (fb.error)
    return (
      <Shell>
        <p className="px-6 py-24 text-center text-muted">{(fb.error as Error).message}</p>
      </Shell>
    );
  if (!fb.data)
    return (
      <Shell>
        <div className="h-40 animate-pulse rounded-b-[32px] bg-espresso" />
      </Shell>
    );

  return (
    <Shell>
      <Brand
        name={fb.data.restaurant.name}
        logoUrl={fb.data.restaurant.logoUrl}
        sub="Thank you for visiting"
      />
      <div className="px-5 pt-8 text-center">
        {done || fb.data.answered ? (
          <>
            <p className="text-5xl">🙏</p>
            <h2 className="mt-4 text-2xl font-extrabold tracking-tight">{tr('Thank you!')}</h2>
            <p className="mt-1 text-muted">{tr('The team reads every answer.')}</p>
          </>
        ) : (
          <>
            <h2 className="text-2xl font-extrabold tracking-tight">{tr('How was your meal?')}</h2>
            <div
              className="mt-6 flex justify-center gap-1"
              role="radiogroup"
              aria-label={tr('Rating')}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  role="radio"
                  aria-checked={rating === n}
                  aria-label={tr('{0} star{1}', [n, n > 1 ? 's' : ''])}
                  onClick={() => setRating(n)}
                  className={`text-5xl transition active:scale-90 ${n <= rating ? 'text-amber-400' : 'text-stone-300'}`}
                >
                  ★
                </button>
              ))}
            </div>
            <p className="mt-2 h-6 font-semibold text-muted">{tr(WORDS[rating])}</p>
            <textarea
              className={`${field} mt-4 min-h-28`}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={tr('Anything you would like to tell us? (optional)')}
              maxLength={1000}
            />
            {error && (
              <div className="mt-3">
                <Notice tone="error">{error}</Notice>
              </div>
            )}
            <button
              className={`${btnPrimary} mt-5 w-full`}
              disabled={!rating || busy}
              onClick={submit}
            >
              {busy ? tr('Sending…') : tr('Send')}
            </button>
          </>
        )}
      </div>
    </Shell>
  );
}
