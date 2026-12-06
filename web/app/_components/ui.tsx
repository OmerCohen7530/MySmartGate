import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { cn } from '@/lib/utils';

/* Shared styling primitives. Large touch targets (min 48px) for one-handed use. */

export const inputClass =
  'block w-full min-h-12 rounded-xl border border-white/10 bg-white/5 px-4 text-base text-white ' +
  'placeholder:text-white/35 outline-none transition focus:border-emerald-400/70 focus:bg-white/[0.07] ' +
  'focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-50';

export const primaryButtonClass =
  'inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 ' +
  'text-base font-semibold text-black transition active:scale-[0.98] hover:bg-emerald-400 ' +
  'disabled:cursor-not-allowed disabled:opacity-50';

export const secondaryButtonClass =
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/5 ' +
  'px-4 text-base font-medium text-white transition active:scale-[0.98] hover:bg-white/10 disabled:opacity-50';

export const iconButtonClass =
  'inline-flex h-12 w-12 items-center justify-center rounded-xl border border-white/10 bg-white/5 ' +
  'text-white/80 transition hover:bg-white/10 active:scale-95';

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-2xl border border-white/10 bg-white/[0.03] p-5', className)}>
      {children}
    </section>
  );
}

export function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-white/70">
        {label}
      </label>
      {children}
      {hint && <p className="text-xs text-white/40">{hint}</p>}
    </div>
  );
}

export function Alert({ kind, children }: { kind: 'error' | 'success'; children: ReactNode }) {
  const Icon = kind === 'error' ? CircleAlert : CircleCheck;
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-xl border px-4 py-3 text-sm',
        kind === 'error' ? 'border-red-500/30 bg-red-500/10 text-red-200' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

export function RoleBadge({ role }: { role: 'owner' | 'admin' | 'member' }) {
  const styles = {
    owner: 'bg-amber-400/15 text-amber-300 border-amber-400/30',
    admin: 'bg-sky-400/15 text-sky-300 border-sky-400/30',
    member: 'bg-white/5 text-white/60 border-white/10',
  } as const;
  return (
    <span className={cn('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize', styles[role])}>
      {role}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cn('inline-block h-5 w-5 animate-spin rounded-full border-2 border-white/20 border-t-white/80', className)} aria-hidden />;
}

export function PageLoading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex flex-1 items-center justify-center gap-3 py-24 text-white/50" role="status">
      <Spinner />
      <span>{label}</span>
    </div>
  );
}

export function BrandMark() {
  return (
    <div className="flex items-center gap-2.5">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/icon-192.png" alt="" width={32} height={32} className="h-8 w-8 rounded-lg" />
      <span className="text-lg font-semibold tracking-tight">MySmartGate</span>
    </div>
  );
}

/** Marks a simulated gate (Developer Mode, virtual ESP32). */
export function SimBadge({ className }: { className?: string }) {
  return (
    <span
      title="Simulated gate (virtual ESP32)"
      className={cn(
        'inline-flex items-center rounded-md border border-fuchsia-400/40 bg-fuchsia-400/10 px-1.5 py-px font-mono text-[10px] font-bold tracking-wider text-fuchsia-300',
        className,
      )}
    >
      SIM
    </span>
  );
}
