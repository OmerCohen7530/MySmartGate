'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { Check, CircleCheck, Cpu, DoorOpen, Terminal, Wifi } from 'lucide-react';
import { generatePairingCodeAction, getGateSetupStatusAction, type GateSetupStatus } from '@/app/actions/gates';
import { Countdown } from '@/app/_components/countdown';
import { RfLearnButton } from '@/app/_components/rf-learn';
import { Alert, Card, primaryButtonClass, secondaryButtonClass, Spinner } from '@/app/_components/ui';
import { cn, formatPairingCode } from '@/lib/utils';
import { PairingHandoff } from '@/app/_components/pairing-handoff';

const POLL_MS = 2000;
const STEPS = ['Pair controller', 'Learn remote', 'Done'] as const;

/**
 * Three-step onboarding that advances by itself: it polls the gate's state, so the moment the
 * ESP32 (or `node scripts/esp32-sim.mjs`) pairs, step 2 appears; once the remote is learned, step 3.
 */
export function SetupStepper({
  gateId,
  gateName,
  simulated,
  initial,
}: {
  gateId: string;
  gateName: string;
  simulated: boolean;
  initial: GateSetupStatus;
}) {
  const [status, setStatus] = useState(initial);
  const step = !status.paired ? 0 : !status.rfLearned ? 1 : 2;

  useEffect(() => {
    if (step === 2) return;
    let alive = true;
    const t = setInterval(async () => {
      const res = await getGateSetupStatusAction(gateId).catch(() => null);
      if (alive && res?.ok) setStatus(res.status);
    }, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [gateId, step]);

  return (
    <div className="space-y-5">
      <ol className="grid grid-cols-3 gap-2" aria-label="Setup progress">
        {STEPS.map((label, i) => (
          <li key={label} className="space-y-1.5" aria-current={i === step ? 'step' : undefined}>
            <div className={cn('h-1.5 rounded-full transition-colors duration-500', i <= step ? 'bg-emerald-400' : 'bg-white/10')} />
            <p className={cn('flex items-center gap-1 text-xs', i === step ? 'font-semibold text-white' : 'text-white/40')}>
              {i < step && <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden />}
              {label}
            </p>
          </li>
        ))}
      </ol>

      {step === 0 && <PairStep gateId={gateId} simulated={simulated} />}
      {step === 1 && <LearnStep gateId={gateId} gateName={gateName} simulated={simulated} />}
      {step === 2 && <DoneStep gateId={gateId} />}
    </div>
  );
}

function PairStep({ gateId, simulated }: { gateId: string; simulated: boolean }) {
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const generate = () => {
    setError(null);
    startTransition(async () => {
      const res = await generatePairingCodeAction(gateId);
      if (!res.ok) return setError(res.error);
      setCode({ code: res.code, expiresAt: res.expiresAt });
    });
  };

  return (
    <Card className="space-y-4">
      <h2 className="flex items-center gap-2 font-semibold">
        <Cpu className="h-5 w-5 text-emerald-400" aria-hidden /> Awaiting hardware pairing
      </h2>
      {simulated ? (
        <div className="space-y-2 text-sm text-white/60">
          <p>Power on the virtual ESP32 on your computer:</p>
          <pre className="flex items-center gap-2 overflow-x-auto rounded-xl border border-white/10 bg-black/50 px-3 py-2.5 font-mono text-xs text-fuchsia-200" dir="ltr">
            <Terminal className="h-4 w-4 shrink-0" aria-hidden />
            node scripts/esp32-sim.mjs --fresh
          </pre>
          <p>It asks for the pairing code: type the one below.</p>
        </div>
      ) : (
        <ol className="list-decimal space-y-1 ps-5 text-sm text-white/60">
          <li>Power the ESP32 controller.</li>
          <li>
            On your phone, join the <span className="font-mono text-white/80">MySmartGate-Setup</span> Wi-Fi.
          </li>
          <li>In the page that opens, tap your home Wi-Fi, type its password and paste the code below.</li>
        </ol>
      )}

      {code ? (
        <div className="space-y-3 text-center">
          <p
            className="rounded-2xl border border-emerald-400/30 bg-emerald-400/5 py-5 font-mono text-4xl font-bold tracking-[0.2em] text-emerald-200"
            dir="ltr"
            aria-label={`Pairing code ${code.code.split('').join(' ')}`}
          >
            {formatPairingCode(code.code)}
          </p>
          {!simulated && <PairingHandoff code={code.code} />}
          <p className="flex items-center justify-center gap-2 text-sm text-white/60">
            <Spinner className="h-4 w-4" /> Waiting for the controller… code expires in{' '}
            <Countdown until={code.expiresAt} expiredText="0:00" />
          </p>
          <button type="button" onClick={generate} disabled={pending} className={cn(secondaryButtonClass, 'w-full')}>
            New code
          </button>
        </div>
      ) : (
        <button type="button" onClick={generate} disabled={pending} className={primaryButtonClass}>
          {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Generate 6-digit pairing code'}
        </button>
      )}
      {error && <Alert kind="error">{error}</Alert>}
    </Card>
  );
}

function LearnStep({ gateId, gateName, simulated }: { gateId: string; gateName: string; simulated: boolean }) {
  return (
    <Card className="animate-pop-in space-y-4">
      <p className="flex items-center gap-2 text-sm font-medium text-emerald-300">
        <Wifi className="h-4 w-4" aria-hidden /> Controller paired and online
      </p>
      <h2 className="text-lg font-semibold">Learn remote control</h2>
      <p className="text-sm text-white/60">
        {simulated
          ? 'Tap Start Remote Scan. The virtual ESP32 “hears” a remote press after 3 seconds.'
          : 'Stand next to the controller with your gate remote, tap Start Remote Scan, then press the remote’s open button.'}
      </p>
      <RfLearnButton gateId={gateId} gateName={gateName} label="Start Remote Scan" />
    </Card>
  );
}

function DoneStep({ gateId }: { gateId: string }) {
  return (
    <Card className="animate-pop-in space-y-4 text-center">
      <CircleCheck className="mx-auto h-16 w-16 text-emerald-400" aria-hidden />
      <h2 className="text-xl font-bold">Your gate is ready</h2>
      <p className="text-sm text-white/60">The controller is paired and knows your remote.</p>
      <Link href={`/?gate=${gateId}`} className={primaryButtonClass}>
        <DoorOpen className="h-5 w-5" aria-hidden /> Go to OPEN GATE
      </Link>
    </Card>
  );
}
