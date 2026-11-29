import type { Metadata } from 'next';
import { PasswordForm, ProfileForm } from '@/components/forms/settings-forms';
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
    </>
  );
}
