/**
 * Legal pages — DRAFTS for legal review. Facts about what the platform does are
 * taken from the implementation; anything that needs a decision or legal advice is
 * an explicit [PLACEHOLDER]. Do not remove the draft banner until a lawyer has
 * approved the text (see docs/LAUNCH_READINESS.md, B1).
 */
export type LegalDoc = 'privacy' | 'terms' | 'cookies';
export interface LegalSection { heading: string; paragraphs: string[]; items?: string[] }
export interface LegalPage { title: string; updated: string; sections: LegalSection[] }

const COMPANY = 'SMI Solutions LLC';

export const LEGAL: Record<LegalDoc, LegalPage> = {
  privacy: {
    title: 'Privacy notice',
    updated: '2026-11-30',
    sections: [
      {
        heading: 'Who we are',
        paragraphs: [
          `${COMPANY} ("we") operates this service and is the controller of your personal data. Address: [COMPANY ADDRESS]. Contact for privacy matters: [PRIVACY CONTACT EMAIL]. [EU/UK REPRESENTATIVE, IF REQUIRED].`,
        ],
      },
      {
        heading: 'What we collect',
        paragraphs: ['We collect only what the service needs:'],
        items: [
          'Account data: email address, password (stored only as a hash by our authentication provider), name, language, time zone, home country and preferred currency.',
          'Business data you enter: retail prices and stores, purchases, inventory, listings, sales, fees, expenses, watchlists, saved calculations and notes.',
          'Community discoveries you choose to share: product, price, store and time. Your name and business are never shown to other users.',
          'Billing data (only when paid plans are active): billing email and customer identifiers. Card details are handled by Stripe and never reach our servers.',
          'Marketplace data: public eBay listing information. eBay seller identifiers are stored only as one-way hashes.',
          'Technical data: session cookies (see the cookie notice) and server logs [LOG CONTENTS AND RETENTION].',
        ],
      },
      {
        heading: 'Why we use it (legal bases)',
        paragraphs: [
          'To provide the service you signed up for (contract); to keep it secure and prevent abuse (legitimate interests); to meet tax and accounting duties for paid plans (legal obligation). [LEGAL REVIEW: confirm bases per jurisdiction]. We do not sell personal data and do not use it for advertising.',
        ],
      },
      {
        heading: 'Who we share it with',
        paragraphs: ['Service providers that process data on our behalf:'],
        items: [
          'Database and authentication hosting: Supabase [REGION].',
          'Application hosting: [HOSTING PROVIDER AND REGION].',
          'Email delivery: [EMAIL PROVIDER].',
          'Payments (when paid plans are active): Stripe.',
          'Members of a business you belong to can see that business’s records, according to their role.',
        ],
      },
      {
        heading: 'International transfers',
        paragraphs: ['[LEGAL REVIEW: describe where data is stored and the safeguards for transfers from the UK, EU, Canada and Australia.]'],
      },
      {
        heading: 'How long we keep it',
        paragraphs: [
          'Account and business data are kept while your account exists. When you delete your account, your personal details are removed immediately and businesses where you are the only member are deleted. Invoices are kept for [N] years where tax law requires. Backups are overwritten within [N] days.',
        ],
      },
      {
        heading: 'Your rights',
        paragraphs: [
          'You can access and download your data and delete your account at any time in Settings → Profile → Your data, and correct your details in Settings → Profile. You can also object to processing or ask us questions at [PRIVACY CONTACT EMAIL]. You may complain to a supervisory authority, for example the ICO (UK), your German state data-protection authority, the OAIC (Australia) or the OPC (Canada).',
        ],
      },
    ],
  },
  terms: {
    title: 'Terms of service',
    updated: '2026-11-30',
    sections: [
      { heading: 'The service', paragraphs: [`${COMPANY} provides tools to record retail prices, analyse marketplace data, calculate projected profit and track inventory and sales. [LEGAL REVIEW]`] },
      { heading: 'Your account', paragraphs: ['You are responsible for your account and for the members you invite to your business. [LEGAL REVIEW]'] },
      {
        heading: 'Acceptable use',
        paragraphs: ['You must not:'],
        items: [
          'collect data from retailers or marketplaces in ways their terms do not permit, or submit data you are not allowed to share;',
          'submit false prices or reports, or personal data about others, in community discoveries;',
          'attempt to access other businesses’ data or disrupt the service.',
        ],
      },
      {
        heading: 'Estimates are not advice',
        paragraphs: [
          'Profit, resale and opportunity figures are estimates based on the data available and your own inputs. They are not financial, tax or legal advice and do not guarantee any result. Retailer stock and prices can change at any time. [LEGAL REVIEW]',
        ],
      },
      { heading: 'Third-party platforms', paragraphs: ['We are not affiliated with or endorsed by eBay, The Home Depot or other retailers or marketplaces named in the service. Their terms apply to your use of their platforms.'] },
      { heading: 'Community content', paragraphs: ['[LEGAL REVIEW: licence for discoveries you share, moderation and removal.]'] },
      { heading: 'Plans and billing', paragraphs: ['[LEGAL REVIEW: subscription terms, trials, renewals, cancellation, refunds, taxes — required before paid plans are activated.]'] },
      { heading: 'Liability, changes and law', paragraphs: ['[LEGAL REVIEW: limitation of liability, changes to these terms, termination, governing law and jurisdiction, consumer rights in the UK, EU, Canada and Australia.]'] },
    ],
  },
  cookies: {
    title: 'Cookie notice',
    updated: '2026-11-30',
    sections: [
      {
        heading: 'Cookies we use',
        paragraphs: ['We only use cookies that are strictly necessary for the service. We use no analytics, advertising or tracking cookies.'],
        items: [
          'sb-… (authentication): keeps you signed in. HttpOnly, Secure, SameSite=Lax. Expires when you sign out or after a period of inactivity.',
          'active_business (preference): remembers which of your businesses is selected. HttpOnly, Secure, SameSite=Lax.',
        ],
      },
      {
        heading: 'Consent',
        paragraphs: ['Strictly necessary cookies do not require consent under UK/EU rules, so we do not show a consent banner. [LEGAL REVIEW: confirm.] If we ever add optional cookies, we will ask first.'],
      },
    ],
  },
};
