// Business logic for 運営メンバー管理. Pure of HTTP: takes parsed inputs + a request
// context, throws DubError, returns canonical @dub/types wire DTOs. The Hono app is a
// thin adapter. member_teams is the source of truth for the shared Team entity.
import { DubError, errors } from "@dub/errors";
import { type common, type mail, member } from "@dub/types";
import { parseEventScopeId } from "@dub/validation";
import { managedMailboxes } from "./managed-mail";
import type { AppDeps, OnboardingItemRow, OnboardingMeetingRow, ParticipationRow, PersonRow, TeamRow } from "./types";
import {
  composeName,
  isMemberStatus,
  MAX_NAME_LEN,
  normalizeName,
  SORT_ORDER_GAP,
  slugify,
  toMember,
  toOnboardingItem,
  toParticipation,
  toTeam,
} from "./domain";
import { desiredManagedRoles, errRoleSyncUnavailable, managedRoleCatalog, warnRoleSync } from "./roleSync";
import { shouldActivate, warnActivation, type ActivationTrigger } from "./identityActivation";

export interface ReqCtx {
  requestId: string;
  userId: common.UserId;
}

const errVersionConflict = (id: string): DubError =>
  new DubError("MEMBER_VERSION_CONFLICT", `Version conflict for ${id}`, { status: 409 });
const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const errTeamNotFound = (id: string): DubError =>
  new DubError("MEMBER_TEAM_NOT_FOUND", `Team not found: ${id}`, { status: 404 });
const errPersonNotFound = (id: string): DubError =>
  new DubError("MEMBER_NOT_FOUND", `Member not found: ${id}`, { status: 404 });
const errParticipationNotFound = (id: string): DubError =>
  new DubError("MEMBER_PARTICIPATION_NOT_FOUND", `Participation not found: ${id}`, { status: 404 });

const errOnboardingItemNotFound = (id: string): DubError =>
  new DubError("MEMBER_ONBOARDING_ITEM_NOT_FOUND", `Onboarding item not found: ${id}`, { status: 404 });

/** 案内項目の上限。公開ページ 1 枚に並べる量なので、増え過ぎは誤操作とみなす。 */
const MAX_ONBOARDING_ITEMS = 50;

function onboardingInput(body: unknown, partial: boolean): member.UpdateOnboardingItemRequest {
  const raw = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const { value, errors: bad } = member.parseOnboardingItemInput(raw, partial);
  if (bad.length > 0) throw errors.validationFailed(bad.map((field) => ({ field, reason: "invalid" })));
  return value;
}

function name(value: unknown, field = "name"): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw errors.validationFailed([{ field, reason: "required" }]);
  }
  if (value.length > MAX_NAME_LEN) throw errors.validationFailed([{ field, reason: "too_long" }]);
  return value.trim();
}

/** 役職。undefined/null/"" は null、それ以外は閉じた値のみ。 */
function optPosition(value: unknown): member.MemberPosition | null {
  if (value === undefined || value === null || value === "") return null;
  if (!member.isMemberPosition(value)) throw errors.validationFailed([{ field: "position", reason: "invalid" }]);
  return value;
}

function optText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw errors.validationFailed([{ field, reason: "invalid" }]);
  const t = value.trim();
  return t.length === 0 ? null : t;
}

/** 人物プロフィール項目 (PersonProfile) を共通ルールで正規化・検証する。渡されたキーだけ返す。 */
function profilePatch(body: object): Partial<member.PersonProfile> {
  const { value, errors: bad } = member.parsePersonProfilePatch(body as Record<string, unknown>);
  if (bad.length > 0) throw errors.validationFailed(bad.map((field) => ({ field, reason: "invalid" })));
  return value;
}

/** backfill の offset/limit。未指定は undefined、範囲外・非整数は検証エラー。 */
function backfillInt(value: unknown, field: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw errors.validationFailed([{ field, reason: "invalid" }]);
  }
  return value;
}

/** A required event id (path param): malformed or empty is a 400. */
function requiredEventId(value: unknown): string {
  const id = parseEventScopeId(value);
  if (!id) throw errors.validationFailed([{ field: "eventId", reason: "required" }]);
  return id;
}

/** Upper bound on teams expanded in one チーム単位メンション lookup (see listTeamIdentityUserIds). */
const MAX_TEAM_MENTION_EXPANSION = 20;
/** Upper bound on identity ids resolved in one Google-address lookup (the whole org fits). */
const MAX_GOOGLE_EMAIL_LOOKUP = 2000;

/** 催促の「1 日」は日本時間で区切る。 */
function jstDate(iso: string): string {
  return new Date(Date.parse(iso) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export class MemberService {
  constructor(private readonly deps: AppDeps) {}

  // ---- overview (powers all three views) ----
  async getOverview(_ctx: ReqCtx): Promise<member.MembersOverview> {
    const orgId = this.deps.orgId;
    const [teams, people, links] = await Promise.all([
      this.deps.repo.listTeams(orgId),
      this.deps.repo.listPeople(orgId),
      this.deps.repo.teamLinksForOrg(orgId),
    ]);
    const byPerson = new Map<string, string[]>();
    for (const l of links) {
      const arr = byPerson.get(l.personId) ?? [];
      arr.push(l.teamId);
      byPerson.set(l.personId, arr);
    }
    return {
      teams: teams.map(toTeam),
      members: people.map((p) => toMember(p, byPerson.get(p.id) ?? [])),
    };
  }

  /** 組織図まで: overview から個人情報を落としたもの (members:roster_view を持たないロール向け)。 */
  async getOrgOverview(ctx: ReqCtx): Promise<member.MembersOverview> {
    const overview = await this.getOverview(ctx);
    return { ...overview, members: overview.members.map(member.toOrgChartMember) };
  }

  // ---- 運営メンバー per event: the event selects its staff / 班 from the org-wide roster ----
  async getEventStaff(_ctx: ReqCtx, eventIdRaw: unknown): Promise<member.EventStaff> {
    const eventId = requiredEventId(eventIdRaw);
    return { eventId, ...(await this.deps.repo.getEventStaff(eventId)) };
  }

  /** Add (on) / remove (off) one roster person as this event's staff. Idempotent. */
  async setEventPerson(ctx: ReqCtx, eventIdRaw: unknown, personId: string, on: boolean): Promise<member.EventStaff> {
    const eventId = requiredEventId(eventIdRaw);
    if (on) {
      const p = await this.deps.repo.getPerson(personId);
      if (!p || p.orgId !== this.deps.orgId || p.archivedAt !== null) throw errPersonNotFound(personId);
      await this.deps.repo.addEventPerson(eventId, personId, ctx.userId, this.deps.now());
    } else {
      await this.deps.repo.removeEventPerson(eventId, personId);
    }
    return this.getEventStaff(ctx, eventId);
  }

  /** Use (on) / stop using (off) one org-wide team as a 班 of this event. Idempotent. */
  async setEventTeam(ctx: ReqCtx, eventIdRaw: unknown, teamId: string, on: boolean): Promise<member.EventStaff> {
    const eventId = requiredEventId(eventIdRaw);
    if (on) {
      const t = await this.deps.repo.getTeam(teamId);
      if (!t || t.orgId !== this.deps.orgId) throw errTeamNotFound(teamId);
      await this.deps.repo.addEventTeam(eventId, teamId, ctx.userId, this.deps.now());
    } else {
      await this.deps.repo.removeEventTeam(eventId, teamId);
    }
    return this.getEventStaff(ctx, eventId);
  }

  /**
   * 招待: アカウントのある (identity に紐付いた) 名簿の人を、このイベントの運営メンバーに入れて
   * 「〇〇の運営に招待されました」を通知する。承諾の手順は無く、すぐ入る。アカウントの無い人は
   * 招待できない (参加届から入ってもらう)。通知は best-effort で、結果を `notified` で返す。
   */
  async inviteToEvent(
    ctx: ReqCtx,
    eventIdRaw: unknown,
    body: member.InviteEventStaffRequest,
  ): Promise<member.InviteEventStaffResponse> {
    const eventId = requiredEventId(eventIdRaw);
    const personId = optText((body as { personId?: unknown } | null)?.personId, "personId");
    if (!personId) throw errors.validationFailed([{ field: "personId", reason: "required" }]);
    const rawTitle = (body as { eventTitle?: unknown } | null)?.eventTitle;
    if (rawTitle !== undefined && (typeof rawTitle !== "string" || rawTitle.length > member.EVENT_INVITE_TITLE_MAX)) {
      throw errors.validationFailed([{ field: "eventTitle", reason: "invalid" }]);
    }
    const eventTitle = (typeof rawTitle === "string" && rawTitle.trim()) || "イベント";
    const p = await this.deps.repo.getPerson(personId);
    if (!p || p.orgId !== this.deps.orgId || p.archivedAt !== null) throw errPersonNotFound(personId);
    if (!p.identityUserId) {
      throw errors.validationFailed(
        [{ field: "personId", reason: "no_account" }],
        "アカウントの無い人は招待できません。参加届から入ってもらってください",
      );
    }
    const current = await this.deps.repo.getEventStaff(eventId);
    if (current.personIds.includes(personId)) {
      throw new DubError("MEMBER_EVENT_ALREADY_STAFF", `member ${personId} is already staff of ${eventId}`, {
        status: 409,
        details: [{ field: "personId", reason: "already_staff" }],
      });
    }
    await this.deps.repo.addEventPerson(eventId, personId, ctx.userId, this.deps.now());
    let notified = false;
    if (this.deps.notifyEventInvite) {
      try {
        await this.deps.notifyEventInvite(ctx, { eventId, eventTitle, personId, identityUserId: p.identityUserId });
        notified = true;
      } catch {
        // best-effort: the invite (追加) stands; the screen says the notification did not go out.
      }
    }
    return { staff: await this.getEventStaff(ctx, eventId), notified };
  }

  /** Put a person on an event's staff when a write names one (追加・参加届・採用). */
  async enrollInEvent(ctx: ReqCtx, eventId: string | undefined, personId: string): Promise<void> {
    if (eventId) await this.deps.repo.addEventPerson(eventId, personId, ctx.userId, this.deps.now());
  }

  // ---- teams (member_teams is the canonical source read by other apps) ----
  async listTeams(_ctx: ReqCtx): Promise<member.ListTeamsResponse> {
    const teams = await this.deps.repo.listTeams(this.deps.orgId);
    return { teams: teams.map(toTeam) };
  }

  /**
   * The team directory as a NON-roster caller needs it for チーム単位メンション: every
   * team (id/key/name/color — the same fields the mention chip renders) plus which of
   * them the caller belongs to.
   *
   * Deliberately NOT behind rosterRead: an ordinary chat member holds neither
   * identity:read nor app:members:view, and without this they would see a team mention
   * render as a raw `team_…` id and could never tell that a mention was aimed at them.
   * It exposes no person rows — only the caller's own membership — so it stays well
   * short of the roster read the gated endpoints guard.
   */
  async listMentionTeams(ctx: ReqCtx): Promise<{ teams: member.Team[]; myTeamIds: string[] }> {
    const orgId = this.deps.orgId;
    const [teams, people, links] = await Promise.all([
      this.deps.repo.listTeams(orgId),
      this.deps.repo.listPeople(orgId),
      this.deps.repo.teamLinksForOrg(orgId),
    ]);
    const me = people.find((p) => p.identityUserId === ctx.userId);
    const myTeamIds = me ? links.filter((l) => l.personId === me.id).map((l) => l.teamId) : [];
    return { teams: teams.map(toTeam), myTeamIds };
  }

  /**
   * Identity accounts behind one or more teams — the expansion chat-service needs to
   * turn a チーム単位メンション (<!team:id>) into per-user notifications. Roster people
   * with no linked identity account are skipped (nothing to notify); ids are unique and
   * returned in roster order. Read-only, internal-only (see /members/internal/*).
   */
  async listTeamIdentityUserIds(teamIds: readonly string[], opts: { excludeDeclined?: boolean } = {}): Promise<{ userIds: string[] }> {
    // One message can only mention so many teams; bound the request so a crafted body
    // cannot turn one post into an unbounded roster scan.
    const wanted = new Set(teamIds.filter((id) => id.length > 0).slice(0, MAX_TEAM_MENTION_EXPANSION));
    if (wanted.size === 0) return { userIds: [] };
    const orgId = this.deps.orgId;
    const [people, links] = await Promise.all([this.deps.repo.listPeople(orgId), this.deps.repo.teamLinksForOrg(orgId)]);
    const inTeam = new Set(links.filter((l) => wanted.has(l.teamId)).map((l) => l.personId));
    const userIds: string[] = [];
    const seen = new Set<string>();
    for (const p of people) {
      const uid = p.identityUserId;
      if (!uid || !inTeam.has(p.id) || seen.has(uid)) continue;
      if (opts.excludeDeclined && p.status === "declined") continue;
      seen.add(uid);
      userIds.push(uid);
    }
    return { userIds };
  }

  /** #942: members whose mailbox `viewerUserId` may open read-only (their 班 / their team).
   *  mail-gateway asks on every managed-mailbox request; see managed-mail.ts for the range. */
  async listManagedMailboxes(viewerUserId: string): Promise<mail.MailManagedMailboxList> {
    if (!viewerUserId) return { items: [] };
    const orgId = this.deps.orgId;
    const [people, links] = await Promise.all([this.deps.repo.listPeople(orgId), this.deps.repo.teamLinksForOrg(orgId)]);
    return { items: managedMailboxes(viewerUserId, people, links) };
  }

  /** Names of the given teams (mail-gateway: a team mailing list picked as the From is sent as
   *  `チーム名 <list@…>` and signed with the team name). Unknown ids are left out. */
  async listTeamNames(teamIds: readonly string[]): Promise<{ teams: Array<{ id: string; name: string }> }> {
    const wanted = new Set(teamIds.filter((id) => id.length > 0).slice(0, MAX_TEAM_MENTION_EXPANSION));
    if (wanted.size === 0) return { teams: [] };
    const teams = await this.deps.repo.listTeams(this.deps.orgId);
    return { teams: teams.filter((t) => wanted.has(t.id)).map((t) => ({ id: t.id, name: t.name })) };
  }

  /** Every linked, non-archived 名簿 row's identity account (共用アドレスから送る: mail-gateway asks
   *  "is this sender a 運営メンバー at all" for an address whose senders are 運営メンバー全員). */
  async listMemberIdentityUserIds(opts: { excludeDeclined?: boolean } = {}): Promise<{ userIds: string[] }> {
    const people = await this.deps.repo.listPeople(this.deps.orgId);
    const userIds = new Set<string>();
    for (const p of people) {
      if (!p.identityUserId || (opts.excludeDeclined && p.status === "declined")) continue;
      userIds.add(p.identityUserId);
    }
    return { userIds: [...userIds] };
  }

  /** Google addresses of linked 名簿 rows (カレンダー > ミーティング invitations, drive-share-service
   *  -> member-service). Only rows linked to one of `userIds` are returned; gmail is null when the
   *  row has none (the caller falls back to the Dub login address). */
  async listGoogleEmails(userIds: readonly string[]): Promise<{ items: Array<{ userId: string; gmail: string | null; name: string }> }> {
    const wanted = new Set(userIds.filter((id) => typeof id === "string" && id.length > 0).slice(0, MAX_GOOGLE_EMAIL_LOOKUP));
    if (wanted.size === 0) return { items: [] };
    const people = await this.deps.repo.listPeople(this.deps.orgId);
    const items: Array<{ userId: string; gmail: string | null; name: string }> = [];
    const seen = new Set<string>();
    for (const p of people) {
      const uid = p.identityUserId;
      if (!uid || !wanted.has(uid) || seen.has(uid)) continue;
      seen.add(uid);
      const gmail = p.gmail?.trim().toLowerCase() || null;
      items.push({ userId: uid, gmail, name: p.name });
    }
    return { items };
  }

  /** Resolve a unique, URL-safe key within the org (auto-suffix on collision). */
  private async resolveKey(orgId: common.OrgId, desired: string, fallback: string, excludeId?: string): Promise<string> {
    let base = slugify(desired);
    if (base.length === 0) base = slugify(fallback) || `team-${Math.random().toString(36).slice(2, 8)}`;
    let candidate = base;
    for (let i = 2; ; i++) {
      const existing = await this.deps.repo.getTeamByKey(orgId, candidate);
      if (!existing || existing.id === excludeId) return candidate;
      candidate = `${base}-${i}`;
    }
  }

  async createTeam(ctx: ReqCtx, body: member.CreateTeamRequest): Promise<member.Team> {
    const orgId = this.deps.orgId;
    const now = this.deps.now();
    const teamName = name(body.name);
    const eventId = parseEventScopeId(body.eventId);
    const id = this.deps.newTeamId();
    const key = await this.resolveKey(orgId, body.key ?? teamName, id);
    const row: TeamRow = {
      id,
      orgId,
      key,
      name: teamName,
      color: optText(body.color, "color"),
      description: optText(body.description, "description"),
      sortOrder: (await this.deps.repo.maxTeamSortOrder(orgId)) + SORT_ORDER_GAP,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repo.createTeam(row);
    if (eventId) await this.deps.repo.addEventTeam(eventId, id, ctx.userId, now);
    await this.syncRoleCatalog(ctx);
    return toTeam(row);
  }

  async updateTeam(ctx: ReqCtx, id: string, body: member.UpdateTeamRequest): Promise<member.Team> {
    const cur = await this.deps.repo.getTeam(id);
    if (!cur || cur.orgId !== this.deps.orgId) throw errTeamNotFound(id);
    const nextName = body.name !== undefined ? name(body.name) : cur.name;
    const key = body.key !== undefined ? await this.resolveKey(cur.orgId, body.key, nextName, cur.id) : cur.key;
    const next: TeamRow = {
      ...cur,
      key,
      name: nextName,
      color: body.color !== undefined ? optText(body.color, "color") : cur.color,
      description: body.description !== undefined ? optText(body.description, "description") : cur.description,
      sortOrder: typeof body.sortOrder === "number" ? body.sortOrder : cur.sortOrder,
      updatedAt: this.deps.now(),
    };
    const ok = await this.deps.repo.updateTeam(next);
    if (!ok) throw errTeamNotFound(id);
    if (next.name !== cur.name) await this.syncRoleCatalog(ctx); // チームロールを改名
    return toTeam(next);
  }

  async deleteTeam(ctx: ReqCtx, id: string): Promise<void> {
    const cur = await this.deps.repo.getTeam(id);
    if (!cur || cur.orgId !== this.deps.orgId) throw errTeamNotFound(id);
    await this.deps.repo.deleteTeam(id);
    await this.syncRoleCatalog(ctx); // 自動割当を外し、他に使われていなければロールも削除
  }

  // ---- チーム・役職ロールの自動付与 (identity-roster) ----
  // 名簿の保存を止めないよう best-effort。ずれたら管理者の一括付与 (backfillRoles) で直す。

  private async syncRoleCatalog(ctx: ReqCtx): Promise<void> {
    if (!this.deps.roleSync) return;
    try {
      const teams = await this.deps.repo.listTeams(this.deps.orgId);
      await this.deps.roleSync.syncCatalog(ctx, { roles: managedRoleCatalog(teams) });
    } catch (err) {
      warnRoleSync(ctx, "catalog", err);
    }
  }

  /** 各 identity ユーザーの自動ロールを名簿に合わせる。紐付け解除・アーカイブ後の旧ユーザーは
   *  名簿に見つからないので空集合 (=自動ロールを全部外す) になる。 */
  private async syncRolesForIdentities(ctx: ReqCtx, identityUserIds: ReadonlyArray<string | null | undefined>): Promise<void> {
    if (!this.deps.roleSync) return;
    const uids = [...new Set(identityUserIds.filter((u): u is string => typeof u === "string" && u.length > 0))];
    if (uids.length === 0) return;
    try {
      const [teams, links] = await Promise.all([this.deps.repo.listTeams(this.deps.orgId), this.deps.repo.teamLinksForOrg(this.deps.orgId)]);
      const teamsById = new Map(teams.map((t) => [t.id, t]));
      for (const uid of uids) {
        const person = await this.deps.repo.getPersonByIdentityUserId(this.deps.orgId, uid);
        const teamIds = person ? links.filter((l) => l.personId === person.id).map((l) => l.teamId) : [];
        try {
          await this.deps.roleSync.syncUser(ctx, uid, { roles: desiredManagedRoles(person, teamIds, teamsById) });
        } catch (err) {
          warnRoleSync(ctx, `user ${uid}`, err);
        }
      }
    } catch (err) {
      warnRoleSync(ctx, "users", err);
    }
  }

  /** 在籍 (added) でアカウントに紐付いた名簿行なら、identity の招待中アカウントを有効化する。
   *  名簿の保存後に呼ぶ best-effort (失敗しても保存は成功・警告ログ)。identity 側が invited
   *  だけを active にするので冪等で、停止中のアカウントには触れない。在籍の行を保存するたびに
   *  呼ばれるので、失敗しても次の保存か一括付与 (backfillRoles) で再試行される。 */
  async activateLinkedIdentity(ctx: ReqCtx, person: PersonRow | null, trigger: ActivationTrigger): Promise<void> {
    const port = this.deps.identityActivation;
    if (!port || !shouldActivate(person)) return;
    try {
      await port.activate(ctx, person.identityUserId, { trigger });
    } catch (err) {
      warnActivation(ctx, person.identityUserId, trigger, err);
    }
  }

  /** 既存メンバーへの一括付与 (管理者)。dryRun なら identity に書かず差分だけ返す。
   *  対象は名簿でアカウントに紐付いた全員 (在籍中以外は空集合 = 自動ロールを外す)。
   *  Workers の subrequest 上限 (無料 50/呼び出し) に収めるため offset/limit でページ分けし、
   *  nextOffset が null になるまで呼び直す。ロール一覧の同期は offset 0 のページだけ。
   *  activateOnly なら付与をせず、在籍で招待中のアカウントの有効化だけを行う。 */
  async backfillRoles(ctx: ReqCtx, body: member.RoleSyncBackfillRequest | null): Promise<member.RoleSyncBackfillResponse> {
    const activateOnly = body?.activateOnly === true;
    const sync = this.deps.roleSync;
    const activation = this.deps.identityActivation;
    if (activateOnly ? !activation : !sync) throw errRoleSyncUnavailable();
    const dryRun = body?.dryRun === true;
    const callsPerPerson = activateOnly ? 1 : 2;
    const maxLimit = Math.floor(member.ROLE_SYNC_BACKFILL_CALL_BUDGET / callsPerPerson);
    const offset = backfillInt(body?.offset, "offset", 0, Number.MAX_SAFE_INTEGER) ?? 0;
    const limit = backfillInt(body?.limit, "limit", 1, maxLimit) ?? maxLimit;
    const orgId = this.deps.orgId;
    const [teams, people, links] = await Promise.all([
      this.deps.repo.listTeams(orgId),
      this.deps.repo.listPeople(orgId),
      this.deps.repo.teamLinksForOrg(orgId),
    ]);
    // 対象 (順序は listPeople の sort_order, id で安定)。activateOnly は有効化の対象だけ。
    const targets = people.filter((p) => (activateOnly ? shouldActivate(p) : !!p.identityUserId));
    const page = targets.slice(offset, offset + limit);
    const nextOffset = offset + limit < targets.length ? offset + limit : null;
    const emptyCatalog = { created: [], renamed: [], deleted: [], kept: [] };
    let catalog: member.RoleSyncBackfillResponse["catalog"] = emptyCatalog;
    if (!activateOnly && offset === 0 && sync) {
      const cat = await sync.syncCatalog(ctx, { roles: managedRoleCatalog(teams), dryRun });
      catalog = { created: cat.created, renamed: cat.renamed, deleted: cat.deleted, kept: cat.kept };
    }
    const teamsById = new Map(teams.map((t) => [t.id, t]));
    const out: member.RoleSyncBackfillPerson[] = [];
    let failed = 0;
    let activated = 0;
    for (const p of page) {
      const uid = p.identityUserId as string;
      const teamIds = links.filter((l) => l.personId === p.id).map((l) => l.teamId);
      const roles = desiredManagedRoles(p, teamIds, teamsById);
      const base = { memberId: p.id, name: p.name, identityUserId: uid, roleIds: roles.map((r) => r.id) };
      let row: member.RoleSyncBackfillPerson;
      if (activateOnly || !sync) {
        row = { ...base, added: [], removed: [] };
      } else {
        try {
          const r = await sync.syncUser(ctx, uid, { roles, dryRun });
          row = { ...base, added: r.added, removed: r.removed };
        } catch (err) {
          row = { ...base, added: [], removed: [], error: errMessage(err) };
        }
      }
      // 在籍で紐付いているのに招待中のまま残ったアカウント (保存時の有効化が失敗した等) を直す。
      if (activation && shouldActivate(p)) {
        try {
          const act = await activation.activate(ctx, uid, { trigger: "member.backfill", dryRun });
          if (act.activated) {
            activated++;
            row.activated = true;
          }
        } catch (err) {
          row.error = row.error ? `${row.error}; ${errMessage(err)}` : errMessage(err);
        }
      }
      if (row.error) failed++;
      out.push(row);
    }
    return { dryRun, activateOnly, catalog, people: out, failed, activated, offset, limit, total: targets.length, nextOffset };
  }

  // ---- people ----
  private async validateTeamIds(teamIds: unknown): Promise<string[]> {
    if (teamIds === undefined) return [];
    if (!Array.isArray(teamIds) || teamIds.some((t) => typeof t !== "string")) {
      throw errors.validationFailed([{ field: "teamIds", reason: "invalid" }]);
    }
    const unique = [...new Set(teamIds as string[])];
    if (unique.length === 0) return [];
    const existing = await this.deps.repo.listTeams(this.deps.orgId);
    const known = new Set(existing.map((t) => t.id));
    for (const t of unique) if (!known.has(t)) throw errTeamNotFound(t);
    return unique;
  }

  async createMember(ctx: ReqCtx, body: member.CreateMemberRequest): Promise<member.Member> {
    if (!isMemberStatus(body.status)) throw errors.validationFailed([{ field: "status", reason: "invalid" }]);
    const teamIds = await this.validateTeamIds(body.teamIds);
    const eventId = parseEventScopeId(body.eventId);
    const orgId = this.deps.orgId;
    const now = this.deps.now();
    const memberId = this.deps.newMemberId();
    const leaderId = body.leaderId !== undefined ? await this.resolveLeaderId(body.leaderId, memberId) : null;
    const profile = { ...member.emptyPersonProfile(), ...profilePatch(body) };
    const row: PersonRow = {
      id: memberId,
      orgId,
      ...profile,
      name: name(composeName(profile.lastName, profile.firstName) || body.name),
      roleTitle: optText(body.roleTitle, "roleTitle"),
      position: optPosition(body.position),
      status: body.status,
      identityUserId: null,
      leaderId,
      contact: optText(body.contact, "contact"),
      sortOrder: (await this.deps.repo.maxPersonSortOrder(orgId)) + SORT_ORDER_GAP,
      version: 1,
      archivedAt: null,
      createdBy: ctx.userId,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repo.createPerson(row, teamIds);
    await this.enrollInEvent(ctx, eventId, memberId);
    return toMember(row, teamIds);
  }

  /** 組織図までの編集: 運営での項目だけを受け付け、応答からも個人情報を落とす。 */
  async updateMemberOrg(ctx: ReqCtx, id: string, body: member.UpdateMemberOrgRequest): Promise<member.Member> {
    const patch: member.UpdateMemberRequest = { version: body.version };
    if (body.roleTitle !== undefined) patch.roleTitle = body.roleTitle;
    if (body.position !== undefined) patch.position = body.position;
    if (body.status !== undefined) patch.status = body.status;
    if (body.leaderId !== undefined) patch.leaderId = body.leaderId;
    if (body.teamIds !== undefined) patch.teamIds = body.teamIds;
    return member.toOrgChartMember(await this.updateMember(ctx, id, patch));
  }

  async updateMember(ctx: ReqCtx, id: string, body: member.UpdateMemberRequest): Promise<member.Member> {
    if (typeof body.version !== "number") throw errors.validationFailed([{ field: "version", reason: "required" }]);
    const cur = await this.deps.repo.getPerson(id);
    if (!cur || cur.orgId !== this.deps.orgId) throw errPersonNotFound(id);
    if (body.status !== undefined && !isMemberStatus(body.status)) {
      throw errors.validationFailed([{ field: "status", reason: "invalid" }]);
    }
    const teamIds = body.teamIds !== undefined ? await this.validateTeamIds(body.teamIds) : undefined;
    const identityUserId =
      body.identityUserId !== undefined
        ? await this.resolveIdentityLink(body.identityUserId, cur.id)
        : cur.identityUserId;
    const leaderId =
      body.leaderId !== undefined ? await this.resolveLeaderId(body.leaderId, cur.id) : cur.leaderId;
    const profile = profilePatch(body);
    const merged: PersonRow = { ...cur, ...profile };
    // 姓/名 が来たら表示名を合成し直す (空になる場合は従来どおり name / 現在値)。
    // 姓/名 を送ったら表示名は必ずそこから合成する (作成時と同じ規則・空なら 400)。
    const splitSent = "lastName" in profile || "firstName" in profile;
    const next: PersonRow = {
      ...merged,
      name: splitSent
        ? name(composeName(merged.lastName, merged.firstName))
        : body.name !== undefined ? name(body.name) : cur.name,
      roleTitle: body.roleTitle !== undefined ? optText(body.roleTitle, "roleTitle") : cur.roleTitle,
      position: body.position !== undefined ? optPosition(body.position) : cur.position,
      status: body.status ?? cur.status,
      identityUserId,
      leaderId,
      contact: body.contact !== undefined ? optText(body.contact, "contact") : cur.contact,
      sortOrder: typeof body.sortOrder === "number" ? body.sortOrder : cur.sortOrder,
      version: cur.version + 1,
      updatedAt: this.deps.now(),
    };
    const ok = await this.deps.repo.updatePerson(next, body.version, teamIds);
    if (!ok) throw errVersionConflict(id);
    await this.syncRolesForIdentities(ctx, [cur.identityUserId, next.identityUserId]);
    await this.activateLinkedIdentity(ctx, next, "member.update");
    const finalTeamIds = teamIds ?? (await this.currentTeamIds(id));
    return toMember(next, finalTeamIds);
  }

  async deleteMember(ctx: ReqCtx, id: string): Promise<void> {
    const cur = await this.deps.repo.getPerson(id);
    if (!cur || cur.orgId !== this.deps.orgId) throw errPersonNotFound(id);
    await this.deps.repo.archivePerson(id);
    await this.syncRolesForIdentities(ctx, [cur.identityUserId]);
  }

  /** 情報が足りない本人へ入力を催促する。未入力の判定は名簿の最新の行で行う。 */
  async sendProfileReminder(ctx: ReqCtx, id: string): Promise<member.SendProfileReminderResponse> {
    const cur = await this.deps.repo.getPerson(id);
    if (!cur || cur.orgId !== this.deps.orgId) throw errPersonNotFound(id);
    const send = this.deps.sendProfileReminder;
    if (!send) throw errors.upstreamUnavailable("notification");
    if (!cur.identityUserId) {
      throw errors.validationFailed([{ field: "identityUserId", reason: "not_linked" }], "アカウントが紐付いていないため催促できません");
    }
    if (cur.status === "declined") {
      throw errors.validationFailed([{ field: "status", reason: "declined" }], "辞退したメンバーには催促できません");
    }
    const missing = member.missingProfileKeys(cur);
    if (missing.length === 0) {
      throw errors.validationFailed([{ field: "profile", reason: "complete" }], "未入力の項目はありません");
    }
    const { deduplicated } = await send(ctx, {
      memberId: cur.id,
      identityUserId: cur.identityUserId,
      missing,
      today: jstDate(this.deps.now()),
    });
    return { deduplicated, missing };
  }

  // ---- identity linking (#1: bridge 組織図 <-> RBAC 真実) ----
  /**
   * Validate an identityUserId assignment for `personId`. `null` unlinks. A non-empty
   * string links, but the same account may not be linked to two 運営メンバー at once
   * (409 conflict) — the relationship is 1:1 so offboarding fan-out is unambiguous.
   */
  private async resolveIdentityLink(value: unknown, personId: string): Promise<string | null> {
    if (value === null) return null;
    if (typeof value !== "string" || value.trim().length === 0) {
      throw errors.validationFailed([{ field: "identityUserId", reason: "invalid" }]);
    }
    const id = value.trim();
    const other = await this.deps.repo.getPersonByIdentityUserId(this.deps.orgId, id);
    if (other && other.id !== personId) {
      throw new DubError("MEMBER_IDENTITY_ALREADY_LINKED", `identity user ${id} is already linked to another member`, {
        status: 409,
        details: [{ field: "identityUserId", reason: "already_linked", message: other.id }],
      });
    }
    return id;
  }

  /**
   * Validate a leaderId assignment for `personId`. `null`/empty clears it. A non-empty
   * string must reference an existing, non-archived 運営メンバー in the same org and may
   * not be the person themselves (no self-parenting). Returns the normalized id or null.
   * Note: a full cycle guard (A→B→A) is intentionally out of scope here — the 組織図 order
   * helper is cycle-safe (placed-set), and leaders are shallow in practice.
   */
  private async resolveLeaderId(value: unknown, personId: string): Promise<string | null> {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value !== "string") throw errors.validationFailed([{ field: "leaderId", reason: "invalid" }]);
    const id = value.trim();
    if (id.length === 0) return null;
    if (id === personId) throw errors.validationFailed([{ field: "leaderId", reason: "self_reference" }]);
    const leader = await this.deps.repo.getPerson(id);
    if (!leader || leader.orgId !== this.deps.orgId) {
      throw errors.validationFailed([{ field: "leaderId", reason: "unknown_member", message: id }]);
    }
    return id;
  }

  /** Link (or re-link) a member to an identity account. Optimistic-concurrency by version. */
  async linkIdentity(ctx: ReqCtx, id: string, body: member.LinkIdentityRequest): Promise<member.Member> {
    if (typeof body?.version !== "number") throw errors.validationFailed([{ field: "version", reason: "required" }]);
    const cur = await this.deps.repo.getPerson(id);
    if (!cur || cur.orgId !== this.deps.orgId) throw errPersonNotFound(id);
    const identityUserId = await this.resolveIdentityLink(body.identityUserId, cur.id);
    const next: PersonRow = { ...cur, identityUserId, version: body.version + 1, updatedAt: this.deps.now() };
    const ok = await this.deps.repo.updatePerson(next, body.version);
    if (!ok) throw errVersionConflict(id);
    await this.syncRolesForIdentities(ctx, [cur.identityUserId, identityUserId]);
    await this.activateLinkedIdentity(ctx, next, "member.link");
    return toMember(next, await this.currentTeamIds(id));
  }

  /** 参加届からのアカウント発行の対象 (api-gateway onboard-account が最初に読む)。 */
  async onboardTarget(participationId: string): Promise<member.OnboardTargetResponse> {
    const { p, person } = await this.loadOnboardTarget(participationId, null);
    return { participation: toParticipation(p), member: toMember(person, await this.currentTeamIds(person.id)) };
  }

  /** 対象を再確認してから紐付ける。同じアカウントに既に紐付いていれば成功 (再試行で冪等)。 */
  async onboardLink(ctx: ReqCtx, participationId: string, body: member.OnboardLinkRequest | null): Promise<member.Member> {
    const identityUserId = typeof body?.identityUserId === "string" ? body.identityUserId.trim() : "";
    if (!identityUserId) throw errors.validationFailed([{ field: "identityUserId", reason: "required" }]);
    const { person } = await this.loadOnboardTarget(participationId, identityUserId);
    if (person.identityUserId === identityUserId) return toMember(person, await this.currentTeamIds(person.id));
    return this.linkIdentity(ctx, person.id, { identityUserId, version: person.version });
  }

  /** 参加届に紐付いた (追加済) 名簿行で、アカウントがまだ無いこと。`linkedTo` と同じなら可。 */
  private async loadOnboardTarget(participationId: string, linkedTo: string | null): Promise<{ p: ParticipationRow; person: PersonRow }> {
    const p = await this.deps.repo.getParticipation(participationId);
    if (!p || p.orgId !== this.deps.orgId) throw errParticipationNotFound(participationId);
    if (p.reviewState !== "added" || !p.memberId) {
      throw new DubError("MEMBER_ONBOARD_NOT_ADDED", "参加届がまだ運営メンバーに追加されていません", { status: 409 });
    }
    const person = await this.deps.repo.getPerson(p.memberId);
    if (!person || person.orgId !== this.deps.orgId || person.archivedAt) throw errPersonNotFound(p.memberId);
    if (person.identityUserId && person.identityUserId !== linkedTo) {
      throw new DubError("MEMBER_ONBOARD_ALREADY_HAS_ACCOUNT", "この人には既にアカウントがあります", { status: 409 });
    }
    return { p, person };
  }

  /** Reverse lookup used by offboarding fan-out: the member linked to an identity user. */
  async getByIdentityUserId(_ctx: ReqCtx, identityUserId: string): Promise<member.Member | null> {
    const cur = await this.deps.repo.getPersonByIdentityUserId(this.deps.orgId, identityUserId);
    if (!cur) return null;
    return toMember(cur, await this.currentTeamIds(cur.id));
  }

  private async currentTeamIds(personId: string): Promise<string[]> {
    const links = await this.deps.repo.teamLinksForOrg(this.deps.orgId);
    return links.filter((l) => l.personId === personId).map((l) => l.teamId);
  }

  // ---- 参加届 (participation) ----------------------------------------------------
  /** Validate an optional team reference exists in this org; returns the id or null. */
  private async optTeamId(desiredTeamId: unknown): Promise<string | null> {
    if (desiredTeamId === undefined || desiredTeamId === null || desiredTeamId === "") return null;
    if (typeof desiredTeamId !== "string") {
      throw errors.validationFailed([{ field: "desiredTeamId", reason: "invalid" }]);
    }
    const team = await this.deps.repo.getTeam(desiredTeamId);
    if (!team || team.orgId !== this.deps.orgId) throw errTeamNotFound(desiredTeamId);
    return team.id;
  }

  /**
   * Submit a 参加届 and reflect it onto the roster, idempotently and non-destructively:
   *  - name matched (space/width-folded) against an existing member → if 招待中/検討中,
   *    promote to 追加済; merge the desired team + contact only when currently empty.
   *  - no match → create a new 追加済 member from the submission.
   * The submission row is upserted (deduped per org by normalized name).
   */
  async submitParticipation(
    ctx: ReqCtx,
    body: member.SubmitParticipationRequest,
  ): Promise<member.SubmitParticipationResponse> {
    const orgId = this.deps.orgId;
    const now = this.deps.now();
    // 人物プロフィール項目は名簿と共通のルールで正規化・検証する。
    const profile = { ...member.emptyPersonProfile(), ...profilePatch(body) };
    const { lastName, firstName, lastNameKana, firstNameKana, lastNameRomaji, firstNameRomaji } = profile;
    // 氏名: 姓/名 の分割入力を優先し、"姓 名" を合成する。旧クライアントの単一 `name` も
    // 後方互換で受ける (どちらかが揃えば OK)。合成結果が空なら name() が 400 を投げる。
    const composed = composeName(lastName, firstName);
    const displayName = name(composed.length > 0 ? composed : body.name);
    const normalized = normalizeName(displayName);
    if (normalized.length === 0) throw errors.validationFailed([{ field: "name", reason: "required" }]);
    // 振り仮名 / ローマ字: 分割を優先し合成、無ければ旧単一値。
    const nameKana = composeName(lastNameKana, firstNameKana) || optText(body.nameKana, "nameKana");
    const nameRomaji = composeName(lastNameRomaji, firstNameRomaji) || optText(body.nameRomaji, "nameRomaji");
    const contact = optText(body.contact, "contact");
    // 学校メール + Gmail は参加届では必須。
    if (profile.schoolEmail === null) throw errors.validationFailed([{ field: "schoolEmail", reason: "invalid" }]);
    if (profile.gmail === null) throw errors.validationFailed([{ field: "gmail", reason: "invalid" }]);
    const { schoolEmail, gmail } = profile;
    const desiredTeamId = await this.optTeamId(body.desiredTeamId);
    const position = optPosition(body.position);
    // この 参加届 を出したイベント (フォームの URL ?event=)。名簿へ反映した時にその運営メンバーにも入る。
    const eventId = parseEventScopeId((body as { eventId?: unknown }).eventId) ?? null;

    // 名簿への反映は管理者が一覧で確定する（B案）。提出時は 参加届 を記録するだけで、
    // roster には一切書き込まない（自動追加による重複を根絶）。再提出は既存行の
    // レビュー状態(reviewState/memberId/matchKind)を保持したまま内容だけ更新する。
    const existing = await this.deps.repo.getParticipationByNormalizedName(orgId, normalized);
    const row: ParticipationRow = {
      id: existing?.id ?? this.deps.newParticipationId(),
      orgId,
      // 未処理のうちは反映先メンバー無し。確定済みの再提出は既存の反映先を保持。
      memberId: existing?.memberId ?? null,
      ...profile,
      name: displayName,
      normalizedName: normalized,
      nameKana,
      nameRomaji,
      contact,
      schoolEmail,
      gmail,
      desiredTeamId,
      eventId,
      position,
      status: "submitted",
      // matchKind は未処理時は意味を持たない placeholder（reviewState で表示制御）。
      matchKind: existing?.matchKind ?? "created_new",
      reviewState: existing?.reviewState ?? "pending",
      submittedBy: ctx.userId,
      submittedAt: now,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.deps.repo.upsertParticipation(row);
    // 反映済みの人の再提出 (別のイベントへの参加届): 名簿にはもう居るので、そのイベントの運営メンバーにだけ入れる。
    if (row.reviewState === "added" && row.memberId && eventId) await this.enrollInEvent(ctx, eventId, row.memberId);
    const participation = toParticipation(row);
    // 参加届が届いたら管理者へ通知（best-effort・失敗しても提出は成功させる）。
    if (this.deps.notifyParticipationSubmitted) {
      try {
        await this.deps.notifyParticipationSubmitted(ctx, participation);
      } catch {
        // notifier is contracted best-effort, but guard here too so a throw never fails submit.
      }
    }
    // 既に反映済み(再提出)なら反映先メンバーをエコー、未処理なら null（B案: 提出時は反映しない）。
    const echoed = row.memberId ? await this.getMemberById(row.memberId) : null;
    return { participation, member: echoed, matchKind: row.matchKind };
  }

  private async getMemberById(id: string): Promise<member.Member | null> {
    const p = await this.deps.repo.getPerson(id);
    if (!p || p.orgId !== this.deps.orgId) return null;
    return toMember(p, await this.currentTeamIds(id));
  }

  // ---- 参加届: 突合候補 (招待中/検討中のみ) ----------------------------------------
  /** 参加届の提出者と同一人物かもしれない既存メンバーを、氏名(正規化)＋学校メール/Gmail
   *  の一致で探して候補提示する。email 一致を上位に。結合対象は招待中/検討中のみ
   *  (added は既に在籍なので結合しない)。最終確定は resolve(link) で管理者が行う。 */
  async listParticipationCandidates(
    _ctx: ReqCtx,
    participationId: string,
  ): Promise<member.ListParticipationCandidatesResponse> {
    const p = await this.deps.repo.getParticipation(participationId);
    if (!p || p.orgId !== this.deps.orgId) throw errParticipationNotFound(participationId);
    const people = await this.deps.repo.listPeople(this.deps.orgId);
    const wantEmails = new Set(
      [p.schoolEmail, p.gmail].filter((e): e is string => !!e).map((e) => e.trim().toLowerCase()),
    );
    const candidates: member.ParticipationCandidate[] = [];
    for (const m of people) {
      if (m.status !== "invited" && m.status !== "considering") continue;
      const matchedBy: Array<"email" | "name"> = [];
      const memberEmails = [m.schoolEmail, m.gmail, m.contact]
        .filter((e): e is string => !!e)
        .map((e) => e.trim().toLowerCase());
      if (memberEmails.some((e) => wantEmails.has(e))) matchedBy.push("email");
      if (normalizeName(m.name) === p.normalizedName) matchedBy.push("name");
      if (matchedBy.length === 0) continue;
      candidates.push({
        memberId: m.id,
        name: m.name,
        status: m.status,
        schoolEmail: m.schoolEmail,
        gmail: m.gmail,
        version: m.version,
        matchedBy,
      });
    }
    const rank = (c: member.ParticipationCandidate): number =>
      (c.matchedBy.includes("email") ? 2 : 0) + (c.matchedBy.includes("name") ? 1 : 0);
    candidates.sort((a, b) => rank(b) - rank(a));
    return { candidates };
  }

  // ---- 参加届: 反映確定 (管理者) --------------------------------------------------
  /** 管理者が 参加届 の名簿反映を確定する。link=既存の招待中/検討中を在籍へ昇格・結合、
   *  create=新規メンバー作成、skip=対象外、unlink=反映を取り消して未処理へ戻す。
   *  link/create のみ roster を書き換える (unlink は名簿に触れない)。 */
  async resolveParticipation(
    ctx: ReqCtx,
    participationId: string,
    body: member.ResolveParticipationRequest,
  ): Promise<member.ResolveParticipationResponse> {
    const p = await this.deps.repo.getParticipation(participationId);
    if (!p || p.orgId !== this.deps.orgId) throw errParticipationNotFound(participationId);
    const action = (body as { action?: unknown } | null)?.action;
    // link/create: the person also joins an event's 運営メンバー — the one the 参加届 was submitted
    // for, unless the reviewer picked another (eventId) or none (null).
    const rawEventId = (body as { eventId?: unknown } | null)?.eventId;
    const eventId = rawEventId === undefined ? (p.eventId ?? undefined) : parseEventScopeId(rawEventId);
    const now = this.deps.now();

    if (action === "skip") {
      const row: ParticipationRow = { ...p, memberId: null, reviewState: "skipped", updatedAt: now };
      await this.deps.repo.upsertParticipation(row);
      return { participation: toParticipation(row), member: null };
    }

    if (action === "unlink") {
      // 紐付けの解除だけ。名簿メンバーの削除・状態の巻き戻しはしない (以後の編集を壊さない)。
      // 解除後は二重紐付けガードからも外れるので、正しい相手へ link し直せる。
      const row: ParticipationRow = { ...p, memberId: null, reviewState: "pending", updatedAt: now };
      await this.deps.repo.upsertParticipation(row);
      return { participation: toParticipation(row), member: null };
    }

    if (action === "link") {
      const memberId = optText((body as { memberId?: unknown }).memberId, "memberId");
      if (!memberId) throw errors.validationFailed([{ field: "memberId", reason: "required" }]);
      const expectedVersion = (body as { expectedVersion?: unknown }).expectedVersion;
      if (typeof expectedVersion !== "number") {
        throw errors.validationFailed([{ field: "expectedVersion", reason: "required" }]);
      }
      const target = await this.deps.repo.getPerson(memberId);
      if (!target || target.orgId !== this.deps.orgId) throw errPersonNotFound(memberId);
      // 整合ガード: 同一メンバーを別の 参加届 に二重紐付けしない（1メンバー=1反映元）。
      const others = await this.deps.repo.listParticipations(this.deps.orgId);
      const clash = others.find((o) => o.id !== p.id && o.memberId === memberId && o.reviewState === "added");
      if (clash) {
        throw new DubError(
          "MEMBER_PARTICIPATION_ALREADY_LINKED",
          `member ${memberId} is already linked to another 参加届`,
          { status: 409, details: [{ field: "memberId", reason: "already_linked", message: clash.id }] },
        );
      }
      const resolved = await this.promoteFromParticipation(ctx, target, p, expectedVersion);
      await this.enrollInEvent(ctx, eventId, resolved.id);
      const row: ParticipationRow = {
        ...p,
        memberId: resolved.id,
        matchKind: "linked_existing",
        reviewState: "added",
        updatedAt: now,
      };
      await this.deps.repo.upsertParticipation(row);
      return { participation: toParticipation(row), member: resolved };
    }

    if (action === "create") {
      const resolved = await this.createMemberFromParticipation(ctx, p);
      await this.enrollInEvent(ctx, eventId, resolved.id);
      const row: ParticipationRow = {
        ...p,
        memberId: resolved.id,
        matchKind: "created_new",
        reviewState: "added",
        updatedAt: now,
      };
      await this.deps.repo.upsertParticipation(row);
      return { participation: toParticipation(row), member: resolved };
    }

    throw errors.validationFailed([{ field: "action", reason: "invalid" }]);
  }

  /** desiredTeamId が今も実在すれば返す (削除済みは無視)。link/create 時の結合に使う。 */
  private async liveDesiredTeamId(desiredTeamId: string | null): Promise<string | null> {
    if (!desiredTeamId) return null;
    const t = await this.deps.repo.getTeam(desiredTeamId);
    return t && t.orgId === this.deps.orgId ? t.id : null;
  }

  /** 既存メンバー(招待中/検討中想定)を在籍(added)へ昇格し、参加届の内容を非破壊マージする。
   *  空欄のみ埋め、希望チームを追加する。楽観ロック(expectedVersion)で衝突は 409。 */
  private async promoteFromParticipation(
    ctx: ReqCtx,
    match: PersonRow,
    p: ParticipationRow,
    expectedVersion: number,
  ): Promise<member.Member> {
    const desiredTeamId = await this.liveDesiredTeamId(p.desiredTeamId);
    const currentTeamIds = await this.currentTeamIds(match.id);
    const mergedTeamIds =
      desiredTeamId && !currentTeamIds.includes(desiredTeamId)
        ? [...currentTeamIds, desiredTeamId]
        : currentTeamIds;
    const promote = match.status === "invited" || match.status === "considering";
    const next: PersonRow = {
      ...match,
      status: promote ? "added" : match.status,
      // 非破壊: 人物プロフィール項目は空欄のみ参加届で補完 (contact 未設定は学校メール)。
      ...fillEmptyProfile(match, profileOf(p)),
      contact: match.contact ?? p.schoolEmail,
      // 役職も非破壊: 名簿が未設定のときだけ参加届の値を入れる (管理者の訂正を上書きしない)。
      position: match.position ?? p.position,
      version: match.version + 1,
      updatedAt: this.deps.now(),
    };
    const ok = await this.deps.repo.updatePerson(next, expectedVersion, mergedTeamIds);
    if (!ok) throw errVersionConflict(match.id);
    await this.syncRolesForIdentities(ctx, [next.identityUserId]);
    await this.activateLinkedIdentity(ctx, next, "participation.link");
    return toMember(next, mergedTeamIds);
  }

  /** 参加届の内容から新規の在籍(added)メンバーを作成する。 */
  private async createMemberFromParticipation(ctx: ReqCtx, p: ParticipationRow): Promise<member.Member> {
    const orgId = this.deps.orgId;
    const now = this.deps.now();
    const desiredTeamId = await this.liveDesiredTeamId(p.desiredTeamId);
    const teamIds = desiredTeamId ? [desiredTeamId] : [];
    const row: PersonRow = {
      id: this.deps.newMemberId(),
      orgId,
      ...profileOf(p),
      name: p.name,
      roleTitle: null,
      position: p.position,
      status: "added",
      identityUserId: null,
      leaderId: null,
      contact: p.contact ?? p.schoolEmail,
      sortOrder: (await this.deps.repo.maxPersonSortOrder(orgId)) + SORT_ORDER_GAP,
      version: 1,
      archivedAt: null,
      createdBy: ctx.userId,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repo.createPerson(row, teamIds);
    return toMember(row, teamIds);
  }

  async listParticipations(_ctx: ReqCtx): Promise<member.ListParticipationsResponse> {
    const rows = await this.deps.repo.listParticipations(this.deps.orgId);
    return { participations: rows.map(toParticipation) };
  }

  // ---- self 参加届 (アカウント設定 → 参加情報) -------------------------------------
  // The signed-in 運営 member reads/edits their OWN 参加届 (session-scoped — the gateway
  // forwards their identity userId as x-dub-user-id). Resolved via the identity link to
  // their member_people row, so edits round-trip to the real roster (実DB) and survive a
  // reload — distinct from the admin submit/review pipeline (submitParticipation).
  // 運営での情報 (役割/ステータス/チーム/リーダー) は名簿と同じ行から読み取り専用で返す。
  private async toSelfParticipation(p: PersonRow): Promise<member.SelfParticipation> {
    const [teams, links, leader] = await Promise.all([
      this.deps.repo.listTeams(p.orgId),
      this.deps.repo.teamLinksForOrg(p.orgId),
      p.leaderId ? this.deps.repo.getPerson(p.leaderId) : Promise.resolve(null),
    ]);
    const mine = new Set(links.filter((l) => l.personId === p.id).map((l) => l.teamId));
    return {
      ...member.pickPersonProfile(toMember(p, [])),
      contact: p.contact,
      operations: {
        name: p.name,
        roleTitle: p.roleTitle,
        position: p.position,
        status: p.status,
        teams: teams.filter((t) => mine.has(t.id)).map((t) => ({ id: t.id, name: t.name, color: t.color })),
        leaderName: leader && !leader.archivedAt ? leader.name : null,
      },
    };
  }

  /** The signed-in user's OWN roster entry, resolved via their identity link to a
   *  member_people row. All-null (operations null) when the caller has no linked entry yet. */
  async getSelfParticipation(identityUserId: string): Promise<member.SelfParticipation> {
    const p = await this.deps.repo.getPersonByIdentityUserId(this.deps.orgId, identityUserId);
    return p ? this.toSelfParticipation(p) : { ...member.emptyPersonProfile(), contact: null, operations: null };
  }

  /** Fold a self patch onto a PersonRow: profile fields (共通ルールで検証) + 連絡先 only.
   *  運営の項目 (役割/ステータス/チーム/リーダー) は本人からは変えられないので無視する。 */
  private applySelfPatch(base: PersonRow, patch: member.SelfParticipationUpdateRequest): PersonRow {
    const next: PersonRow = { ...base, ...profilePatch(patch) };
    if (patch.contact !== undefined) next.contact = optText(patch.contact, "contact");
    return next;
  }

  /** Patch the signed-in user's OWN 参加届. Updates the caller's linked member_people row
   *  (optimistic version). When the caller has no linked roster entry yet, creates one
   *  (追加済) linked to their identity account, seeded from the patch — so a signed-in
   *  member's 参加情報 always has a durable home. TODO(本番課題): prefer linking to an
   *  existing 招待中 entry (name/email突合) over creating a fresh row. */
  async updateSelfParticipation(
    ctx: ReqCtx,
    identityUserId: string,
    patch: member.SelfParticipationUpdateRequest,
  ): Promise<member.SelfParticipation> {
    const orgId = this.deps.orgId;
    const cur = await this.deps.repo.getPersonByIdentityUserId(orgId, identityUserId);
    if (cur) {
      const applied = this.applySelfPatch(cur, patch);
      const composed = composeName(applied.lastName, applied.firstName);
      const next: PersonRow = {
        ...applied,
        // keep the composed "姓 名" name in sync when 姓/名 changed; never blank it out.
        name: composed || cur.name,
        version: cur.version + 1,
        updatedAt: this.deps.now(),
      };
      const ok = await this.deps.repo.updatePerson(next, cur.version);
      if (!ok) throw errVersionConflict(cur.id);
      return await this.toSelfParticipation(next);
    }

    // No linked roster entry yet — create one linked to the caller's identity account.
    const now = this.deps.now();
    const blank: PersonRow = {
      id: this.deps.newMemberId(),
      orgId,
      ...member.emptyPersonProfile(),
      name: "",
      roleTitle: null,
      position: null,
      status: "added",
      identityUserId,
      leaderId: null,
      contact: null,
      sortOrder: (await this.deps.repo.maxPersonSortOrder(orgId)) + SORT_ORDER_GAP,
      version: 1,
      archivedAt: null,
      createdBy: ctx.userId,
      createdAt: now,
      updatedAt: now,
    };
    const seed = this.applySelfPatch(blank, patch);
    const composed = composeName(seed.lastName, seed.firstName);
    const fallbackLocal = (seed.gmail ?? seed.schoolEmail ?? "").split("@")[0] ?? "";
    const row: PersonRow = { ...seed, name: (composed || fallbackLocal || "メンバー").slice(0, MAX_NAME_LEN) };
    await this.deps.repo.createPerson(row, []);
    return await this.toSelfParticipation(row);
  }

  // ---- オンボーディング案内 -------------------------------------------------------
  // 管理者が編集し、公開ページ (gateway GET /public/onboarding → internal) がそのまま表示する。
  // 公開前提の案内文なので、読み取りは管理画面と公開ページで同じ応答を返す。

  async listOnboardingItems(): Promise<member.ListOnboardingItemsResponse> {
    const rows = await this.deps.repo.listOnboardingItems(this.deps.orgId);
    return { items: rows.map(toOnboardingItem) };
  }

  /** 案内一式 (項目 + チームの選択肢 + ミーティング)。削除済みチームの案内は落とす。 */
  async getOnboardingGuide(): Promise<member.OnboardingGuide> {
    const orgId = this.deps.orgId;
    const [{ items }, teams, meetings] = await Promise.all([
      this.listOnboardingItems(),
      this.deps.repo.listTeams(orgId),
      this.listOnboardingMeetings(),
    ]);
    return {
      items,
      teams: teams.map((t) => ({ id: t.id, name: t.name, color: t.color })),
      meetings,
    };
  }

  private async listOnboardingMeetings(): Promise<member.OnboardingMeeting[]> {
    const orgId = this.deps.orgId;
    const [rows, teams] = await Promise.all([
      this.deps.repo.listOnboardingMeetings(orgId),
      this.deps.repo.listTeams(orgId),
    ]);
    const order = new Map(teams.map((t, i) => [t.id, i]));
    return rows
      .filter((r) => r.teamId === null || order.has(r.teamId))
      .sort((a, b) => (a.teamId === null ? -1 : b.teamId === null ? 1 : order.get(a.teamId)! - order.get(b.teamId)!))
      .map((r) => ({ teamId: r.teamId, schedule: r.schedule, url: r.url, updatedAt: r.updatedAt }));
  }

  /** ミーティング案内を保存 (teamId ごとに上書き)。schedule が空なら削除。 */
  async saveOnboardingMeeting(ctx: ReqCtx, body: unknown): Promise<member.SaveOnboardingMeetingResponse> {
    const raw = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const { value, errors: bad } = member.parseOnboardingMeetingInput(raw);
    if (bad.length > 0) throw errors.validationFailed(bad.map((field) => ({ field, reason: "invalid" })));
    const orgId = this.deps.orgId;
    if (value.teamId !== null) {
      const team = await this.deps.repo.getTeam(value.teamId);
      if (!team || team.orgId !== orgId) throw errTeamNotFound(value.teamId);
    }
    if (value.schedule === null) {
      await this.deps.repo.deleteOnboardingMeeting(orgId, value.teamId);
    } else {
      const row: OnboardingMeetingRow = {
        orgId,
        teamId: value.teamId,
        schedule: value.schedule,
        url: value.url,
        updatedBy: ctx.userId,
        updatedAt: this.deps.now(),
      };
      await this.deps.repo.upsertOnboardingMeeting(row);
    }
    return { meetings: await this.listOnboardingMeetings() };
  }

  async createOnboardingItem(ctx: ReqCtx, body: unknown): Promise<member.OnboardingItem> {
    const input = onboardingInput(body, false);
    const orgId = this.deps.orgId;
    const existing = await this.deps.repo.listOnboardingItems(orgId);
    if (existing.length >= MAX_ONBOARDING_ITEMS) {
      throw errors.validationFailed([{ field: "items", reason: "too_many" }]);
    }
    const now = this.deps.now();
    const last = existing[existing.length - 1];
    const row: OnboardingItemRow = {
      id: this.deps.newOnboardingItemId(),
      orgId,
      title: input.title as string,
      description: input.description ?? null,
      url: input.url ?? null,
      sortOrder: (last?.sortOrder ?? 0) + SORT_ORDER_GAP,
      createdBy: ctx.userId,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repo.createOnboardingItem(row);
    return toOnboardingItem(row);
  }

  async updateOnboardingItem(_ctx: ReqCtx, id: string, body: unknown): Promise<member.OnboardingItem> {
    const cur = await this.deps.repo.getOnboardingItem(id);
    if (!cur || cur.orgId !== this.deps.orgId) throw errOnboardingItemNotFound(id);
    const input = onboardingInput(body, true);
    const next: OnboardingItemRow = {
      ...cur,
      title: input.title ?? cur.title,
      description: input.description !== undefined ? input.description : cur.description,
      url: input.url !== undefined ? input.url : cur.url,
      updatedAt: this.deps.now(),
    };
    const ok = await this.deps.repo.updateOnboardingItem(next);
    if (!ok) throw errOnboardingItemNotFound(id);
    return toOnboardingItem(next);
  }

  async deleteOnboardingItem(_ctx: ReqCtx, id: string): Promise<void> {
    const cur = await this.deps.repo.getOnboardingItem(id);
    if (!cur || cur.orgId !== this.deps.orgId) throw errOnboardingItemNotFound(id);
    await this.deps.repo.deleteOnboardingItem(id);
  }

  /** 並び替え。ids は現在の全項目の並べ替え（過不足・重複は 400）。途中で他の管理者が
   *  追加/削除していた場合も 400 になり、クライアントは再取得してやり直す。 */
  async reorderOnboardingItems(_ctx: ReqCtx, body: unknown): Promise<member.ListOnboardingItemsResponse> {
    const ids = (body as { ids?: unknown } | null)?.ids;
    const current = await this.deps.repo.listOnboardingItems(this.deps.orgId);
    const known = new Set(current.map((r) => r.id));
    const valid =
      Array.isArray(ids) &&
      ids.length === current.length &&
      new Set(ids).size === ids.length &&
      ids.every((x) => typeof x === "string" && known.has(x));
    if (!valid) throw errors.validationFailed([{ field: "ids", reason: "invalid" }]);
    const orders = (ids as string[]).map((id, i) => ({ id, sortOrder: (i + 1) * SORT_ORDER_GAP }));
    await this.deps.repo.setOnboardingSortOrders(orders, this.deps.now());
    return this.listOnboardingItems();
  }
}

/** 参加届の人物項目 (旧データの空文字メールは null に寄せる)。 */
function profileOf(p: member.PersonProfile): member.PersonProfile {
  const out = member.pickPersonProfile(p) as unknown as Record<string, unknown>;
  for (const k of member.PERSON_PROFILE_KEYS) if (out[k] === "") out[k] = null;
  return out as unknown as member.PersonProfile;
}

/** 名簿側の空欄だけを参加届の値で埋めた PersonProfile。 */
function fillEmptyProfile(base: member.PersonProfile, from: member.PersonProfile): member.PersonProfile {
  const out = member.pickPersonProfile(base);
  for (const k of member.PERSON_PROFILE_KEYS) {
    if (out[k] == null) (out as unknown as Record<string, unknown>)[k] = from[k];
  }
  return out;
}
