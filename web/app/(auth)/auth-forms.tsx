'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { useSearchParams } from 'next/navigation';
import { signInAction, signUpAction, type AuthFormState } from '@/app/actions/auth';
import { Alert, Field, inputClass, primaryButtonClass, Spinner } from '@/app/_components/ui';
import { isValidInviteToken } from '@/lib/utils';

function useInvite() {
  const raw = useSearchParams().get('invite');
  return isValidInviteToken(raw) ? raw : null;
}

/** Link to the other auth page that keeps ?invite=<token>. */
function withInvite(path: string, invite: string | null) {
  return invite ? `${path}?invite=${encodeURIComponent(invite)}` : path;
}

function InviteNotice({ invite }: { invite: string | null }) {
  if (!invite) return null;
  return (
    <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
      You were invited to a gate. Sign in or create an account and you&apos;ll join it right away.
    </p>
  );
}

export function LoginForm() {
  const invite = useInvite();
  const confirmError = useSearchParams().get('error') === 'confirm';
  const [state, action, pending] = useActionState<AuthFormState, FormData>(signInAction, {});

  return (
    <form action={action} className="space-y-4">
      <InviteNotice invite={invite} />
      {confirmError && !state.error && <Alert kind="error">The confirmation link is invalid or expired. Sign in to get a new one.</Alert>}
      {state.error && <Alert kind="error">{state.error}</Alert>}
      <input type="hidden" name="invite" value={invite ?? ''} />

      <Field label="Email" htmlFor="email">
        <input id="email" name="email" type="email" autoComplete="email" inputMode="email" required
          defaultValue={state.values?.email} className={inputClass} dir="ltr" />
      </Field>
      <Field label="Password" htmlFor="password">
        <input id="password" name="password" type="password" autoComplete="current-password" required className={inputClass} dir="ltr" />
      </Field>

      <button type="submit" disabled={pending} className={primaryButtonClass}>
        {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Sign in'}
      </button>

      <p className="text-center text-sm text-white/50">
        No account?{' '}
        <Link href={withInvite('/register', invite)} className="font-medium text-emerald-400 hover:underline">
          Create one
        </Link>
      </p>
    </form>
  );
}

export function RegisterForm() {
  const invite = useInvite();
  const [state, action, pending] = useActionState<AuthFormState, FormData>(signUpAction, {});

  if (state.message) {
    return (
      <div className="space-y-4">
        <Alert kind="success">{state.message}</Alert>
        <Link href={withInvite('/login', invite)} className={primaryButtonClass}>
          Go to sign in
        </Link>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-4">
      <InviteNotice invite={invite} />
      {state.error && <Alert kind="error">{state.error}</Alert>}
      <input type="hidden" name="invite" value={invite ?? ''} />

      <Field label="Full name" htmlFor="full_name">
        <input id="full_name" name="full_name" autoComplete="name" required minLength={2} maxLength={80}
          defaultValue={state.values?.full_name} className={inputClass} dir="auto" />
      </Field>
      <Field label="Phone" htmlFor="phone" hint="Israeli (050-1234567) or international (+44…). Used so gate admins can add you.">
        <input id="phone" name="phone" type="tel" autoComplete="tel" inputMode="tel" required
          placeholder="050-1234567" defaultValue={state.values?.phone} className={inputClass} dir="ltr" />
      </Field>
      <Field label="Email" htmlFor="email">
        <input id="email" name="email" type="email" autoComplete="email" inputMode="email" required
          defaultValue={state.values?.email} className={inputClass} dir="ltr" />
      </Field>
      <Field label="Password" htmlFor="password" hint="At least 8 characters.">
        <input id="password" name="password" type="password" autoComplete="new-password" required minLength={8}
          className={inputClass} dir="ltr" />
      </Field>

      <button type="submit" disabled={pending} className={primaryButtonClass}>
        {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Create account'}
      </button>

      <p className="text-center text-sm text-white/50">
        Already have an account?{' '}
        <Link href={withInvite('/login', invite)} className="font-medium text-emerald-400 hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}
