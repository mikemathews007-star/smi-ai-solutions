'use client';

import Link from 'next/link';
import { TextField } from '@/components/ui/field';
import { errorsFor, FormStatus, valueOf } from '@/components/ui/form-status';
import { PasswordField } from '@/components/ui/password-field';
import { SubmitButton } from '@/components/ui/submit-button';
import type { Messages } from '@/lib/i18n';
import { useForm } from '@/components/ui/use-form';
import type { FormState } from '@/lib/validation';

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

export function LoginForm({ action, m, next }: { action: Action; m: Messages; next?: string }) {
  const { state, pending, formProps } = useForm(action);
  const e = state.fieldErrors;
  return (
    <form {...formProps} className="space-y-4">
      <FormStatus state={state} messages={m} />
      {state.message === 'auth.emailNotConfirmed' ? (
        <p className="text-sm">
          <Link href="/signup/check-email">{m.auth.resendConfirmation}</Link>
        </p>
      ) : null}
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <TextField
        id="email"
        type="email"
        label={m.auth.email}
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        required
        defaultValue={valueOf(state, 'email')}
        errors={errorsFor(e, 'email', m)}
      />
      <div className="space-y-2">
        <PasswordField
          id="password"
          label={m.auth.password}
          autoComplete="current-password"
          required
          errors={errorsFor(e, 'password', m)}
          showLabel={m.common.showPassword}
          hideLabel={m.common.hidePassword}
        />
        <p className="text-right text-sm">
          <Link href="/forgot-password">{m.auth.forgotPassword}</Link>
        </p>
      </div>
      <SubmitButton pending={pending} block size="lg" pendingLabel={m.common.loading}>
        {m.auth.signIn}
      </SubmitButton>
    </form>
  );
}

export function SignupForm({ action, m }: { action: Action; m: Messages }) {
  const { state, pending, formProps } = useForm(action);
  const e = state.fieldErrors;
  return (
    <form {...formProps} className="space-y-4">
      <FormStatus state={state} messages={m} />
      <TextField
        id="email"
        type="email"
        label={m.auth.email}
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        required
        defaultValue={valueOf(state, 'email')}
        errors={errorsFor(e, 'email', m)}
      />
      <PasswordField
        id="password"
        label={m.auth.password}
        hint={m.auth.passwordHint}
        autoComplete="new-password"
        required
        minLength={8}
        errors={errorsFor(e, 'password', m)}
        showLabel={m.common.showPassword}
        hideLabel={m.common.hidePassword}
      />
      <PasswordField
        id="confirmPassword"
        label={m.auth.confirmPassword}
        autoComplete="new-password"
        required
        errors={errorsFor(e, 'confirmPassword', m)}
        showLabel={m.common.showPassword}
        hideLabel={m.common.hidePassword}
      />
      <SubmitButton pending={pending} block size="lg" pendingLabel={m.common.loading}>
        {m.auth.signUp}
      </SubmitButton>
    </form>
  );
}

/** Single email field form (resend confirmation, request reset). */
export function EmailForm({ action, m, submitLabel }: { action: Action; m: Messages; submitLabel: string }) {
  const { state, pending, formProps } = useForm(action);
  return (
    <form {...formProps} className="space-y-4">
      <FormStatus state={state} messages={m} />
      <TextField
        id="email"
        type="email"
        label={m.auth.email}
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        required
        defaultValue={valueOf(state, 'email')}
        errors={errorsFor(state.fieldErrors, 'email', m)}
      />
      <SubmitButton pending={pending} block size="lg" pendingLabel={m.common.loading}>
        {submitLabel}
      </SubmitButton>
    </form>
  );
}

export function NewPasswordForm({ action, m }: { action: Action; m: Messages }) {
  const { state, pending, formProps } = useForm(action);
  const e = state.fieldErrors;
  return (
    <form {...formProps} className="space-y-4">
      <FormStatus state={state} messages={m} />
      <PasswordField
        id="password"
        label={m.auth.newPassword}
        hint={m.auth.passwordHint}
        autoComplete="new-password"
        required
        minLength={8}
        errors={errorsFor(e, 'password', m)}
        showLabel={m.common.showPassword}
        hideLabel={m.common.hidePassword}
      />
      <PasswordField
        id="confirmPassword"
        label={m.auth.confirmPassword}
        autoComplete="new-password"
        required
        errors={errorsFor(e, 'confirmPassword', m)}
        showLabel={m.common.showPassword}
        hideLabel={m.common.hidePassword}
      />
      <SubmitButton pending={pending} block size="lg" pendingLabel={m.common.loading}>
        {m.auth.updatePassword}
      </SubmitButton>
    </form>
  );
}
