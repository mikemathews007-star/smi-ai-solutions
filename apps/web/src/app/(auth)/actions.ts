'use server';

import type { EmailOtpType } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ACTIVE_BUSINESS_COOKIE } from '@/lib/context';
import { safeNextPath } from '@/lib/redirects';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  type FormState,
  fieldErrors,
  forgotPasswordSchema,
  formValues,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
} from '@/lib/validation';

// Auth errors are mapped to a small set of messages. We never reveal whether an
// email address has an account (signup, resend and reset all answer the same way).
function authErrorMessage(err: { code?: string; status?: number } | null): string {
  if (!err) return 'common.unknownError';
  if (err.status === 429 || err.code?.startsWith('over_')) return 'auth.rateLimited';
  if (err.code === 'invalid_credentials') return 'auth.invalidCredentials';
  if (err.code === 'email_not_confirmed') return 'auth.emailNotConfirmed';
  if (err.code === 'weak_password') return 'validation.passwordTooShort';
  return 'common.unknownError';
}

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const raw = formValues(form);
  const parsed = loginSchema.safeParse(raw);
  const values = { email: raw.email };
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { status: 'error', message: authErrorMessage(error), values };

  redirect(safeNextPath(raw.next));
}

export async function signUp(_prev: FormState, form: FormData): Promise<FormState> {
  const raw = formValues(form);
  const parsed = signupSchema.safeParse(raw);
  const values = { email: raw.email };
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signUp({ email: parsed.data.email, password: parsed.data.password });
  // An existing address and a repeated request for the same address (the auth
  // server's per-address email limit) must look exactly like a new sign-up.
  if (error && error.code !== 'user_already_exists' && error.code !== 'over_email_send_rate_limit') {
    return { status: 'error', message: authErrorMessage(error), values };
  }
  redirect('/signup/check-email');
}

export async function resendConfirmation(_prev: FormState, form: FormData): Promise<FormState> {
  const raw = formValues(form);
  const parsed = forgotPasswordSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.resend({ type: 'signup', email: parsed.data.email });
  if (error && (error.status === 429 || error.code?.startsWith('over_'))) {
    return { status: 'error', message: 'auth.rateLimited', values: raw };
  }
  return { status: 'success', message: 'auth.resendSent' };
}

export async function requestPasswordReset(_prev: FormState, form: FormData): Promise<FormState> {
  const raw = formValues(form);
  const parsed = forgotPasswordSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email);
  if (error && (error.status === 429 || error.code?.startsWith('over_'))) {
    return { status: 'error', message: 'auth.rateLimited', values: raw };
  }
  return { status: 'success', message: 'auth.resetSent' };
}

/** Second step of recovery: the user arrives signed in via the emailed link. */
export async function updatePassword(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = resetPasswordSchema.safeParse(formValues(form));
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error) };

  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/forgot-password?expired=1');

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    return {
      status: 'error',
      message: error.code === 'same_password' ? 'validation.passwordUnchanged' : authErrorMessage(error),
    };
  }
  // Anyone else holding a session for this account is signed out.
  await supabase.auth.signOut({ scope: 'others' });
  redirect('/dashboard?notice=password-updated');
}

const OTP_TYPES: EmailOtpType[] = ['email', 'signup', 'recovery', 'email_change'];

/**
 * Verifies an emailed link. Triggered by a button press (POST), not by loading
 * the link, so email security scanners that prefetch links cannot consume it.
 */
export async function verifyEmailLink(form: FormData): Promise<void> {
  const tokenHash = String(form.get('token_hash') ?? '');
  const type = String(form.get('type') ?? '') as EmailOtpType;
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(tokenHash) || !OTP_TYPES.includes(type)) redirect('/login?notice=link-invalid');

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) redirect(type === 'recovery' ? '/forgot-password?expired=1' : '/login?notice=link-invalid');
  redirect(type === 'recovery' ? '/reset-password' : '/dashboard');
}

export async function signOut(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  (await cookies()).delete(ACTIVE_BUSINESS_COOKIE);
  redirect('/login?notice=signed-out');
}
