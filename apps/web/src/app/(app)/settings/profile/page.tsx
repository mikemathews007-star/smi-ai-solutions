import type { Metadata } from 'next';
import { DeleteAccountForm } from '@/components/forms/account-forms';
import { PasswordForm, ProfileForm } from '@/components/forms/settings-forms';
import { Badge } from '@/components/ui/badge';
import { withUser } from '@/lib/db';
import { deleteAccount } from '../account-actions';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { TextField } from '@/components/ui/field';
import { requireOnboarded } from '@/lib/context';
import { getMessages } from '@/lib/i18n';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { changePassword, updateProfile } from '../actions';

export const metadata: Metadata = { title: 'Profile' };

export default async function ProfileSettingsPage() {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const options = buildOptions(await getReferenceData(), ctx.locale, m);
  const p = ctx.profile;
  const preview = await withUser(ctx.user, (sql) =>
    sql.query<{ business_id: string; business_name: string; outcome: keyof typeof m.account.outcomes }>(
      'select business_id, business_name, outcome from public.account_deletion_preview()',
    ),
  );
  const blocked = preview.some((x) => x.outcome === 'transfer_required' || x.outcome === 'cancel_required');
  const a = m.account;
  return (
    <>
      <Card>
        <CardHeader title={m.settings.profileTitle} description={m.settings.profileSubtitle} />
        <CardBody className="pb-0 sm:pb-0">
          <TextField id="email-readonly" label={m.settings.emailReadonly} hint={m.settings.emailReadonlyHint} value={ctx.user.email} readOnly disabled />
        </CardBody>
        <ProfileForm
          action={updateProfile}
          m={m}
          options={options}
          initial={{
            displayName: p.displayName ?? '',
            homeCountry: p.homeCountry ?? '',
            preferredCurrency: p.preferredCurrency ?? '',
            locale: p.locale,
            timezone: p.timezone,
          }}
        />
      </Card>
      <Card>
        <CardHeader title={m.settings.passwordTitle} description={m.settings.passwordSubtitle} />
        <PasswordForm action={changePassword} m={m} />
      </Card>
      <Card aria-labelledby="data-title">
        <CardHeader title={<span id="data-title">{a.dataTitle}</span>} description={a.dataSubtitle} />
        <CardBody className="space-y-2 border-b border-border">
          <h3 className="text-sm font-semibold">{a.exportTitle}</h3>
          <p className="text-sm text-muted">{a.exportBody}</p>
          <a href="/api/account/export" download className="inline-flex min-h-11 items-center text-sm font-medium">{a.exportAction}</a>
        </CardBody>
        <CardBody className="space-y-3">
          <h3 className="text-sm font-semibold">{a.deleteTitle}</h3>
          <p className="text-sm">{a.deleteBody}</p>
          {preview.length ? (
            <ul className="space-y-2 text-sm" data-testid="deletion-preview">
              {preview.map((x) => (
                <li key={x.business_id} className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{x.business_name}</span>
                  <Badge tone={x.outcome === 'delete' ? 'danger' : x.outcome === 'leave' ? 'neutral' : 'warning'}>{a.outcomes[x.outcome]}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{a.noBusinesses}</p>
          )}
          <p className="text-sm text-muted">{a.personal}</p>
          {blocked ? <p className="text-sm font-medium text-danger">{a.blocked}</p> : null}
        </CardBody>
        <DeleteAccountForm action={deleteAccount} m={m} blocked={blocked} />
      </Card>
    </>
  );
}
