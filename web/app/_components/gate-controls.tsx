'use client';

import Link from 'next/link';
import { Cpu, RadioTower, Wrench } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useGatePresence } from './gate-presence';
import { OpenGateButton } from './open-gate-button';
import { RfLearnButton } from './rf-learn';
import { primaryButtonClass } from './ui';

/**
 * Dashboard state machine for one gate:
 *   1. Never connected (last_seen_at null) → setup card (owner/admin) or "ask the owner" (member).
 *   2. Connected, Presence offline         → OPEN button stays usable but muted ("tap to try anyway");
 *                                            no remote yet → disabled "Learn remote" (owner/admin).
 *   3. Connected, online, no remote         → "Teach the controller your remote" (owner/admin).
 *   4. Connected, online, remote learned    → just the green OPEN GATE button.
 * Online/offline is Presence only (GatePresenceProvider), never last_seen_at.
 */
export function GateControls({
  gateId,
  gateName,
  manager,
  connected,
  rfLearned,
}: {
  gateId: string;
  gateName: string;
  manager: boolean;
  connected: boolean;
  rfLearned: boolean;
}) {
  const presence = useGatePresence();

  if (!connected) {
    return (
      <div className="flex flex-1 items-center justify-center py-8">
        {manager ? (
          <div className="w-full rounded-2xl border border-amber-400/30 bg-amber-400/5 p-5 text-center">
            <Cpu className="mx-auto mb-3 h-10 w-10 text-amber-300" aria-hidden />
            <p className="text-lg font-semibold">Hardware not connected</p>
            <p className="mt-1 text-sm text-white/50">Pair the ESP32 controller and teach it your remote to start opening the gate.</p>
            <Link href={`/gates/${gateId}/setup`} className={cn(primaryButtonClass, 'mt-4')}>
              <Wrench className="h-5 w-5" aria-hidden /> Complete Setup / Pair Controller
            </Link>
          </div>
        ) : (
          <div className="w-full rounded-2xl border border-white/10 bg-white/[0.03] p-5 text-center">
            <Cpu className="mx-auto mb-3 h-10 w-10 text-white/30" aria-hidden />
            <p className="font-semibold">Controller not set up yet</p>
            <p className="mt-1 text-sm text-white/50">Ask the gate owner to finish setup.</p>
          </div>
        )}
      </div>
    );
  }

  const offline = presence === 'offline';
  return (
    <>
      {!rfLearned && manager && presence !== 'checking' && (
        <div className={cn('mt-3 rounded-2xl border p-4', offline ? 'border-white/10 bg-white/[0.03]' : 'border-amber-400/30 bg-amber-400/5')}>
          <p className={cn('flex items-center gap-2 font-semibold', offline ? 'text-white/60' : 'text-amber-200')}>
            <RadioTower className="h-5 w-5" aria-hidden /> Teach the controller your remote
          </p>
          {offline ? (
            <>
              <button type="button" disabled className={cn(primaryButtonClass, 'mt-3')}>
                <RadioTower className="h-5 w-5" aria-hidden /> Learn remote control
              </button>
              <p className="mt-2 text-center text-xs text-white/40">Controller must be online to scan remote</p>
            </>
          ) : (
            <>
              <p className="mt-1 text-sm text-white/50">The controller does not know your gate remote yet. It takes 30 seconds.</p>
              <div className="mt-3">
                <RfLearnButton gateId={gateId} gateName={gateName} label="Learn remote control" />
              </div>
            </>
          )}
        </div>
      )}
      {!rfLearned && !manager && (
        <p className="mt-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-sm text-white/50">
          The controller does not know the gate remote yet. Ask the gate owner or an admin to set it up.
        </p>
      )}
      <div className="flex flex-1 items-center justify-center py-8">
        <OpenGateButton key={gateId} gateId={gateId} gateName={gateName} offline={offline} />
      </div>
    </>
  );
}
