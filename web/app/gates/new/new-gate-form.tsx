'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { createGateAction } from '@/app/actions/gates';
import { cn } from '@/lib/utils';
import { Alert, Field, inputClass, primaryButtonClass, SimBadge, Spinner } from '@/app/_components/ui';

/** Name only. The ESP32 is paired later with a 6-digit code from the gate settings. */
export function NewGateForm({ devMode = false }: { devMode?: boolean }) {
  const [name, setName] = useState('');
  const [simulated, setSimulated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      // On success the action redirects to the new gate's dashboard.
      const res = await createGateAction(name, devMode && simulated);
      if (!res.ok) setError(res.error);
    });
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      {error && <Alert kind="error">{error}</Alert>}
      <Field label="Gate name" htmlFor="name" hint="For example: Home gate, Parking, Office.">
        <input
          id="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          minLength={2}
          maxLength={60}
          autoFocus
          className={inputClass}
          dir="auto"
        />
      </Field>
      {devMode && (
        <label
          className={cn(
            'flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 transition',
            simulated ? 'border-fuchsia-400 bg-fuchsia-400/10' : 'border-white/10 bg-white/5',
          )}
        >
          <input type="checkbox" checked={simulated} onChange={(e) => setSimulated(e.target.checked)} className="h-5 w-5 accent-fuchsia-500" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 font-semibold">
              Create Simulated Gate <SimBadge />
            </span>
            <span className="block text-xs text-white/50">Virtual ESP32: pair it with <code className="font-mono text-fuchsia-200">node scripts/esp32-sim.mjs --fresh</code></span>
          </span>
        </label>
      )}
      <button type="submit" disabled={pending || name.trim().length < 2} className={primaryButtonClass}>
        {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Create gate'}
      </button>
      <p className="text-center text-xs text-white/40">
        Next, pair your ESP32 from the gate settings with a 6-digit code. No secrets to copy.
      </p>
    </form>
  );
}
