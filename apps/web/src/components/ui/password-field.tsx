'use client';

import { type InputHTMLAttributes, useState } from 'react';
import { cn } from './cn';
import { Field, type FieldProps, controlClasses } from './field';
import { EyeIcon } from './icons';

type Props = Omit<FieldProps, 'children'> &
  Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type'> & { showLabel: string; hideLabel: string };

export function PasswordField({ id, label, hint, errors, required, className, showLabel, hideLabel, ...input }: Props) {
  const [visible, setVisible] = useState(false);
  return (
    <Field id={id} label={label} hint={hint} errors={errors} required={required} className={className}>
      {(aria) => (
        <div className="relative">
          <input
            name={id}
            type={visible ? 'text' : 'password'}
            required={required}
            className={cn(controlClasses, 'h-11 pr-12')}
            {...aria}
            {...input}
          />
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? hideLabel : showLabel}
            aria-pressed={visible}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <EyeIcon className={cn('size-5', visible && 'text-primary')} />
          </button>
        </div>
      )}
    </Field>
  );
}
