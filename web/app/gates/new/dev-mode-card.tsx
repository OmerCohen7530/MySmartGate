'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Code2, Lock } from 'lucide-react';
import { lockDevModeAction, unlockDevModeAction } from '@/app/actions/dev';
import { cn } from '@/lib/utils';
import { Alert, inputClass, primaryButtonClass, Spinner } from '@/app/_components/ui';

/** Developer Mode switch. Turning it on asks for the PIN, which only the server checks. */
export function DevModeCard({ unlocked }: { unlocked: boolean }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const toggle = () => {
    setError(null);
    if (unlocked) {
      startTransition(async () => {
        await lockDevModeAction();
        router.refresh();
      });
    } else {
      setAsking((a) => !a);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const res = await unlockDevModeAction(pin);
      setPin('');
      if (!res.ok) return setError(res.error);
      setAsking(false);
      router.refresh();
    });
  };

  return (
    <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
      <div className="flex items-center gap-3">
        <Code2 className="h-5 w-5 shrink-0 text-fuchsia-300" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Developer Mode</p>
          <p className="text-xs text-white/40">
            {unlocked ? 'Unlocked for 7 days on this device.' : 'Create simulated gates for the virtual ESP32.'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={unlocked || asking}
          aria-label="Developer Mode"
          onClick={toggle}
          disabled={pending}
          className={cn(
            'relative h-8 w-14 shrink-0 rounded-full transition',
            unlocked ? 'bg-fuchsia-500' : asking ? 'bg-fuchsia-500/40' : 'bg-white/15',
          )}
        >
          <span
            className={cn(
              'absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all',
              unlocked || asking ? 'start-7' : 'start-1',
            )}
          />
        </button>
      </div>

      {asking && !unlocked && (
        <form onSubmit={submit} className="mt-4 space-y-3">
          <label htmlFor="dev-pin" className="flex items-center gap-1.5 text-sm text-white/60">
            <Lock className="h-4 w-4" aria-hidden /> Developer PIN
          </label>
          <input
            id="dev-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            pattern="[0-9]*"
            maxLength={12}
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            className={cn(inputClass, 'text-center font-mono text-xl tracking-[0.3em]')}
          />
          {error && <Alert kind="error">{error}</Alert>}
          <button type="submit" disabled={pending || pin.length === 0} className={cn(primaryButtonClass, 'bg-fuchsia-500 hover:bg-fuchsia-400')}>
            {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Unlock'}
          </button>
        </form>
      )}
    </section>
  );
}
