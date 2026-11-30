import Link from 'next/link';
import type { Messages } from '@/lib/i18n';

export function LegalLinks({ m, className = '' }: { m: Messages; className?: string }) {
  return (
    <nav aria-label={`${m.legal.privacy} · ${m.legal.terms}`} className={`flex flex-wrap gap-x-3 gap-y-1 ${className}`}>
      <Link href="/legal/privacy" className="text-muted">{m.legal.privacy}</Link>
      <Link href="/legal/terms" className="text-muted">{m.legal.terms}</Link>
      <Link href="/legal/cookies" className="text-muted">{m.legal.cookies}</Link>
    </nav>
  );
}
