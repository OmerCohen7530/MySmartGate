'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { createGateAction } from '@/app/actions/gates';
import { Alert, Field, inputClass, primaryButtonClass, Spinner } from '@/app/_components/ui';

/** Name only. The ESP32 is paired later with a 6-digit code from the gate settings. */
export function NewGateForm() {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      // On success the action redirects to the new gate's dashboard.
      const res = await createGateAction(name);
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
      <button type="submit" disabled={pending || name.trim().length < 2} className={primaryButtonClass}>
        {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Create gate'}
      </button>
      <p className="text-center text-xs text-white/40">
        Next, pair your ESP32 from the gate settings with a 6-digit code. No secrets to copy.
      </p>
    </form>
  );
}
