import type { Metadata } from 'next';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { Avatar } from '@/components/ui/misc';
import { requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { initials } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';

export const metadata: Metadata = { title: 'Members' };

interface MemberRow {
  userId: string;
  email: string;
  displayName: string | null;
  role: 'owner' | 'admin' | 'manager' | 'member' | 'viewer';
  status: 'active' | 'invited' | 'suspended';
}

export default async function MembersPage() {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const s = m.settings;
  const members = await withUser(ctx.user, (sql) =>
    sql.query<MemberRow>(
      `select m.user_id as "userId", u.email::text as email, u.display_name as "displayName", m.role, m.status
       from business_memberships m join users u on u.id = m.user_id
       where m.business_id = $1
       order by array_position(array['owner','admin','manager','member','viewer']::member_role[], m.role), u.email`,
      [ctx.active.businessId],
    ),
  );
  const roleLabel = { owner: s.roleOwner, admin: s.roleAdmin, manager: s.roleManager, member: s.roleMember, viewer: s.roleViewer };
  const statusLabel = { active: s.statusActive, invited: s.statusInvited, suspended: s.statusSuspended };
  return (
    <Card>
      <CardHeader title={s.membersTitle} description={format(s.membersSubtitle, { business: ctx.active.name })} />
      <CardBody className="space-y-4">
        <Alert tone="info">{s.invitesComingSoon}</Alert>
        <ul className="divide-y divide-border" aria-label={s.membersTitle}>
          {members.map((row) => (
            <li key={row.userId} className="flex items-center gap-3 py-3">
              <Avatar initials={initials(row.displayName, row.email)} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {row.displayName ?? row.email}
                  {row.userId === ctx.user.id ? <span className="ml-2 text-muted">({s.you})</span> : null}
                </p>
                <p className="truncate text-xs text-muted">{row.email}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
                <Badge tone={row.role === 'owner' ? 'primary' : 'neutral'}>{roleLabel[row.role]}</Badge>
                {row.status !== 'active' ? <Badge tone="warning">{statusLabel[row.status]}</Badge> : null}
              </div>
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
