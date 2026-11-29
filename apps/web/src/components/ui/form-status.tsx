import { type Messages, translateKey } from '@/lib/i18n';
import type { FieldErrors, FormState } from '@/lib/validation';
import { Alert } from './alert';

/** Form-level message for a FormState returned by a server action. */
export function FormStatus({ state, messages }: { state: FormState; messages: Messages }) {
  if (!state.message) return null;
  return (
    <Alert tone={state.status === 'success' ? 'success' : 'danger'}>{translateKey(messages, state.message)}</Alert>
  );
}

/** Translated errors for one field. */
export function errorsFor(errors: FieldErrors | undefined, key: string, messages: Messages): string[] | undefined {
  return errors?.[key]?.map((k) => translateKey(messages, k));
}

/** Echoed value for a field after a failed submit. */
export function valueOf(state: FormState, key: string): string | undefined {
  const v = state.values?.[key];
  return typeof v === 'string' ? v : undefined;
}
