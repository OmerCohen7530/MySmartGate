'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Cpu, Link2, MessageCircle, Pencil, Tag, Trash2, TriangleAlert, Unplug, UserPlus } from 'lucide-react';
import {
  addMemberByPhoneAction,
  cancelPairingCodeAction,
  createInviteLinkAction,
  deleteGateAction,
  generatePairingCodeAction,
  removeMemberAction,
  renameGateAction,
  revokeGuestPassAction,
  setGateNicknameAction,
  unpairControllerAction,
} from '@/app/actions/gates';
import { Countdown } from '@/app/_components/countdown';
import { Alert, Card, Field, inputClass, primaryButtonClass, secondaryButtonClass, Spinner } from '@/app/_components/ui';
import { CopyButton } from '@/app/_components/copy-button';
import { PairingHandoff } from '@/app/_components/pairing-handoff';
import { cn, formatPairingCode, formatTimeUntil, type GateRole } from '@/lib/utils';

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

/**
 * "Pair / Replace ESP32 Device": a 6-digit, 10-minute, single-use code to type into the ESP32's
 * MySmartGate-Setup portal. The code exists only in this component's state: the DB keeps its hash.
 */
export function PairDeviceCard({
  gateId,
  paired,
  statusLabel,
  pendingExpiresAt,
}: {
  gateId: string;
  paired: boolean;
  statusLabel: string;
  pendingExpiresAt: string | null;
}) {
  const router = useRouter();
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const generate = () => {
    if (paired && !code && !window.confirm('Pairing a new device disconnects the current one. Continue?')) return;
    setError(null);
    startTransition(async () => {
      const res = await generatePairingCodeAction(gateId);
      if (!res.ok) return setError(res.error);
      setCode({ code: res.code, expiresAt: res.expiresAt });
    });
  };

  const cancel = () => {
    startTransition(async () => {
      await cancelPairingCodeAction(gateId);
      setCode(null);
      router.refresh();
    });
  };

  return (
    <Card className="space-y-4">
      <h2 className="flex items-center gap-2 font-semibold">
        <Cpu className="h-5 w-5 text-emerald-400" aria-hidden /> {paired ? 'Replace ESP32 device' : 'Pair ESP32 device'}
      </h2>
      <p className="text-sm text-white/50">
        <span className={cn('font-medium', paired ? 'text-white/80' : 'text-amber-300')}>{statusLabel}.</span>{' '}
        Power the ESP32, join the <span className="font-mono text-white/70">MySmartGate-Setup</span> Wi-Fi from your phone
        and enter your home Wi-Fi and this code.
      </p>

      {code ? (
        <div className="space-y-3 text-center">
          <p
            className="rounded-2xl border border-emerald-400/30 bg-emerald-400/5 py-5 font-mono text-4xl font-bold tracking-[0.2em] text-emerald-200"
            dir="ltr"
            aria-label={`Pairing code ${code.code.split('').join(' ')}`}
          >
            {formatPairingCode(code.code)}
          </p>
          <PairingHandoff code={code.code} />
          <p className="text-sm text-white/50">
            Expires in <Countdown until={code.expiresAt} expiredText="0:00 — generate a new one" /> · works once
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={generate} disabled={pending} className={secondaryButtonClass}>
              New code
            </button>
            <button type="button" onClick={cancel} disabled={pending} className={secondaryButtonClass}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          {pendingExpiresAt && (
            <p className="text-xs text-white/40">
              A code created earlier is still valid for <Countdown until={pendingExpiresAt} />. Generating a new one replaces it.
            </p>
          )}
          <button type="button" onClick={generate} disabled={pending} className={primaryButtonClass}>
            {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Generate 6-digit pairing code'}
          </button>
        </>
      )}
      {error && <Alert kind="error">{error}</Alert>}
    </Card>
  );
}

export function RevokeGuestPassButton({ gateId, passId, label }: { gateId: string; passId: string; label: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const revoke = () => {
    if (!window.confirm(`Revoke the guest pass for ${label}? The link stops working right away.`)) return;
    startTransition(async () => {
      const res = await revokeGuestPassAction(gateId, passId);
      if (!res.ok) window.alert(res.error);
      router.refresh();
    });
  };

  return (
    <button
      type="button"
      onClick={revoke}
      disabled={pending}
      className={cn(secondaryButtonClass, 'min-h-10 shrink-0 px-3 text-sm text-red-300 hover:bg-red-500/10')}
    >
      {pending ? <Spinner className="h-4 w-4" /> : 'Revoke'}
    </button>
  );
}

/** "My Gate Nickname": a private name for this gate, shown only to the current user. Any role. */
export function NicknameForm({ gateId, globalName, current }: { gateId: string; globalName: string; current: string | null }) {
  const router = useRouter();
  const [value, setValue] = useState(current ?? '');
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const save = (name: string) => {
    setMsg(null);
    startTransition(async () => {
      const res = await setGateNicknameAction(gateId, name);
      if (!res.ok) return setMsg({ kind: 'error', text: res.error });
      setValue(name.trim());
      setMsg({ kind: 'success', text: name.trim() ? 'Nickname saved.' : 'Nickname cleared.' });
      router.refresh();
    });
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save(value);
  };

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-4">
        <h2 className="flex items-center gap-2 font-semibold">
          <Tag className="h-5 w-5 text-emerald-400" aria-hidden /> My Gate Nickname
        </h2>
        <Field label="Nickname (only you see it)" htmlFor="nickname" hint={`Leave empty to use the gate name: ${globalName}`}>
          <input
            id="nickname"
            dir="auto"
            maxLength={60}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={globalName}
            className={inputClass}
          />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <button type="submit" disabled={pending} className={primaryButtonClass}>
            {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Save'}
          </button>
          <button type="button" disabled={pending || !current} onClick={() => save('')} className={secondaryButtonClass}>
            Clear
          </button>
        </div>
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      </form>
    </Card>
  );
}

/** Global gate name, for every member (owner/admin). */
export function RenameGateForm({ gateId, globalName }: { gateId: string; globalName: string }) {
  const router = useRouter();
  const [value, setValue] = useState(globalName);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    startTransition(async () => {
      const res = await renameGateAction(gateId, value);
      if (!res.ok) return setMsg({ kind: 'error', text: res.error });
      setMsg({ kind: 'success', text: 'Gate renamed for everyone.' });
      router.refresh();
    });
  };

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-4">
        <h2 className="flex items-center gap-2 font-semibold">
          <Pencil className="h-5 w-5 text-emerald-400" aria-hidden /> Global Gate Name
        </h2>
        <Field label="Name every member sees (unless they set a nickname)" htmlFor="gate-name">
          <input
            id="gate-name"
            dir="auto"
            required
            minLength={2}
            maxLength={60}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className={inputClass}
          />
        </Field>
        <button type="submit" disabled={pending || value.trim() === globalName} className={primaryButtonClass}>
          {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Rename gate'}
        </button>
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      </form>
    </Card>
  );
}

/** Forget the paired controller (owner/admin). Members and activity stay. */
export function UnpairControllerButton({ gateId }: { gateId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const unpair = () => {
    if (
      !window.confirm(
        'Unpair the controller?\n\nThe ESP32 is disconnected from this gate and must be paired again to work. ' +
          'The learned remote is cleared. Members, guest passes and activity are kept.',
      )
    )
      return;
    setError(null);
    startTransition(async () => {
      const res = await unpairControllerAction(gateId);
      if (!res.ok) return setError(res.error);
      router.refresh();
    });
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={unpair}
        disabled={pending}
        className={cn(secondaryButtonClass, 'w-full text-red-300 hover:bg-red-500/10')}
      >
        {pending ? <Spinner className="h-4 w-4" /> : <Unplug className="h-4 w-4" aria-hidden />} Unpair Controller
      </button>
      {error && <Alert kind="error">{error}</Alert>}
    </div>
  );
}

/** Danger Zone (owner only): type the exact global name to delete the gate and everything in it. */
export function DeleteGateCard({ gateId, globalName }: { gateId: string; globalName: string }) {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const matches = typed === globalName;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!matches) return;
    setError(null);
    startTransition(async () => {
      // On success the action redirects to "/" and never returns.
      const res = await deleteGateAction(gateId, typed);
      if (res && !res.ok) setError(res.error);
    });
  };

  return (
    <section className="rounded-2xl border border-red-500/40 bg-red-500/5 p-5">
      <form onSubmit={onSubmit} className="space-y-4">
        <h2 className="flex items-center gap-2 font-semibold text-red-300">
          <TriangleAlert className="h-5 w-5" aria-hidden /> Danger Zone
        </h2>
        <p className="text-sm text-white/60">
          Deleting the gate removes it for every member, revokes all invites and guest passes, and erases its activity
          history. This cannot be undone.
        </p>
        <Field label={`Type "${globalName}" to confirm`} htmlFor="delete-confirm">
          <input
            id="delete-confirm"
            dir="auto"
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className={inputClass}
          />
        </Field>
        <button
          type="submit"
          disabled={!matches || pending}
          className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-5 text-base font-semibold text-white transition hover:bg-red-500 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {pending ? <Spinner className="h-4 w-4" /> : <Trash2 className="h-5 w-5" aria-hidden />} Delete Gate
        </button>
        {error && <Alert kind="error">{error}</Alert>}
      </form>
    </section>
  );
}
