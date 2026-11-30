'use client';

import { CardBody, CardFooter } from '@/components/ui/card';
import { TextField } from '@/components/ui/field';
import { FormStatus, errorsFor, valueOf } from '@/components/ui/form-status';
import { SubmitButton } from '@/components/ui/submit-button';
import { useForm } from '@/components/ui/use-form';
import type { Messages } from '@/lib/i18n';
import type { FormState } from '@/lib/validation';

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

export function DeleteAccountForm({ action, m, blocked }: { action: Action; m: Messages; blocked: boolean }) {
  const { state, pending, formProps } = useForm(action);
  const k = m.account;
  const understandErrors = errorsFor(state.fieldErrors, 'understand', m);
  return (
    <form {...formProps} aria-label={k.deleteTitle}>
      <CardBody className="space-y-4">
        <FormStatus state={state} messages={m} />
        <TextField id="confirmEmail" type="email" label={k.confirmEmail} hint={k.confirmEmailHint} autoComplete="off" required disabled={blocked} defaultValue={valueOf(state, 'confirmEmail') ?? ''} errors={errorsFor(state.fieldErrors, 'confirmEmail', m)} />
        <label className="flex min-h-11 items-start gap-3 text-sm">
          <input type="checkbox" name="understand" disabled={blocked} className="mt-0.5 size-4 accent-[var(--brand-primary)]" aria-invalid={understandErrors ? true : undefined} />
          <span>{k.understand}</span>
        </label>
        {understandErrors ? <p className="text-sm text-danger">{understandErrors[0]}</p> : null}
      </CardBody>
      <CardFooter>
        <SubmitButton pending={pending} pendingLabel={m.common.loading} variant="danger">{k.deleteAction}</SubmitButton>
      </CardFooter>
    </form>
  );
}
