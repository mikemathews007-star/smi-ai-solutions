'use client';

import { Alert } from '@/components/ui/alert';
import { CardBody, CardFooter } from '@/components/ui/card';
import { FormStatus, errorsFor } from '@/components/ui/form-status';
import { PasswordField } from '@/components/ui/password-field';
import { SubmitButton } from '@/components/ui/submit-button';
import type { Messages } from '@/lib/i18n';
import type { FormOptions } from '@/lib/options';
import { useForm } from '@/components/ui/use-form';
import type { FormState } from '@/lib/validation';
import { type Bind, BusinessFields, MarketsFields, ProfileFields } from './sections';

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

/** Uncontrolled binding: echoed values after a failed submit, else the saved value. */
function uncontrolled(state: FormState, initial: Record<string, string>): Bind {
  return (name) => {
    const echoed = state.values?.[name];
    return { defaultValue: typeof echoed === 'string' ? echoed : initial[name] };
  };
}

const echoedList = (state: FormState, key: string, fallback: string[]) => {
  const v = state.values?.[key];
  return Array.isArray(v) ? v.map(String) : fallback;
};
const echoedText = (state: FormState, key: string, fallback: string | undefined) => {
  const v = state.values?.[key];
  return typeof v === 'string' ? v : fallback;
};

export function ProfileForm({ action, m, options, initial }: { action: Action; m: Messages; options: FormOptions; initial: Record<string, string> }) {
  const { state, pending, formProps } = useForm(action);
  return (
    <form {...formProps}>
      <CardBody className="space-y-4">
        <FormStatus state={state} messages={m} />
        <ProfileFields m={m} options={options} errors={state.fieldErrors} bind={uncontrolled(state, initial)} displayName={echoedText(state, 'displayName', initial.displayName)} />
      </CardBody>
      <CardFooter>
        <SubmitButton pending={pending} pendingLabel={m.common.loading}>{m.common.save}</SubmitButton>
      </CardFooter>
    </form>
  );
}

export function PasswordForm({ action, m }: { action: Action; m: Messages }) {
  const { state, pending, formProps } = useForm(action);
  const e = state.fieldErrors;
  const common = { showLabel: m.common.showPassword, hideLabel: m.common.hidePassword };
  return (
    <form {...formProps}>
      <CardBody className="space-y-4">
        <FormStatus state={state} messages={m} />
        <PasswordField id="currentPassword" label={m.auth.currentPassword} autoComplete="current-password" required errors={errorsFor(e, 'currentPassword', m)} {...common} />
        <div className="grid gap-4 sm:grid-cols-2">
          <PasswordField id="password" label={m.auth.newPassword} hint={m.auth.passwordHint} autoComplete="new-password" required errors={errorsFor(e, 'password', m)} {...common} />
          <PasswordField id="confirmPassword" label={m.auth.confirmPassword} autoComplete="new-password" required errors={errorsFor(e, 'confirmPassword', m)} {...common} />
        </div>
      </CardBody>
      <CardFooter>
        <SubmitButton pending={pending} pendingLabel={m.common.loading}>{m.auth.updatePassword}</SubmitButton>
      </CardFooter>
    </form>
  );
}

export function BusinessForm({
  action,
  m,
  options,
  initial,
  businessId,
  readOnly,
  submitLabel,
  withMarkets,
}: {
  action: Action;
  m: Messages;
  options: FormOptions;
  initial: Record<string, string>;
  businessId?: string;
  readOnly?: boolean;
  submitLabel?: string;
  withMarkets?: { sourcing: string[]; marketplaces: string[] };
}) {
  const { state, pending, formProps } = useForm(action);
  return (
    <form {...formProps}>
      {businessId ? <input type="hidden" name="businessId" value={businessId} /> : null}
      <CardBody className="space-y-4">
        {readOnly ? <Alert tone="info">{m.settings.readOnlyNotice}</Alert> : null}
        <FormStatus state={state} messages={m} />
        <BusinessFields
          m={m}
          options={options}
          errors={state.fieldErrors}
          bind={uncontrolled(state, initial)}
          disabled={readOnly}
          businessName={echoedText(state, 'businessName', initial.businessName)}
          kind={echoedText(state, 'kind', initial.kind)}
        />
        {withMarkets ? (
          <div className="border-t border-border pt-5">
            <MarketsFields
              m={m}
              options={options}
              errors={state.fieldErrors}
              sourcing={echoedList(state, 'sourcingCountries', withMarkets.sourcing)}
              marketplaces={echoedList(state, 'marketplaces', withMarkets.marketplaces)}
            />
          </div>
        ) : null}
      </CardBody>
      {readOnly ? null : (
        <CardFooter>
          <SubmitButton pending={pending} pendingLabel={m.common.loading}>{submitLabel ?? m.common.save}</SubmitButton>
        </CardFooter>
      )}
    </form>
  );
}

export function MarketsForm({
  action,
  m,
  options,
  sourcing,
  marketplaces,
  businessId,
  readOnly,
}: {
  action: Action;
  m: Messages;
  options: FormOptions;
  sourcing: string[];
  marketplaces: string[];
  businessId: string;
  readOnly?: boolean;
}) {
  const { state, pending, formProps } = useForm(action);
  return (
    <form {...formProps}>
      <input type="hidden" name="businessId" value={businessId} />
      <CardBody className="space-y-4">
        {readOnly ? <Alert tone="info">{m.settings.readOnlyNotice}</Alert> : null}
        <FormStatus state={state} messages={m} />
        <MarketsFields
          m={m}
          options={options}
          errors={state.fieldErrors}
          disabled={readOnly}
          sourcing={echoedList(state, 'sourcingCountries', sourcing)}
          marketplaces={echoedList(state, 'marketplaces', marketplaces)}
        />
      </CardBody>
      {readOnly ? null : (
        <CardFooter>
          <SubmitButton pending={pending} pendingLabel={m.common.loading}>{m.common.save}</SubmitButton>
        </CardFooter>
      )}
    </form>
  );
}
