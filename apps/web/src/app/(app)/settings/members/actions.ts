'use server';

import { allowAction } from '@/lib/rate-limit';
import { randomBytes, createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { activeBusinessCookie } from '@/lib/cookies';
import { ACTIVE_BUSINESS_COOKIE, can, getAppContext } from '@/lib/context';
import { classifyDbError, dbErrorKey, withUser } from '@/lib/db';
import { type FormState, email, fieldErrors, formValues } from '@/lib/validation';

const ROLES = ['owner', 'admin', 'manager', 'member', 'viewer'] as const;
const UUID = /^[0-9a-f-]{36}$/;

async function manager(form: FormData) {
  const ctx = await getAppContext();
  if (!ctx.active || String(form.get('businessId')) !== ctx.active.businessId) return { error: 'settings.staleBusiness' as const };
  if (!can(ctx, 'members.manage')) return { error: 'common.noPermission' as const };
  return { ctx, active: ctx.active };
}

/** Maps the owner-guard trigger messages to user-facing keys. */
function guardMessage(err: unknown): string | null {
  const msg = (err as { message?: string } | null)?.message ?? '';
  if (/only an owner/.test(msg)) return 'team.ownerOnly';
  if (/at least one active owner/.test(msg)) return 'team.lastOwner';
  return null;
}

const inviteSchema = z.object({ email, role: z.enum(['admin', 'manager', 'member', 'viewer']) });

export async function inviteMember(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await manager(form);
  if ('error' in s) return { status: 'error', message: s.error };
  if (!(await allowAction(s.ctx.user, 'member.invite'))) return { status: 'error', message: 'common.rateLimited' };
  const raw = formValues(form);
  const parsed = inviteSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  try {
    const member = await withUser(s.ctx.user, (sql) =>
      sql.one(
        `select 1 from business_memberships m join users u on u.id = m.user_id
         where m.business_id = $1 and lower(u.email::text) = $2 and m.status = 'active'`,
        [s.active.businessId, d.email],
      ),
    );
    if (member) return { status: 'error', fieldErrors: { email: ['team.alreadyMember'] }, values: raw };
    // The token is for a future emailed link; only its hash is stored. In-app acceptance
    // relies on the invitee signing in with this (confirmed) email address.
    const tokenHash = createHash('sha256').update(randomBytes(32)).digest();
    await withUser(s.ctx.user, (sql) =>
      sql.exec(
        `insert into business_invitations (business_id, email, role, token_hash, invited_by, expires_at)
         values ($1, $2, $3, $4, $5, now() + interval '14 days')`,
        [s.active.businessId, d.email, d.role, tokenHash, s.ctx.user.id],
      ),
    );
  } catch (err) {
    const kind = classifyDbError(err);
    if (kind === 'conflict') return { status: 'error', fieldErrors: { email: ['team.alreadyInvited'] }, values: raw };
    if (kind === 'unknown') console.error('invite failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  revalidatePath('/settings/members');
  return { status: 'success', message: 'team.invitedGeneric', values: {} };
}

export async function revokeInvitation(form: FormData): Promise<void> {
  const s = await manager(form);
  const id = String(form.get('invitationId') ?? '');
  if (!('error' in s) && UUID.test(id)) {
    await withUser(s.ctx.user, (sql) =>
      sql.exec('update business_invitations set revoked_at = now() where id = $1 and business_id = $2 and accepted_at is null', [id, s.active.businessId]),
    );
  }
  revalidatePath('/settings/members');
  redirect('/settings/members?notice=invite-revoked');
}

export async function changeRole(form: FormData): Promise<void> {
  const s = await manager(form);
  const userId = String(form.get('userId') ?? '');
  const role = String(form.get('role') ?? '');
  let notice = 'role-saved';
  if ('error' in s || !UUID.test(userId) || !(ROLES as readonly string[]).includes(role)) notice = 'team-failed';
  else {
    try {
      await withUser(s.ctx.user, (sql) =>
        sql.exec('update business_memberships set role = $1 where business_id = $2 and user_id = $3', [role, s.active.businessId, userId]),
      );
    } catch (err) {
      const g = guardMessage(err);
      if (!g) console.error('change role failed', err);
      notice = g === 'team.ownerOnly' ? 'team-owner-only' : g === 'team.lastOwner' ? 'team-last-owner' : 'team-failed';
    }
  }
  revalidatePath('/', 'layout');
  redirect(`/settings/members?notice=${notice}`);
}

export async function removeMember(form: FormData): Promise<void> {
  const s = await manager(form);
  const userId = String(form.get('userId') ?? '');
  let notice = 'member-removed';
  if ('error' in s || !UUID.test(userId)) notice = 'team-failed';
  else {
    try {
      await withUser(s.ctx.user, (sql) =>
        sql.exec('delete from business_memberships where business_id = $1 and user_id = $2', [s.active.businessId, userId]),
      );
    } catch (err) {
      const g = guardMessage(err);
      if (!g) console.error('remove member failed', err);
      notice = g === 'team.ownerOnly' ? 'team-owner-only' : g === 'team.lastOwner' ? 'team-last-owner' : 'team-failed';
    }
  }
  revalidatePath('/', 'layout');
  redirect(`/settings/members?notice=${notice}`);
}

/** The invited user accepts or declines (identity checked in the database by email). */
export async function respondToInvitation(form: FormData): Promise<void> {
  const ctx = await getAppContext();
  const id = String(form.get('invitationId') ?? '');
  const accept = form.get('accept') === '1';
  let businessId: string | null = null;
  let notice = accept ? 'invite-accepted' : 'invite-declined';
  try {
    if (!UUID.test(id)) throw new Error('bad id');
    businessId = await withUser(ctx.user, async (sql) =>
      (await sql.one<{ id: string | null }>('select public.respond_to_invitation($1, $2) as id', [id, accept]))?.id ?? null,
    );
  } catch (err) {
    const kind = classifyDbError(err);
    if (kind === 'unknown') console.error('respond to invitation failed', err);
    notice = kind === 'limit' ? 'invite-limit' : 'invite-unavailable';
  }
  if (businessId) (await cookies()).set(ACTIVE_BUSINESS_COOKIE, businessId, activeBusinessCookie());
  revalidatePath('/', 'layout');
  redirect(`/businesses?notice=${notice}`);
}
