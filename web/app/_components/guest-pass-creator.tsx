'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { MessageCircle, Ticket } from 'lucide-react';
import { createGuestPassAction } from '@/app/actions/gates';
import { cn, formatDateTime, GUEST_PASS_PRESETS } from '@/lib/utils';
import { CopyButton } from './copy-button';
import { Alert, Field, inputClass, primaryButtonClass, secondaryButtonClass, Spinner } from './ui';

type Created = { url: string; label: string; expiresAt: string };

/** Form for a time-window guest pass + the share card shown once after creation. */
export function GuestPassCreator({ gateId, gateName }: { gateId: string; gateName: string }) {
  const router = useRouter();
  const [label, setLabel] = useState('');
  const [duration, setDuration] = useState<string>('4h');
  const [custom, setCustom] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    // datetime-local is in the phone's own time zone; send it as an absolute instant.
    const value = duration === 'custom' ? (custom ? new Date(custom).toISOString() : '') : duration;
    startTransition(async () => {
      const res = await createGuestPassAction(gateId, label, value);
      if (!res.ok) return setError(res.error);
      setCreated({ url: `${window.location.origin}/guest/${res.token}`, label: res.label, expiresAt: res.expiresAt });
      setLabel('');
      router.refresh();
    });
  };

  if (created) {
    const text = `Here is your pass to open "${gateName}" (valid until ${formatDateTime(created.expiresAt)}): ${created.url}`;
    return (
      <div className="space-y-3">
        <Alert kind="success">
          Guest pass for <span dir="auto">{created.label}</span> is ready. Anyone with this link can open the gate until{' '}
          {formatDateTime(created.expiresAt)}.
        </Alert>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-xl border border-white/10 bg-black/40 px-3 py-3 font-mono text-xs text-emerald-200" dir="ltr">
            {created.url}
          </code>
          <CopyButton value={created.url} label="Copy guest link" />
        </div>
        <a
          href={`https://wa.me/?text=${encodeURIComponent(text)}`}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(primaryButtonClass, 'bg-[#25D366] hover:bg-[#1fb857]')}
        >
          <MessageCircle className="h-5 w-5" aria-hidden /> Share via WhatsApp
        </a>
        <button type="button" onClick={() => setCreated(null)} className={cn(secondaryButtonClass, 'w-full')}>
          Create another pass
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Who is it for?" htmlFor={`guest-label-${gateId}`} hint="Shown in the activity log, e.g. Courier, Technician.">
        <input
          id={`guest-label-${gateId}`}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          required
          maxLength={40}
          placeholder="Courier"
          className={inputClass}
          dir="auto"
        />
      </Field>
      <div role="radiogroup" aria-label="Valid for" className="grid grid-cols-3 gap-2">
        {[...GUEST_PASS_PRESETS.map((p) => ({ id: p.id as string, label: p.label })), { id: 'custom', label: 'Until…' }].map((o) => (
          <label
            key={o.id}
            className={cn(
              'flex min-h-11 cursor-pointer items-center justify-center rounded-xl border px-2 text-sm transition',
              duration === o.id ? 'border-emerald-400 bg-emerald-400/10 text-white' : 'border-white/10 bg-white/5 text-white/60',
            )}
          >
            <input
              type="radio"
              name={`guest-duration-${gateId}`}
              value={o.id}
              checked={duration === o.id}
              onChange={() => setDuration(o.id)}
              className="sr-only"
            />
            {o.label}
          </label>
        ))}
      </div>
      {duration === 'custom' && (
        <Field label="Expires at" htmlFor={`guest-until-${gateId}`} hint="Up to 30 days ahead.">
          <input
            id={`guest-until-${gateId}`}
            type="datetime-local"
            required
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      {error && <Alert kind="error">{error}</Alert>}
      <button type="submit" disabled={pending || !label.trim()} className={primaryButtonClass}>
        {pending ? <Spinner className="border-black/20 border-t-black" /> : (<><Ticket className="h-5 w-5" aria-hidden /> Create guest pass</>)}
      </button>
    </form>
  );
}
