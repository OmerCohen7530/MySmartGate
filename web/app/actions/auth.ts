'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { redeemInvite } from '@/lib/gates';
import { isValidInviteToken, normalizePhone, PhoneFormatError } from '@/lib/utils';

export type AuthFormState = {
  error?: string;
  /** Shown instead of a redirect, e.g. "check your email". */
  message?: string;
  /** Echo of the submitted values so the form keeps them after an error. */
  values?: { email?: string; full_name?: string; phone?: string };
};

const field = (fd: FormData, name: string) => String(fd.get(name) ?? '').trim();

async function siteOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return `${proto}://${host}`;
}

/** Where to go after a successful sign-in / sign-up, redeeming the invite first if there is one. */
async function postAuthDestination(userId: string, inviteToken: string | null): Promise<string> {
  if (!inviteToken) return '/';
  const res = await redeemInvite(userId, inviteToken);
  // On failure, the invite page explains what is wrong with the link.
  return res.ok ? `/?gate=${res.gateId}` : `/invite/${inviteToken}`;
}

export async function signUpAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const email = field(formData, 'email').toLowerCase();
  const password = String(formData.get('password') ?? '');
  const fullName = field(formData, 'full_name');
  const rawPhone = field(formData, 'phone');
  const inviteRaw = field(formData, 'invite');
  const invite = isValidInviteToken(inviteRaw) ? inviteRaw : null;
  const values = { email, full_name: fullName, phone: rawPhone };

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Enter a valid email address.', values };
  if (password.length < 8) return { error: 'Password must be at least 8 characters.', values };
  if (fullName.length < 2 || fullName.length > 80) return { error: 'Enter your full name.', values };

  let phone: string;
  try {
    phone = normalizePhone(rawPhone);
  } catch (e) {
    return { error: e instanceof PhoneFormatError ? e.message : 'Invalid phone number.', values };
  }

  const admin = createAdminClient();

  // Profiles are not readable across users under RLS, so uniqueness is checked with the admin client.
  const { data: phoneTaken, error: lookupError } = await admin
    .from('profiles')
    .select('id')
    .eq('phone', phone)
    .maybeSingle();
  if (lookupError) return { error: 'Something went wrong. Please try again.', values };
  if (phoneTaken) return { error: 'This phone number is already registered.', values };

  const supabase = await createClient();
  const next = invite ? `/invite/${invite}` : '/';
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { full_name: fullName, phone },
      emailRedirectTo: `${await siteOrigin()}/auth/callback?next=${encodeURIComponent(next)}`,
    },
  });
  if (error) return { error: error.message, values };

  const user = data.user;
  // With email confirmation on, Supabase hides "already registered" by returning a user with no identities.
  if (!user || (user.identities && user.identities.length === 0)) {
    return { error: 'An account with this email already exists. Sign in instead.', values };
  }

  const { error: profileError } = await admin
    .from('profiles')
    .upsert({ id: user.id, email, full_name: fullName, phone }, { onConflict: 'id' });
  if (profileError) {
    // Roll back the auth user so the person can retry with corrected details.
    await admin.auth.admin.deleteUser(user.id);
    if (data.session) await supabase.auth.signOut();
    const duplicate = profileError.code === '23505';
    return {
      error: duplicate ? 'This phone number or email is already registered.' : 'Could not create your profile. Please try again.',
      values,
    };
  }

  if (!data.session) {
    return {
      message: 'Account created. Check your email and tap the confirmation link to finish signing in.',
      values,
    };
  }

  redirect(await postAuthDestination(user.id, invite));
}

export async function signInAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const email = field(formData, 'email').toLowerCase();
  const password = String(formData.get('password') ?? '');
  const inviteRaw = field(formData, 'invite');
  const invite = isValidInviteToken(inviteRaw) ? inviteRaw : null;

  if (!email || !password) return { error: 'Enter your email and password.', values: { email } };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    const unconfirmed = error?.code === 'email_not_confirmed';
    return {
      error: unconfirmed ? 'Confirm your email first — check your inbox.' : 'Wrong email or password.',
      values: { email },
    };
  }

  redirect(await postAuthDestination(data.user.id, invite));
}

export async function signOutAction(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect('/login');
}
