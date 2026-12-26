// Service-local types. Wire entity/DTO types come frozen from @dub/types (event
// namespace); we define ONLY what the frozen package does not carry:
//   - internal row models (carry created_by, absent from the wire types)
//   - action request/response shapes (frozen event.ts defines DubAction but no
//     action request contracts) + participants response.
import type { common, event, auditLog } from "@dub/types";
import type { PermissionGranter } from "@dub/policy-gate";
import type { DubEventName, DubEventPayloadMap } from "@dub/events";

// ---- internal persistence rows (superset of wire types; created_by is internal) ----
export interface EventRow {
  id: common.EventId;
  orgId: common.OrgId;
  title: string;
  description: string | null;
  phase: event.EventPhase;
  startsAt: common.ISODateTime | null;
  endsAt: common.ISODateTime | null;
  /** 会場 / 定員 — structured, source of truth (0005). Optional so old literals compile. */
  venue?: string | null;
  capacity?: number | null;
  archivedAt: common.ISODateTime | null;
  version: number;
  createdBy: common.UserId;
  createdAt: common.ISODateTime;
  updatedAt: common.ISODateTime;
}

export interface ActionRow {
  id: common.ActionId;
  eventId: common.EventId;
  kind: string;
  title: string;
  sortOrder: number;
  archivedAt: common.ISODateTime | null;
  version: number;
  createdBy: common.UserId;
  createdAt: common.ISODateTime;
  updatedAt: common.ISODateTime;
}

// ---- action request/response contracts (service-local; not in frozen @dub/types) ----
export interface CreateActionRequest {
  kind: string;
  title: string;
  sortOrder?: number;
}
export interface UpdateActionRequest extends common.Versioned {
  kind?: string;
  title?: string;
  sortOrder?: number;
}
export interface ListActionsQuery extends common.CursorQuery {
  kind?: string;
  includeArchived?: boolean;
}
export type ListActionsResponse = common.Paginated<event.DubAction>;

export interface ListParticipantsResponse {
  userIds: common.UserId[];
}

// ---- event details ("何でも貯める" free-form per-event store; service-local) ----
// A single flexible document per event, stored as one row (event_id PK) holding a
// JSON `data` blob + an optimistic `version`. New fields need NO migration — they
// just extend EventDetailsData. Kept OUT of the frozen @dub/types event contract on
// purpose (additive, service-owned), mirroring how actions define their own
// request/response shapes above.
export interface EventDetailLink {
  label: string;
  url: string;
}
export interface EventDetailContact {
  label: string;
  value: string;
}
/** タイムテーブル項目 — one row of the day-of schedule. */
export interface EventScheduleItem {
  time: string;
  title: string;
  note: string;
}
/** 登壇者・ゲスト — a speaker / guest entry. */
export interface EventSpeaker {
  name: string;
  role: string;
  topic: string;
}
/** 協賛・スポンサー — a sponsor entry with tier + negotiation status. */
export interface EventSponsor {
  name: string;
  tier: string;
  status: string;
}
/** 準備チェックリスト項目 — a prep task with a done flag. */
export interface EventChecklistItem {
  label: string;
  done: boolean;
}
export interface EventDetailsData {
  /** 概要 — a short summary shown at the top of the event app. */
  overview: string;
  /** 会場 — venue / location free text. */
  venue: string;
  /** アクセス — 交通・最寄り駅・駐車場など. */
  access: string;
  /** 定員・参加予定人数 — capacity / expected headcount free text. */
  capacity: string;
  /** 持ち物・服装 — what staff/attendees should bring / dress code. */
  belongings: string;
  /** 予算・収支メモ — budget / cost notes. */
  budget: string;
  /** 当日運営フロー — day-of operations flow / responsibilities. */
  operations: string;
  /** メモ — free-form running notes (markdown-ish plain text). */
  memo: string;
  /** タイムテーブル — ordered day-of schedule. */
  schedule: EventScheduleItem[];
  /** 登壇者・ゲスト — speakers / guests. */
  speakers: EventSpeaker[];
  /** 協賛・スポンサー — sponsors. */
  sponsors: EventSponsor[];
  /** 準備チェックリスト — prep checklist. */
  checklist: EventChecklistItem[];
  /** 重要リンク — labelled URLs (agenda, drive folder, form, …). */
  links: EventDetailLink[];
  /** 連絡先 — labelled contacts (person, channel, phone, …). */
  contacts: EventDetailContact[];
}

// Internal row (superset: carries updatedBy, absent from the response).
export interface EventDetailsRow {
  eventId: common.EventId;
  data: EventDetailsData;
  version: number;
  updatedBy: common.UserId;
  updatedAt: common.ISODateTime;
}

// Wire response. version 0 + updatedAt null => never saved yet (defaults returned).
export interface EventDetailsResponse {
  eventId: common.EventId;
  data: EventDetailsData;
  version: number;
  updatedAt: common.ISODateTime | null;
}

export interface SaveEventDetailsRequest {
  data: Partial<EventDetailsData>;
  version: number;
}

// ---- event section layout (shared, org/event-scoped D&D customization) ----
// Which detail sections (重要リンク / 連絡先 / 概要 / ...) are shown, hidden, and in
// what order. ONE layout per event, shared by every viewer (unlike a per-user
// dashboard) — editable only by event:write roles (admin/organizer/maintainer),
// viewed read-only by everyone else. Kept as its own row/table (not folded into
// EventDetailsData) so a layout reorder never races a content edit's optimistic
// version lock.
export interface EventSectionLayoutData {
  /** Full preferred order of section ids. Ids absent fall back to catalog order. */
  order: string[];
  /** Section ids currently hidden from the resting (non-edit) view. */
  hidden: string[];
}

export interface EventSectionLayoutRow {
  eventId: common.EventId;
  data: EventSectionLayoutData;
  version: number;
  updatedBy: common.UserId;
  updatedAt: common.ISODateTime;
}

// Wire response. version 0 + updatedAt null => never saved yet (default layout).
export interface EventSectionLayoutResponse {
  eventId: common.EventId;
  data: EventSectionLayoutData;
  version: number;
  updatedAt: common.ISODateTime | null;
}

export interface SaveEventSectionLayoutRequest {
  data: EventSectionLayoutData;
  version: number;
}

// ---- event page layout (free block-editor doc for the event hub page) ----
// The "イベント編集" block canvas (しおり UI) lets an organiser lay out the event
// page freely (text / heading / checklist / image / calendar / timetable / map
// blocks on a 4-column grid). ONE doc per event, shared by every viewer — editable
// only by event:write roles, viewed read-only by everyone else. Stored as one row
// (event_id PK) holding the doc JSON + an optimistic `version`, mirroring
// event_event_section_layout. The backend treats the block list as OPAQUE (the block
// schema lives in the frontend, like the section catalog): it only bounds `blocks`
// to an array + carries `version`/`updatedAt`, so a frontend block-type change never
// needs a migration here.
export interface EventPageLayoutData {
  /** Doc schema version (frontend BlockDoc.version); stored as-is. */
  version: number;
  /** The ordered block list — opaque to the backend (frontend owns the shape). */
  blocks: unknown[];
  /** Frontend-supplied last-edit timestamp (ISO); informational. */
  updatedAt: string;
}

export interface EventPageLayoutRow {
  eventId: common.EventId;
  data: EventPageLayoutData;
  version: number;
  updatedBy: common.UserId;
  updatedAt: common.ISODateTime;
}

// Wire response. version 0 + updatedAt null => never saved yet (empty doc).
export interface EventPageLayoutResponse {
  eventId: common.EventId;
  data: EventPageLayoutData;
  version: number;
  updatedAt: common.ISODateTime | null;
}

export interface SaveEventPageLayoutRequest {
  data: EventPageLayoutData;
  version: number;
}

// ---- イベント ADR（運営の決定記録・T-1240）----
// 状態は3つ：draft（下書き。差し戻しも draft に戻る）→ submitted（提出済み・本文は固定）→
// decided（確定・本文は変えない）。確定後の置き換えは新しい ADR（supersedesId）で行う。
export type AdrStatus = "draft" | "submitted" | "decided";
export interface AdrRow {
  id: string;
  eventId: common.EventId;
  /** イベントごとの連番（1 から）。表示の番号は画面側で作る。 */
  seq: number;
  /** Drive にある元の番号（ADR-3001 など）。無くてよい。 */
  originalNo: string | null;
  title: string;
  status: AdrStatus;
  /** 決めたこと */
  decision: string;
  /** 理由 */
  reason: string;
  /** Markdown の本文（背景・選択肢・トレードオフ・未決事項など） */
  body: string;
  authorId: common.UserId;
  approverId: common.UserId | null;
  supersedesId: string | null;
  submittedAt: common.ISODateTime | null;
  decidedAt: common.ISODateTime | null;
  decidedBy: common.UserId | null;
  version: number;
  createdAt: common.ISODateTime;
  updatedAt: common.ISODateTime;
}
export interface AdrRevisionRow {
  adrId: string;
  rev: number;
  kind: "submit" | "decide";
  snapshot: Record<string, unknown>;
  createdBy: common.UserId;
  createdAt: common.ISODateTime;
}
export interface AdrDecisionRow {
  id: string;
  adrId: string;
  outcome: "approved" | "returned";
  reason: string | null;
  decidedBy: common.UserId;
  decidedAt: common.ISODateTime;
}
export interface CreateAdrRequest {
  title: string;
  decision?: string;
  reason?: string;
  body?: string;
  originalNo?: string | null;
  supersedesId?: string | null;
}
export interface UpdateAdrRequest extends common.Versioned {
  title?: string;
  decision?: string;
  reason?: string;
  body?: string;
  originalNo?: string | null;
}
export interface SubmitAdrRequest extends common.Versioned {
  /** 承認者。省略なら提出済みの承認者（なければ 422）。 */
  approverId?: string;
}
export interface DecideAdrRequest extends common.Versioned {
  /** 差し戻しのときは必須。 */
  reason?: string;
}
export interface AdrResponse extends Omit<AdrRow, "createdAt" | "updatedAt"> {
  createdAt: common.ISODateTime;
  updatedAt: common.ISODateTime;
  /** 判断の記録（古い順）。詳細（GET /adrs/:id）にだけ付く。 */
  decisions?: AdrDecisionRow[];
}
export interface ListAdrsQuery {
  status?: AdrStatus;
}
export interface ListAdrsResponse {
  items: AdrResponse[];
}

// ---- pagination keyset ----
export interface Keyset {
  // For events sort=startsAt, `s` is the last starts_at (null sorts last).
  // For actions (ordered by sort_order), `n` is the last sort_order. `id` breaks ties.
  s?: string | null;
  n?: number;
  id: string;
}

// ---- injected dependencies (enables full HTTP-level tests with fakes) ----
export interface EventPublisher {
  publish<N extends DubEventName>(
    name: N,
    payload: DubEventPayloadMap[N],
    ctx: { requestId: string; actorId: string | null },
  ): Promise<void>;
}

export interface AuditSink {
  record(input: auditLog.AuditRecordInput): Promise<void>;
}

/**
 * Layer 2 of the split `@dub/policy-gate` prescribes (gate.ts "RESOURCE SCOPE IS PART OF
 * THAT"): the INSTANCE-level authorization question the static POLICY_TABLE cannot ask —
 * "does the caller hold <permission> *on this event*?" — answered where the row is loaded.
 *
 * Only ONE call site needs it: the backward phase transition in `EventService.updateEvent`
 * demands `event:admin`, a key the table does NOT require on `PATCH /events/:id` (the demand
 * depends on the request body), so this really does decide requests rather than re-asking a
 * question the gate already answered. Everything else in this service is a plain key check
 * and therefore belongs in POLICY_TABLE — do not add permission checks here.
 *
 * Subset of @dub/auth-client's AuthClient; tests inject a fake.
 */
export interface ScopedAuthz {
  hasPermission(
    userId: common.UserId,
    orgId: common.OrgId,
    query: import("@dub/types").identity.AuthzQuery,
  ): Promise<boolean>;
  /** Several keys in ONE call (the gate's event-scoped follow-up). Throws when identity is unreachable. */
  checkPermissions(
    req: import("@dub/types").identity.AuthzCheckRequest,
  ): Promise<import("@dub/types").identity.AuthzCheckResponse>;
}

export interface TaskClient {
  // Read-only participant synthesis: assignee userIds of the event's tasks.
  listAssigneeIds(ctx: { requestId: string; userId?: string }, eventId: common.EventId): Promise<common.UserId[]>;
}

export interface EventRepo {
  createEvent(row: EventRow): Promise<void>;
  getEvent(id: common.EventId): Promise<EventRow | null>;
  listEvents(q: {
    orgId: common.OrgId;
    phase?: event.EventPhase;
    startsAfter?: string;
    sort?: "startsAt";
    includeArchived: boolean;
    limit: number;
    after?: Keyset;
  }): Promise<EventRow[]>;
  // Optimistic write: UPDATE ... WHERE id=? AND version=expectedVersion. Returns
  // false when no row matched (version conflict / not found).
  updateEvent(next: EventRow, expectedVersion: number): Promise<boolean>;

  createAction(row: ActionRow): Promise<void>;
  getAction(id: common.ActionId): Promise<ActionRow | null>;
  listActions(q: {
    eventId: common.EventId;
    kind?: string;
    includeArchived: boolean;
    limit: number;
    after?: Keyset;
  }): Promise<ActionRow[]>;
  updateAction(next: ActionRow, expectedVersion: number): Promise<boolean>;
  // For EventDetail (GET /events/:id) — non-archived, ordered by sort_order, capped.
  actionsForEvent(eventId: common.EventId, cap: number): Promise<ActionRow[]>;
  maxSortOrder(eventId: common.EventId): Promise<number>;

  // Free-form per-event detail store. null => no row yet (caller returns defaults).
  getEventDetails(eventId: common.EventId): Promise<EventDetailsRow | null>;
  // Optimistic upsert: expectedVersion 0 inserts (fails if a row already exists),
  // >0 updates WHERE version=expectedVersion. Returns false on conflict/mismatch.
  upsertEventDetails(next: EventDetailsRow, expectedVersion: number): Promise<boolean>;

  // Shared event/org-scoped section layout (order + hidden). null => no row yet
  // (caller returns the default layout: catalog order, nothing hidden).
  getEventSectionLayout(eventId: common.EventId): Promise<EventSectionLayoutRow | null>;
  // Same optimistic upsert contract as upsertEventDetails.
  upsertEventSectionLayout(next: EventSectionLayoutRow, expectedVersion: number): Promise<boolean>;

  // Free block-editor doc for the event hub page ("イベント編集"). null => no row yet
  // (caller returns an empty doc). Same optimistic upsert contract as the two above.
  getEventPageLayout(eventId: common.EventId): Promise<EventPageLayoutRow | null>;
  upsertEventPageLayout(next: EventPageLayoutRow, expectedVersion: number): Promise<boolean>;

  // イベント ADR。seq は INSERT と同時に採番（MAX+1・1 文）して返す。
  createAdr(row: Omit<AdrRow, "seq">): Promise<AdrRow>;
  getAdr(id: string): Promise<AdrRow | null>;
  listAdrs(q: { eventId: common.EventId; status?: AdrStatus }): Promise<AdrRow[]>;
  /** 楽観ロック：WHERE id=? AND version=expectedVersion。合わなければ false。 */
  updateAdr(next: AdrRow, expectedVersion: number): Promise<boolean>;
  addAdrRevision(row: AdrRevisionRow): Promise<void>;
  addAdrDecision(row: AdrDecisionRow): Promise<void>;
  listAdrDecisions(adrId: string): Promise<AdrDecisionRow[]>;
  nextAdrRev(adrId: string): Promise<number>;

  // Per-event enabled apps. null => never configured (caller resolves to every app).
  getEventApps(eventId: common.EventId): Promise<EventAppsRow | null>;
  // Full replace (last write wins; the set is small and edited by one toggle list).
  putEventApps(row: EventAppsRow): Promise<void>;
}

// ---- per-event enabled apps (0007) ----
/** One stored setting. No row = legacy event = every app enabled. */
export interface EventAppsRow {
  eventId: common.EventId;
  apps: string[];
  updatedBy: common.UserId;
  updatedAt: common.ISODateTime;
}

export interface AppDeps {
  repo: EventRepo;
  /**
   * Layer 1: the `PermissionGranter` port POLICY_TABLE is enforced through — "which of these
   * keys does the caller hold org-wide?". Passed straight to `policyGate` in app.ts.
   */
  authz: PermissionGranter;
  /** Layer 2: the one event-scoped, body-dependent assertion (see ScopedAuthz). */
  scopedAuthz: ScopedAuthz;
  publisher: EventPublisher;
  audit: AuditSink;
  taskClient: TaskClient;
  orgId: common.OrgId;
  now: () => string;
  newEventId: () => common.EventId;
  newActionId: () => common.ActionId;
  newAdrId: () => string;
  /** AI digest + Q&A (#879). Absent => feature OFF (same as enabled:false). */
  digest?: import("./digest/types").DigestDeps;
}
