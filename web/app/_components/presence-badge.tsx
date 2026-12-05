'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { cn, DEVICE_PRESENCE_KEY, presenceTopic } from '@/lib/utils';

type DeviceState = 'checking' | 'online' | 'offline';

/**
 * Online/offline badge from Supabase Realtime Presence on `gate-presence:<gateId>`.
 * The ESP32 tracks itself under the presence key "device"; this component only listens
 * (it never calls track()), so nothing is written to Postgres.
 */
export function PresenceBadge({ gateId }: { gateId: string }) {
  const [state, setState] = useState<DeviceState>('checking');

  useEffect(() => {
    const supabase = createClient();
    const channel = supabase.channel(presenceTopic(gateId));

    const recompute = () => {
      const present = channel.presenceState()[DEVICE_PRESENCE_KEY];
      setState(present && present.length > 0 ? 'online' : 'offline');
    };

    channel
      .on('presence', { event: 'sync' }, recompute)
      .on('presence', { event: 'join' }, recompute)
      .on('presence', { event: 'leave' }, recompute)
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') setState('offline');
      });

    // If no presence sync ever arrives (e.g. empty channel), settle on offline.
    const settle = setTimeout(() => setState((s) => (s === 'checking' ? 'offline' : s)), 4000);

    return () => {
      clearTimeout(settle);
      supabase.removeChannel(channel);
    };
  }, [gateId]);

  const label = { checking: 'Checking…', online: 'Online', offline: 'Offline' }[state];

  return (
    <span
      role="status"
      aria-live="polite"
      className={cn(
        'inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm font-medium',
        state === 'online' && 'border-emerald-400/40 bg-emerald-400/10 text-emerald-300',
        state === 'offline' && 'border-red-400/30 bg-red-400/10 text-red-300',
        state === 'checking' && 'border-white/10 bg-white/5 text-white/50',
      )}
    >
      <span className="relative flex h-2.5 w-2.5">
        {state === 'online' && <span className="animate-gate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400" />}
        <span
          className={cn(
            'relative inline-flex h-2.5 w-2.5 rounded-full',
            state === 'online' ? 'bg-emerald-400' : state === 'offline' ? 'bg-red-400' : 'bg-white/40',
          )}
        />
      </span>
      {label}
    </span>
  );
}
