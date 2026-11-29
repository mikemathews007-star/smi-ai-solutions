import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * Large tappable checkbox/radio "card" for option lists (account type,
 * countries, marketplaces). Uses a real input, so it works without JavaScript.
 */
export function ChoiceCard({
  type,
  name,
  value,
  label,
  description,
  badge,
  defaultChecked,
  checked,
  onChange,
  disabled,
  describedBy,
}: {
  type: 'checkbox' | 'radio';
  name: string;
  value: string;
  label: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  defaultChecked?: boolean;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  return (
    <label
      className={cn(
        'group flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface p-3 transition-colors',
        'hover:bg-surface-muted has-[:checked]:border-primary has-[:checked]:bg-primary-subtle',
        'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/40',
        disabled && 'cursor-not-allowed opacity-60 hover:bg-surface',
      )}
    >
      <input
        type={type}
        name={name}
        value={value}
        defaultChecked={checked === undefined ? defaultChecked : undefined}
        checked={checked}
        onChange={onChange ? (e) => onChange(e.currentTarget.checked) : undefined}
        disabled={disabled}
        aria-describedby={describedBy}
        className="mt-0.5 size-4 shrink-0 accent-[var(--brand-primary)] focus:outline-none"
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
          {label}
          {badge}
        </span>
        {description ? <span className="mt-0.5 block text-sm text-muted">{description}</span> : null}
      </span>
    </label>
  );
}

/** Fieldset wrapper for a group of ChoiceCards with legend, hint and error. */
export function ChoiceGroup({
  id,
  legend,
  hint,
  errors,
  children,
  columns = 1,
}: {
  id: string;
  legend: ReactNode;
  hint?: ReactNode;
  errors?: string[];
  children: ReactNode;
  columns?: 1 | 2 | 3;
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = errors?.length ? `${id}-error` : undefined;
  return (
    <fieldset
      id={id}
      aria-describedby={[errorId, hintId].filter(Boolean).join(' ') || undefined}
      aria-invalid={errorId ? true : undefined}
      className="space-y-2"
    >
      <legend className="text-sm font-medium text-foreground">{legend}</legend>
      {hintId ? (
        <p id={hintId} className="-mt-1 text-sm text-muted">
          {hint}
        </p>
      ) : null}
      {errorId ? (
        <p id={errorId} className="text-sm text-danger">
          {errors!.join(' ')}
        </p>
      ) : null}
      <div
        className={cn(
          'grid gap-2',
          columns === 2 && 'sm:grid-cols-2',
          columns === 3 && 'sm:grid-cols-2 lg:grid-cols-3',
        )}
      >
        {children}
      </div>
    </fieldset>
  );
}
