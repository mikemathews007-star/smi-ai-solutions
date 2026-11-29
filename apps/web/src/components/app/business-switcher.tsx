'use client';

import { useId } from 'react';
import { BuildingIcon } from '@/components/ui/icons';

/** Select that switches the active business. Submits on change; the button covers no-JS. */
export function BusinessSwitcher({
  action,
  businesses,
  activeId,
  label,
  submitLabel,
}: {
  action: (form: FormData) => Promise<void>;
  businesses: Array<{ id: string; name: string }>;
  activeId: string;
  label: string;
  submitLabel: string;
}) {
  // The switcher renders in both the desktop sidebar and the mobile drawer, so ids must be unique.
  const id = useId();
  return (
    <form action={action} className="flex items-center gap-2">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="relative min-w-0 flex-1">
        <BuildingIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
        <select
          id={id}
          name="businessId"
          defaultValue={activeId}
          onChange={(e) => e.currentTarget.form?.requestSubmit()}
          className="h-11 w-full appearance-none truncate rounded-lg border border-border bg-surface pr-8 pl-9 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          {businesses.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <svg viewBox="0 0 24 24" className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
          <path d="m6 9 6 6 6-6" />
        </svg>
      </div>
      <noscript>
        <button type="submit" className="h-11 rounded-lg border border-border px-3 text-sm">
          {submitLabel}
        </button>
      </noscript>
    </form>
  );
}
