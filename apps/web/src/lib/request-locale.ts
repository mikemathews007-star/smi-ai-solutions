import 'server-only';
import { headers } from 'next/headers';
import { negotiateLocale } from '@/lib/i18n';

/** Locale for signed-out pages, from the browser's Accept-Language header. */
export async function requestLocale(): Promise<string> {
  return negotiateLocale((await headers()).get('accept-language'));
}
