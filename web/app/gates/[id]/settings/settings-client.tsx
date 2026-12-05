'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Link2, MessageCircle, Trash2, UserPlus } from 'lucide-react';
import { addMemberByPhoneAction, createInviteLinkAction, removeMemberAction } from '@/app/actions/gates';
import { Alert, Card, Field, inputClass, primaryButtonClass, secondaryButtonClass, Spinner } from '@/app/_components/ui';
import { CopyButton } from '@/app/_components/copy-button';
import { cn, formatTimeUntil, type GateRole } from '@/lib/utils';

type AssignableRole = Exclude<GateRole, 'owner'>;

function RolePicker({ value, onChange, name }: { value: AssignableRole; onChange: (r: AssignableRole) => void; name: string }) {
  return (
    <div role="radiogroup" aria-label="Role" className="grid grid-cols-2 gap-2">
      {(['member', 'admin'] as const).map((r) => (
        <label
          key={r}
          className={cn(
            'flex min-h-12 cursor-pointer flex-col justify-center rounded-xl border px-3 py-2 text-sm transition',
            value === r ? 'border-emerald-400 bg-emerald-400/10 text-white' : 'border-white/10 bg-white/5 text-white/60',
          )}
        >
          <input type="radio" name={name} value={r} checked={value === r} onChange={() => onChange(r)} className="sr-only" />
          <span className="font-semibold capitalize">{r}</span>
          <span className="text-xs text-white/50">{r === 'member' ? 'Can open the gate' : 'Can also manage members'}</span>
        </label>
      ))}
    </div>
  );
}

export function InviteLinkGenerator({ gateId, gateName }: { gateId: string; gateName: string }) {
  const [role, setRole] = useState<AssignableRole>('member');
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const generate = () => {
    setError(null);
    startTransition(async () => {
      const res = await createInviteLinkAction(gateId, role);
      if (!res.ok) return setError(res.error);
      setLink({ url: `${window.location.origin}/invite/${res.token}`, expiresAt: res.expiresAt });
    });
  };

  const whatsappHref = link
    ? `https://wa.me/?text=${encodeURIComponent(`You're invited to open "${gateName}" with MySmartGate: ${link.url}`)}`
    : '#';

  return (
    <Card className="space-y-4">
      <h2 className="flex items-center gap-2 font-semibold">
        <Link2 className="h-5 w-5 text-emerald-400" aria-hidden /> Invite link
      </h2>
      <p className="text-sm text-white/50">Anyone with the link can join for 48 hours. Share it on WhatsApp.</p>
      <RolePicker value={role} onChange={(r) => { setRole(r); setLink(null); }} name="invite-role" />
      {error && <Alert kind="error">{error}</Alert>}

      {link ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-xl border border-white/10 bg-black/40 px-3 py-3 font-mono text-xs text-emerald-200" dir="ltr">
              {link.url}
            </code>
            <CopyButton value={link.url} label="Copy invite link" />
          </div>
          <a href={whatsappHref} target="_blank" rel="noopener noreferrer" className={cn(primaryButtonClass, 'bg-[#25D366] hover:bg-[#1fb857]')}>
            <MessageCircle className="h-5 w-5" aria-hidden /> Share via WhatsApp
          </a>
          <p className="text-center text-xs text-white/40">
            {role === 'admin' ? 'Admin' : 'Member'} invite · expires {formatTimeUntil(link.expiresAt)}
          </p>
        </div>
      ) : (
        <button type="button" onClick={generate} disabled={pending} className={primaryButtonClass}>
          {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Generate invite link'}
        </button>
      )}
    </Card>
  );
}

export function AddMemberForm({ gateId }: { gateId: string }) {
  const router = useRouter();
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<AssignableRole>('member');
  const [result, setResult] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setResult(null);
    startTransition(async () => {
      const res = await addMemberByPhoneAction(gateId, phone, role);
      if (!res.ok) return setResult({ kind: 'error', text: res.error });
      setResult({ kind: 'success', text: `${res.fullName} now has ${role} access.` });
      setPhone('');
      router.refresh();
    });
  };

  return (
    <Card>
      <form onSubmit={submit} className="space-y-4">
        <h2 className="flex items-center gap-2 font-semibold">
          <UserPlus className="h-5 w-5 text-emerald-400" aria-hidden /> Add by phone
        </h2>
        <p className="text-sm text-white/50">For people who already have a MySmartGate account. Also changes an existing member&apos;s role.</p>
        <Field label="Phone number" htmlFor="member-phone">
          <input id="member-phone" type="tel" inputMode="tel" autoComplete="off" placeholder="050-1234567" required
            value={phone} onChange={(e) => setPhone(e.target.value)} className={inputClass} dir="ltr" />
        </Field>
        <RolePicker value={role} onChange={setRole} name="add-role" />
        {result && <Alert kind={result.kind}><span dir="auto">{result.text}</span></Alert>}
        <button type="submit" disabled={pending || !phone.trim()} className={primaryButtonClass}>
          {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Add member'}
        </button>
      </form>
    </Card>
  );
}

export function RemoveMemberButton({ gateId, userId, name }: { gateId: string; userId: string; name: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const remove = () => {
    if (!window.confirm(`Remove ${name} from this gate? They will no longer be able to open it.`)) return;
    startTransition(async () => {
      const res = await removeMemberAction(gateId, userId);
      if (!res.ok) window.alert(res.error);
      router.refresh();
    });
  };

  return (
    <button
      type="button"
      onClick={remove}
      disabled={pending}
      aria-label={`Remove ${name}`}
      className={cn(secondaryButtonClass, 'h-11 w-11 min-h-11 shrink-0 p-0 text-red-300 hover:bg-red-500/10')}
    >
      {pending ? <Spinner className="h-4 w-4" /> : <Trash2 className="h-4 w-4" aria-hidden />}
    </button>
  );
}
