'use client';

import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MenuIcon, XIcon } from '@/components/ui/icons';
import { type NavItem, NavLinks } from './nav';

/** Slide-over navigation drawer for small screens (accessible modal dialog). */
export function MobileNav({
  items,
  labels,
  header,
  footer,
}: {
  items: NavItem[];
  labels: { open: string; close: string; nav: string; soon: string };
  header: ReactNode;
  footer: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
      if (e.key === 'Tab' && panel.current) {
        const focusable = [...panel.current.querySelectorAll<HTMLElement>('a[href], button, select, input')].filter((el) => !el.hasAttribute('disabled'));
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener('keydown', onKey);
      trigger.current?.focus();
    };
  }, [open]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen(true)}
        aria-label={labels.open}
        aria-expanded={open}
        aria-controls="mobile-nav"
        className="-ml-2 inline-flex size-11 items-center justify-center rounded-lg text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <MenuIcon className="size-6" />
      </button>
      {/* Portalled to <body>: the sticky header uses backdrop-filter, which would
          otherwise become the containing block for this fixed-position drawer. */}
      {open ? createPortal(
        <div className="fixed inset-0 z-50 md:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} aria-hidden />
          <div
            id="mobile-nav"
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-label={labels.nav}
            className="absolute inset-y-0 left-0 flex w-[min(20rem,85vw)] flex-col bg-surface shadow-xl pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
          >
            <div className="flex h-14 items-center justify-between border-b border-border px-4">
              {header}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={labels.close}
                className="-mr-2 inline-flex size-11 items-center justify-center rounded-lg hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <XIcon className="size-6" />
              </button>
            </div>
            <nav aria-label={labels.nav} className="flex-1 overflow-y-auto p-3">
              <NavLinks items={items} soonLabel={labels.soon} onNavigate={() => setOpen(false)} />
            </nav>
            <div className="border-t border-border p-3">{footer}</div>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
