'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { CircleCheck, DoorOpen, TriangleAlert } from 'lucide-react';
import { getEventStatusAction, triggerOpenGateAction } from '@/app/actions/gates';
import { guestEventStatusAction, guestOpenGateAction } from '@/app/actions/guest';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

type Phase =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'opened' }
  | { kind: 'timeout' }
  | { kind: 'error'; message: string };

const CONFIRM_TIMEOUT_MS = 10_000;
const OPENED_RESET_MS = 3_000;
const TIMEOUT_MESSAGE = 'Device did not confirm in time — check gate power/Wi-Fi';
const POLL_MS = 1_000;

/**
 * The big OPEN button. Flow:
 *   tap → triggerOpenGateAction (server: 5 s debounce + insert pending event) → subscribe to
 *   postgres_changes on gate_events id=eq.<eventId> → "Opened!" when status becomes 'executed'.
 *
 * The confirmation is also polled from the server every second (getEventStatusAction), so the
 * button never depends on the realtime feed alone.
 *
 * With `guestToken` (the /guest/<token> page) the open goes through guestOpenGateAction, and the
 * confirmation is only polled (guestEventStatusAction): an anonymous visitor cannot subscribe to
 * gate_events, which RLS keeps to gate members.
 */
export function OpenGateButton({
  gateId,
  gateName,
  guestToken,
  compact = false,
  offline = false,
}: {
  gateId: string;
  gateName: string;
  guestToken?: string;
  /** Smaller button, e.g. "Test Open Gate" after learning a remote. */
  compact?: boolean;
  /** Presence says the controller is offline: still tappable (it may be reconnecting), but muted. */
  offline?: boolean;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const supabaseRef = useRef<ReturnType<typeof createClient> | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const cleanup = useCallback(() => {
    timersRef.current.forEach(clearTimeout);
    timersRef.current = [];
    if (channelRef.current && supabaseRef.current) supabaseRef.current.removeChannel(channelRef.current);
    channelRef.current = null;
  }, []);

  // The dashboard renders this with key={gateId}, so switching gates remounts a fresh button.
  useEffect(() => cleanup, [cleanup]);

  const later = useCallback((fn: () => void, ms: number) => {
    timersRef.current.push(setTimeout(fn, ms));
  }, []);

  const onExecuted = useCallback(() => {
    cleanup();
    setPhase({ kind: 'opened' });
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate?.([40, 60, 40]);
    if (!guestToken) router.refresh(); // audit log
    later(() => setPhase({ kind: 'idle' }), OPENED_RESET_MS);
  }, [cleanup, later, router, guestToken]);

  const handleOpen = async () => {
    if (phase.kind === 'sending') return;
    cleanup();
    setPhase({ kind: 'sending' });
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate?.(20);

    let res: Awaited<ReturnType<typeof triggerOpenGateAction>>;
    try {
      res = guestToken ? await guestOpenGateAction(guestToken) : await triggerOpenGateAction(gateId);
    } catch {
      res = { ok: false, error: 'No connection. Check your internet and try again.' };
    }
    if (!res.ok) {
      setPhase({ kind: 'error', message: res.error });
      later(() => setPhase((p) => (p.kind === 'error' ? { kind: 'idle' } : p)), 5000);
      return;
    }

    const eventId = res.eventId;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      onExecuted();
    };

    // Server polling (members and guests).
    const deadline = Date.now() + CONFIRM_TIMEOUT_MS + 20_000;
    const poll = async () => {
      if (done) return;
      const st = await (guestToken ? guestEventStatusAction(guestToken, eventId) : getEventStatusAction(gateId, eventId)).catch(
        () => null,
      );
      if (st?.ok && st.status === 'executed') return finish();
      if (!done && Date.now() < deadline && !(st?.ok && st.status === 'expired')) later(poll, POLL_MS);
    };
    later(poll, POLL_MS);

    if (guestToken) {
      later(() => {
        if (!done) setPhase({ kind: 'timeout' });
      }, CONFIRM_TIMEOUT_MS);
      return;
    }

    const supabase = (supabaseRef.current ??= createClient());

    const channel = supabase
      .channel(`gate-event:${eventId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'gate_events', filter: `id=eq.${eventId}` },
        (payload) => {
          const status = (payload.new as { status?: string }).status;
          if (status === 'executed') finish();
        },
      )
      .subscribe(async (status) => {
        if (status !== 'SUBSCRIBED') return;
        // The device can be faster than our subscription: catch an update we may have missed.
        const { data } = await supabase.from('gate_events').select('status').eq('id', eventId).maybeSingle();
        if (data?.status === 'executed') finish();
      });
    channelRef.current = channel;

    later(() => {
      if (!done) setPhase({ kind: 'timeout' });
      // Keep listening a bit longer: a late confirmation still flips the button to "Opened!".
      later(() => {
        if (!done) {
          cleanup();
          router.refresh();
        }
      }, 20_000);
    }, CONFIRM_TIMEOUT_MS);
  };

  const sending = phase.kind === 'sending';
  const opened = phase.kind === 'opened';
  const warn = phase.kind === 'timeout' || phase.kind === 'error';

  return (
    <div className="flex flex-col items-center gap-5">
      <div className="relative">
        {sending && <span className="animate-gate-ping absolute inset-0 rounded-full bg-emerald-400/40" aria-hidden />}
        <button
          type="button"
          onClick={handleOpen}
          disabled={sending}
          aria-label={`Open ${gateName}`}
          className={cn(
            'relative flex select-none flex-col items-center justify-center rounded-full border-4',
            'font-extrabold tracking-wide shadow-2xl transition-all duration-300 active:scale-95',
            compact ? 'h-36 w-36 gap-1.5 text-base' : 'h-60 w-60 gap-3 text-2xl',
            'focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300/50',
            phase.kind === 'idle' && !offline && 'border-emerald-300/40 bg-gradient-to-b from-emerald-400 to-emerald-600 text-black shadow-emerald-500/30',
            phase.kind === 'idle' && offline && 'border-amber-300/25 bg-gradient-to-b from-zinc-600 to-zinc-800 text-amber-100 shadow-black/40',
            sending && 'cursor-wait border-emerald-300/30 bg-emerald-900/60 text-emerald-200',
            opened && 'scale-105 border-emerald-200 bg-emerald-300 text-black shadow-emerald-300/50',
            warn && 'border-amber-300/40 bg-gradient-to-b from-amber-400 to-amber-600 text-black shadow-amber-500/20',
          )}
        >
          {sending ? (
            <span className={cn('animate-spin rounded-full border-4 border-emerald-200/20 border-t-emerald-200', compact ? 'h-9 w-9' : 'h-14 w-14')} aria-hidden />
          ) : opened ? (
            <CircleCheck className={compact ? 'h-10 w-10' : 'h-16 w-16'} aria-hidden />
          ) : warn ? (
            <TriangleAlert className={compact ? 'h-10 w-10' : 'h-16 w-16'} aria-hidden />
          ) : (
            <DoorOpen className={compact ? 'h-10 w-10' : 'h-16 w-16'} aria-hidden />
          )}
          <span>{sending ? 'Sending…' : opened ? 'Opened!' : warn ? 'Try again' : compact ? 'TEST OPEN' : 'OPEN GATE'}</span>
        </button>
      </div>

      <p
        role="status"
        aria-live="assertive"
        className={cn(
          'min-h-12 max-w-xs text-center text-sm',
          warn || (phase.kind === 'idle' && offline) ? 'text-amber-300' : opened ? 'text-emerald-300' : 'text-white/50',
        )}
      >
        {phase.kind === 'idle' && (offline ? 'Controller offline — tap to try anyway' : 'Tap to open. The gate closes by itself.')}
        {sending && 'Sending command…'}
        {opened && 'Gate Opened!'}
        {phase.kind === 'timeout' && TIMEOUT_MESSAGE}
        {phase.kind === 'error' && phase.message}
      </p>
    </div>
  );
}
