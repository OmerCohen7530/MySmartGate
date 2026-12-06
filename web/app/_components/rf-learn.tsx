'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { CircleCheck, RadioTower, RotateCcw, TriangleAlert, WifiOff, X } from 'lucide-react';
import { getRfLearnSessionAction, startRfLearnAction } from '@/app/actions/gates';
import { createClient } from '@/lib/supabase/client';
import { cn, RF_LEARN_TIMEOUT_MS } from '@/lib/utils';
import type { RfLearnSession } from '@/lib/gates';
import { OpenGateButton } from './open-gate-button';
import { primaryButtonClass, secondaryButtonClass, Spinner } from './ui';
import { useNow } from './use-now';

type Phase =
  | { kind: 'starting' }
  | { kind: 'waiting'; sessionId: string; startedAt: number }
  | { kind: 'captured'; session: RfLearnSession }
  | { kind: 'timeout' }
  | { kind: 'no_response' }
  | { kind: 'error'; message: string };

const POLL_MS = 1500;

/** "Learn / Replace Remote Control" button that opens the scan panel. */
export function RfLearnButton({
  gateId,
  gateName,
  label,
  className,
}: {
  gateId: string;
  gateName: string;
  label: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className ?? primaryButtonClass}>
        <RadioTower className="h-5 w-5" aria-hidden /> {label}
      </button>
      {open && <RfLearnPanel gateId={gateId} gateName={gateName} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Modal flow: start → (device claims the session) → animated "waiting" with a 30 s ring →
 * captured (code hint + Test Open Gate) | timeout (retry) | no_response (device offline).
 *
 * The device broadcasts `learn_rf_result` on gate-device:<gateId>. That public channel is only a
 * nudge: the shown result always comes from the database (getRfLearnSessionAction), so a forged
 * broadcast cannot fake a success. Polling covers a missed broadcast.
 */
function RfLearnPanel({ gateId, gateName, onClose }: { gateId: string; gateName: string; onClose: () => void }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' });
  const supabaseRef = useRef<ReturnType<typeof createClient> | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runRef = useRef(0); // guards against callbacks of an older attempt

  const stopWatching = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    if (channelRef.current && supabaseRef.current) supabaseRef.current.removeChannel(channelRef.current);
    channelRef.current = null;
  }, []);

  const start = useCallback(async () => {
    stopWatching();
    const run = ++runRef.current;
    setPhase({ kind: 'starting' });

    const res = await startRfLearnAction(gateId).catch(() => ({ ok: false as const, error: 'No connection. Try again.' }));
    if (run !== runRef.current) return;
    if (!res.ok) return setPhase({ kind: 'error', message: res.error });

    const sessionId = res.sessionId;
    setPhase({ kind: 'waiting', sessionId, startedAt: Date.now() });

    const check = async () => {
      if (run !== runRef.current) return;
      const st = await getRfLearnSessionAction(gateId, sessionId).catch(() => null);
      if (run !== runRef.current) return;
      const s = st?.ok ? st.session : null;
      if (s && (s.status === 'captured' || s.status === 'timeout' || s.status === 'no_response')) {
        stopWatching();
        if (s.status === 'captured') {
          setPhase({ kind: 'captured', session: s });
          if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate?.([40, 60, 40]);
          router.refresh();
        } else {
          setPhase({ kind: s.status });
        }
        return;
      }
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(check, POLL_MS);
    };

    const supabase = (supabaseRef.current ??= createClient());
    channelRef.current = supabase
      .channel(`gate-device:${gateId}`, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'learn_rf_result' }, ({ payload }) => {
        if ((payload as { session_id?: string })?.session_id === sessionId) check();
      })
      .subscribe();
    timerRef.current = setTimeout(check, POLL_MS);
  }, [gateId, router, stopWatching]);

  // Kick off the first scan on open (deferred, so a Strict Mode double-mount starts only one).
  useEffect(() => {
    const t = setTimeout(start, 0);
    return () => clearTimeout(t);
  }, [start]);

  useEffect(
    () => () => {
      runRef.current++;
      stopWatching();
    },
    [stopWatching],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rf-learn-title"
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md rounded-3xl border border-white/10 bg-[#0c1016] p-6 pb-8 shadow-2xl"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute end-3 top-3 inline-flex h-11 w-11 items-center justify-center rounded-xl text-white/50 hover:bg-white/5 hover:text-white"
        >
          <X className="h-5 w-5" aria-hidden />
        </button>
        <h2 id="rf-learn-title" className="mb-1 pe-10 text-lg font-bold">
          Learn remote control
        </h2>
        <p className="mb-2 text-sm text-white/40" dir="auto">
          {gateName}
        </p>

        <div aria-live="polite">
          {phase.kind === 'starting' && (
            <div className="flex flex-col items-center gap-3 py-14 text-white/60">
              <Spinner />
              Contacting the controller…
            </div>
          )}
          {phase.kind === 'waiting' && <Waiting startedAt={phase.startedAt} />}
          {phase.kind === 'captured' && <Captured session={phase.session} gateId={gateId} gateName={gateName} onDone={onClose} />}
          {phase.kind === 'timeout' && (
            <Retry
              icon={<TriangleAlert className="h-10 w-10 text-amber-300" aria-hidden />}
              title="No signal received"
              text="Hold the remote right next to the controller's receiver and press the open button for 2–3 seconds."
              onRetry={start}
            />
          )}
          {phase.kind === 'no_response' && (
            <Retry
              icon={<WifiOff className="h-10 w-10 text-amber-300" aria-hidden />}
              title="The controller did not respond"
              text="Check that it is powered and shows Online, then try again."
              onRetry={start}
            />
          )}
          {phase.kind === 'error' && (
            <Retry icon={<TriangleAlert className="h-10 w-10 text-red-300" aria-hidden />} title="Could not start" text={phase.message} onRetry={start} />
          )}
        </div>
      </div>
    </div>
  );
}

function Waiting({ startedAt }: { startedAt: number }) {
  const now = useNow();
  const left = now === 0 ? RF_LEARN_TIMEOUT_MS : Math.max(0, startedAt + RF_LEARN_TIMEOUT_MS - now);
  const R = 52;
  const C = 2 * Math.PI * R;

  return (
    <div className="flex flex-col items-center">
      <div className="relative my-6 flex h-56 w-56 items-center justify-center">
        {[0, 0.8, 1.6].map((delay) => (
          <span
            key={delay}
            className="animate-radar-wave absolute inset-8 rounded-full border-2 border-emerald-400/70"
            style={{ animationDelay: `${delay}s` }}
            aria-hidden
          />
        ))}
        <svg viewBox="0 0 120 120" className="absolute inset-10 -rotate-90" aria-hidden>
          <circle cx="60" cy="60" r={R} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="5" />
          <circle
            cx="60"
            cy="60"
            r={R}
            fill="none"
            stroke="#34d399"
            strokeWidth="5"
            strokeLinecap="round"
            strokeDasharray={C}
            strokeDashoffset={C * (1 - left / RF_LEARN_TIMEOUT_MS)}
            className="transition-[stroke-dashoffset] duration-1000 ease-linear"
          />
        </svg>
        <div className="relative flex h-20 w-20 flex-col items-center justify-center rounded-2xl bg-emerald-500 text-black shadow-lg shadow-emerald-500/30">
          <RadioTower className="h-9 w-9" aria-hidden />
        </div>
        <span className="absolute -bottom-1 rounded-full border border-white/10 bg-black/60 px-2.5 py-0.5 text-sm font-semibold tabular-nums text-emerald-300">
          {Math.ceil(left / 1000)}s
        </span>
      </div>
      <p className="mb-4 font-semibold text-emerald-300">Waiting for remote signal…</p>
      <ol className="w-full space-y-2 text-sm text-white/60">
        {['Stand next to the gate controller.', 'Hold your physical gate remote close to it.', 'Press the remote’s OPEN button for 2–3 seconds.'].map((t, i) => (
          <li key={t} className="flex items-start gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/5 text-xs font-bold text-white/70">{i + 1}</span>
            {t}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Captured({ session, gateId, gateName, onDone }: { session: RfLearnSession; gateId: string; gateName: string; onDone: () => void }) {
  return (
    <div className="flex flex-col items-center text-center">
      <div className="animate-pop-in my-6 flex h-24 w-24 items-center justify-center rounded-full bg-emerald-400/15">
        <CircleCheck className="h-14 w-14 text-emerald-400" aria-hidden />
      </div>
      <p className="text-lg font-bold">Remote learned!</p>
      <dl className="mt-3 grid w-full grid-cols-3 gap-2 text-sm">
        {[
          ['Code', session.rfCodeHint ?? '—'],
          ['Bits', session.rfBits ?? '—'],
          ['Protocol', session.rfProtocol ?? '—'],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-white/10 bg-white/5 px-2 py-2">
            <dt className="text-xs text-white/40">{k}</dt>
            <dd className="font-mono font-semibold" dir="ltr">
              {v}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-white/40">The full code stays on the controller and is never sent to the cloud.</p>
      <div className="mt-6">
        <OpenGateButton gateId={gateId} gateName={gateName} compact />
      </div>
      <button type="button" onClick={onDone} className={cn(secondaryButtonClass, 'mt-2 w-full')}>
        Done
      </button>
    </div>
  );
}

function Retry({ icon, title, text, onRetry }: { icon: React.ReactNode; title: string; text: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center py-6 text-center">
      <div className="animate-pop-in mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-white/5">{icon}</div>
      <p className="font-bold">{title}</p>
      <p className="mt-1 text-sm text-white/50">{text}</p>
      <button type="button" onClick={onRetry} className={cn(primaryButtonClass, 'mt-6')}>
        <RotateCcw className="h-5 w-5" aria-hidden /> Scan again
      </button>
    </div>
  );
}
