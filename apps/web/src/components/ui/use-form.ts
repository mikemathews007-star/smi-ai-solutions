'use client';

import { type FormEvent, startTransition, useActionState, useEffect, useRef } from 'react';
import { type FormState, idle } from '@/lib/validation';

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

/**
 * Wires a form to a server action WITHOUT React 19's automatic form reset.
 * The reset makes native <select>s show their first option while app state
 * still holds the user's choice — after a validation error the user could
 * re-submit values they never chose. With JavaScript, we submit manually and
 * keep the DOM as the user left it; without JavaScript, `action` still posts.
 */
export function useForm(action: Action, opts: { resetOnSuccess?: boolean } = {}) {
  const [state, formAction, pending] = useActionState(action, idle);
  const ref = useRef<HTMLFormElement>(null);
  const reset = Boolean(opts.resetOnSuccess);
  // Opt-in, for "add another" forms: clear the fields only after a successful save.
  useEffect(() => {
    if (reset && state.status === 'success') ref.current?.reset();
  }, [state, reset]);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(e.currentTarget, submitter);
    startTransition(() => formAction(data));
  };
  return { state, pending, formProps: { ref, action: formAction, onSubmit, noValidate: true } };
}
