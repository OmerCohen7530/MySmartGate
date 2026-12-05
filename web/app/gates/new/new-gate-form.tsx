'use client';

import { useState, useTransition, type FormEvent } from 'react';
import Link from 'next/link';
import { KeyRound, TriangleAlert } from 'lucide-react';
import { createGateAction } from '@/app/actions/gates';
import { Alert, Card, Field, inputClass, primaryButtonClass, secondaryButtonClass, Spinner } from '@/app/_components/ui';
import { CopyButton } from '@/app/_components/copy-button';

type Created = { gateId: string; deviceSecret: string; name: string };

export function NewGateForm() {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const res = await createGateAction(name);
      if (res.ok) setCreated({ gateId: res.gateId, deviceSecret: res.deviceSecret, name: name.trim() });
      else setError(res.error);
    });
  };

  if (created) return <Credentials {...created} />;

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
    </form>
  );
}

function CredentialRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold uppercase tracking-wider text-white/50">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-xl border border-white/10 bg-black/40 px-3 py-3 font-mono text-sm text-emerald-200" dir="ltr">
          {value}
        </code>
        <CopyButton value={value} label={`Copy ${label}`} />
      </div>
    </div>
  );
}

/** Shown exactly once, right after creation. The secret is never readable again from the app. */
function Credentials({ gateId, deviceSecret, name }: Created) {
  const snippet = `#define GATE_ID       "${gateId}"\n#define DEVICE_SECRET "${deviceSecret}"`;
  return (
    <div className="space-y-5">
      <Alert kind="success">
        <span dir="auto">{name}</span> was created. You are its owner.
      </Alert>

      <Card className="space-y-4 border-amber-400/30">
        <h2 className="flex items-center gap-2 font-semibold">
          <KeyRound className="h-5 w-5 text-amber-300" aria-hidden /> ESP32 credentials
        </h2>
        <p className="flex items-start gap-2 text-sm text-amber-200/90">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          Copy these now. The device secret is shown only once — anyone who has it can open this gate.
        </p>
        <CredentialRow label="GATE_ID" value={gateId} />
        <CredentialRow label="DEVICE_SECRET" value={deviceSecret} />
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-white/50">firmware/include/secrets.h</p>
          <div className="flex items-start gap-2">
            <pre className="min-w-0 flex-1 overflow-x-auto rounded-xl border border-white/10 bg-black/40 p-3 font-mono text-xs text-white/80" dir="ltr">
              {snippet}
            </pre>
            <CopyButton value={snippet} label="Copy secrets.h lines" />
          </div>
        </div>
      </Card>

      <Link href={`/?gate=${gateId}`} className={primaryButtonClass}>
        I saved them — go to my gate
      </Link>
      <Link href={`/gates/${gateId}/settings`} className={`${secondaryButtonClass} w-full`}>
        Invite family members
      </Link>
    </div>
  );
}
