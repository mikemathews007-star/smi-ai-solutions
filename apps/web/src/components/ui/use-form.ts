'use client';

import { type FormEvent, startTransition, useActionState, useEffect, useRef } from 'react';
import { normalizeDecimal } from '@/lib/decimal-input';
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
    const raw = new FormData(e.currentTarget, submitter);
    // Decimal fields: accept the page language's notation (e.g. de-DE "19,98").
    const lang = document.documentElement.lang || 'en-US';
    const decimals = new Set(Array.from(e.currentTarget.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')).map((i) => i.name));
    const data = new FormData();
    for (const [k, v] of raw.entries()) data.append(k, typeof v === 'string' && decimals.has(k) ? normalizeDecimal(v, lang) : v);
    startTransition(() => formAction(data));
  };
  return { state, pending, formProps: { ref, action: formAction, onSubmit, noValidate: true } };
}
