import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { cn } from './cn';

export const controlClasses =
  'block w-full rounded-lg border border-border bg-surface px-3 text-[15px] text-foreground shadow-xs ' +
  'placeholder:text-muted transition-colors ' +
  'focus:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/30 ' +
  'aria-invalid:border-danger aria-invalid:focus-visible:ring-danger/30 ' +
  'disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-muted';

export interface FieldProps {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  /** Already-translated error message(s). */
  errors?: string[];
  required?: boolean;
  optionalLabel?: string;
  children: (aria: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true }) => ReactNode;
  className?: string;
}

/** Label + control + hint + error, wired with aria-describedby / aria-invalid. */
export function Field({ id, label, hint, errors, required, optionalLabel, children, className }: FieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = errors?.length ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={id} className="flex items-baseline justify-between gap-2 text-sm font-medium text-foreground">
        <span>{label}</span>
        {!required && optionalLabel ? <span className="text-xs font-normal text-muted">{optionalLabel}</span> : null}
      </label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': errorId ? true : undefined })}
      {errorId ? (
        <p id={errorId} className="text-sm text-danger">
          {errors!.join(' ')}
        </p>
      ) : null}
      {hintId ? (
        <p id={hintId} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

type TextFieldProps = Omit<FieldProps, 'children'> & Omit<InputHTMLAttributes<HTMLInputElement>, 'id'>;

export function TextField({ id, label, hint, errors, required, optionalLabel, className, ...input }: TextFieldProps) {
  return (
    <Field id={id} label={label} hint={hint} errors={errors} required={required} optionalLabel={optionalLabel} className={className}>
      {(aria) => <input name={id} required={required} className={cn(controlClasses, 'h-11')} {...aria} {...input} />}
    </Field>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}
export interface SelectGroup {
  label: string;
  options: SelectOption[];
}

type SelectFieldProps = Omit<FieldProps, 'children'> &
  Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id'> & {
    options?: SelectOption[];
    groups?: SelectGroup[];
    placeholder?: string;
  };

/** Native <select>: best accessibility and the platform picker on phones. */
export function SelectField({
  id,
  label,
  hint,
  errors,
  required,
  optionalLabel,
  className,
  options,
  groups,
  placeholder,
  ...select
}: SelectFieldProps) {
  return (
    <Field id={id} label={label} hint={hint} errors={errors} required={required} optionalLabel={optionalLabel} className={className}>
      {(aria) => (
        <div className="relative">
          <select
            name={id}
            required={required}
            className={cn(controlClasses, 'h-11 min-w-0 appearance-none truncate pr-9')}
            {...aria}
            {...select}
          >
            {placeholder ? (
              <option value="" disabled>
                {placeholder}
              </option>
            ) : null}
            {options?.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
            {groups?.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.options.map((o) => (
                  <option key={o.value} value={o.value} disabled={o.disabled}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <svg
            viewBox="0 0 24 24"
            className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </div>
      )}
    </Field>
  );
}

type TextAreaFieldProps = Omit<FieldProps, 'children'> & Omit<import('react').TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'>;

export function TextAreaField({ id, label, hint, errors, required, optionalLabel, className, ...textarea }: TextAreaFieldProps) {
  return (
    <Field id={id} label={label} hint={hint} errors={errors} required={required} optionalLabel={optionalLabel} className={className}>
      {(aria) => <textarea name={id} required={required} rows={3} className={cn(controlClasses, 'py-2.5')} {...aria} {...textarea} />}
    </Field>
  );
}
