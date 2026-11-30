import type { Metadata } from 'next';
import { InviteForm } from '@/components/forms/inventory-forms';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { controlClasses } from '@/components/ui/field';
import { Avatar } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, initials } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';
import { changeRole, inviteMember, removeMember, revokeInvitation } from './actions';

export const metadata: Metadata = { title: 'Members' };

type Role = 'owner' | 'admin' | 'manager' | 'member' | 'viewer';
interface MemberRow {
  userId: string;
  email: string;
  displayName: string | null;
  role: Role;
  status: 'active' | 'invited' | 'suspended';
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const s = m.settings;
  const t = m.team;
  const notice = resolveNotice((await searchParams).notice, m);
  const manage = can(ctx, 'members.manage');
  const data = await withUser(ctx.user, async (sql) => ({
    members: await sql.query<MemberRow>(
      `select m.user_id as "userId", u.email::text as email, u.display_name as "displayName", m.role, m.status
       from business_memberships m join users u on u.id = m.user_id
       where m.business_id = $1
       order by array_position(array['owner','admin','manager','member','viewer']::member_role[], m.role), u.email`,
      [ctx.active.businessId],
    ),
    invites: manage
      ? await sql.query<{ id: string; email: string; role: Role; expiresAt: Date }>(
          `select id, email::text, role, expires_at as "expiresAt" from business_invitations
           where business_id = $1 and accepted_at is null and revoked_at is null and expires_at > now() order by created_at desc`,
          [ctx.active.businessId],
        )
      : [],
  }));
  const roleLabel: Record<Role, string> = { owner: s.roleOwner, admin: s.roleAdmin, manager: s.roleManager, member: s.roleMember, viewer: s.roleViewer };
  const statusLabel = { active: s.statusActive, invited: s.statusInvited, suspended: s.statusSuspended };
  const isOwner = ctx.active.role === 'owner';
  const assignable: Role[] = isOwner ? ['owner', 'admin', 'manager', 'member', 'viewer'] : ['admin', 'manager', 'member', 'viewer'];
  const hidden = (
    <input type="hidden" name="businessId" value={ctx.active.businessId} />
  );

  return (
    <>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <Card>
        <CardHeader title={s.membersTitle} description={format(s.membersSubtitle, { business: ctx.active.name })} />
        <ul className="divide-y divide-border" aria-label={s.membersTitle}>
          {data.members.map((row) => {
            const name = row.displayName ?? row.email;
            const editable = manage && row.userId !== ctx.user.id && (isOwner || row.role !== 'owner');
            return (
              <li key={row.userId} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6" data-member={row.email}>
                <Avatar initials={initials(row.displayName, row.email)} size="sm" />
                <div className="min-w-0 flex-1 basis-40">
                  <p className="truncate text-sm font-medium">
                    {name}
                    {row.userId === ctx.user.id ? <span className="ml-2 text-muted">({s.you})</span> : null}
                  </p>
                  <p className="truncate text-xs text-muted">{row.email}</p>
                </div>
                {editable ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <form action={changeRole} className="flex items-center gap-2">
                      {hidden}
                      <input type="hidden" name="userId" value={row.userId} />
                      <label htmlFor={`role-${row.userId}`} className="sr-only">{format(t.changeRole, { name })}</label>
                      <select id={`role-${row.userId}`} name="role" defaultValue={row.role} className={`${controlClasses} h-11 w-36`}>
                        {assignable.map((r) => <option key={r} value={r}>{roleLabel[r]}</option>)}
                      </select>
                      <Button type="submit" variant="secondary" size="sm">{t.saveRole}</Button>
                    </form>
                    <form action={removeMember}>
                      {hidden}
                      <input type="hidden" name="userId" value={row.userId} />
                      <Button type="submit" variant="ghost" size="sm" aria-label={format(t.removeLabel, { name })}>{t.remove}</Button>
                    </form>
                  </div>
                ) : (
                  <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
                    <Badge tone={row.role === 'owner' ? 'primary' : 'neutral'}>{roleLabel[row.role]}</Badge>
                    {row.status !== 'active' ? <Badge tone="warning">{statusLabel[row.status]}</Badge> : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <CardBody className="border-t border-border">
          <dl className="grid gap-2 text-xs text-muted sm:grid-cols-2">
            {(Object.keys(roleLabel) as Role[]).map((r) => (
              <div key={r}><dt className="inline font-medium text-foreground">{roleLabel[r]}: </dt><dd className="inline">{t.roleHelp[r]}</dd></div>
            ))}
          </dl>
        </CardBody>
      </Card>

      {manage ? (
        <>
          <Card>
            <CardHeader title={t.inviteTitle} description={t.inviteSubtitle} />
            <InviteForm action={inviteMember} m={m} businessId={ctx.active.businessId} />
          </Card>
          {data.invites.length ? (
            <Card aria-labelledby="pending-title">
              <CardHeader title={<span id="pending-title">{t.pending}</span>} />
              <ul className="divide-y divide-border">
                {data.invites.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{i.email}</p>
                      <p className="text-xs text-muted">{`${roleLabel[i.role]} · ${format(t.expires, { date: formatDateTime(i.expiresAt, ctx.locale, ctx.active.timezone) })}`}</p>
                    </div>
                    <form action={revokeInvitation}>
                      {hidden}
                      <input type="hidden" name="invitationId" value={i.id} />
                      <Button type="submit" variant="ghost" size="sm">{t.revoke}</Button>
                    </form>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </>
      ) : null}
    </>
  );
}
