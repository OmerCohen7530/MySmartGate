'use client';

import { cn } from '@/lib/utils';
import { useGatePresence } from './gate-presence';

/** Online/offline badge. Must sit inside <GatePresenceProvider gateId=…>. */
export function PresenceBadge() {
  const state = useGatePresence();
  const label = { checking: 'Checking…', online: 'Online', offline: 'Offline' }[state];

  return (
    <span
      role="status"
      aria-live="polite"
      className={cn(
        'inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1 text-sm font-medium',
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
