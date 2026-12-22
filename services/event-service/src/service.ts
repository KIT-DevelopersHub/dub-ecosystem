// Business logic for events & actions. Pure of HTTP: takes parsed inputs + a
// request context, throws DubError, returns frozen wire DTOs. The Hono app is a
// thin adapter over this.
import { DubError, CommonErrorCodes, errors } from "@dub/errors";
import { event as eventNs } from "@dub/types";
import { validateSaveEventAppsRequest } from "@dub/validation";
import type { common, event, auditLog } from "@dub/types";
import type {
  AppDeps,
  EventRow,
  ActionRow,
  CreateActionRequest,
  UpdateActionRequest,
  ListActionsResponse,
  ListParticipantsResponse,
  EventDetailsRow,
  EventDetailsResponse,
  SaveEventDetailsRequest,
  EventSectionLayoutRow,
  EventSectionLayoutResponse,
  SaveEventSectionLayoutRequest,
  EventPageLayoutRow,
  EventPageLayoutResponse,
  SaveEventPageLayoutRequest,
  EventAppsRow,
  Keyset,
} from "./types";
import { ProviderOfflineError } from "./digest/types";
import { redactPii, safeText } from "./digest/pii";
import { collectAll, eventFacts, MAX_DIGEST_LINES, runDigest } from "./digest/runner";
import { mapActions, mapEvent } from "./digest/collectors";
import { findDiscrepancies } from "./digest/discrepancy";
import {
  isValidPhaseTransition,
  phaseTransitionNeedsAdmin,
  toDubEvent,
  toDubAction,
  toEventSummary,
  toEventDetail,
  normalizeVenue,
  normalizeCapacity,
  encodeCursor,
  decodeCursor,
  normalizeEventDetails,
  EMPTY_EVENT_DETAILS,
  normalizeEventSectionLayout,
  EMPTY_EVENT_SECTION_LAYOUT,
  normalizeEventPageLayout,
  EMPTY_EVENT_PAGE_LAYOUT,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  INCLUDE_ACTIONS_CAP,
  SORT_ORDER_GAP,
} from "./domain";

const errDigestDisabled = (): DubError =>
  new DubError("EVENT_AI_DIGEST_DISABLED", "AI digest is disabled", { status: 409 });
const errProviderOffline = (): DubError =>
  new DubError("EVENT_AI_PROVIDER_OFFLINE", "AI provider (Mac mini) is offline", { status: 503 });

export interface ReqCtx {
  requestId: string;
  userId: common.UserId;
}

// ---- error factories (service-specific codes; SCREAMING_SNAKE, D7) ----
const errInvalidPhase = (from: event.EventPhase, to: event.EventPhase): DubError =>
  new DubError("EVENT_INVALID_PHASE_TRANSITION", `Invalid phase transition ${from} -> ${to}`, {
    status: 400,
    details: { from, to },
  });
const errArchivedImmutable = (id: string): DubError =>
  new DubError("EVENT_ARCHIVED_IMMUTABLE", `Resource is archived and immutable: ${id}`, { status: 409 });
const errVersionConflict = (id: string): DubError =>
  new DubError("EVENT_VERSION_CONFLICT", `Version conflict for ${id}`, { status: 409 });

function requireLimit(raw?: number): number {
  if (raw === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(raw) || raw < 1 || raw > MAX_LIMIT) {
    throw errors.validationFailed([{ field: "limit", reason: raw > MAX_LIMIT ? "too_large" : "invalid" }]);
  }
  return raw;
}

function venueOrThrow(v: unknown): string | null {
  const r = normalizeVenue(v);
  if (r === "invalid") throw errors.validationFailed([{ field: "venue", reason: "invalid" }]);
  return r;
}
function capacityOrThrow(v: unknown): number | null {
  const r = normalizeCapacity(v);
  if (r === "invalid") throw errors.validationFailed([{ field: "capacity", reason: "invalid" }]);
  return r;
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw errors.validationFailed([{ field, reason: "required" }]);
  }
  return value;
}

export class EventService {
  constructor(private readonly deps: AppDeps) {}

  private async auditWrite(
    ctx: ReqCtx,
    action: string,
    resourceType: string,
    resourceId: string,
    details: Record<string, unknown> | null,
    result: auditLog.AuditResult = "success",
  ): Promise<void> {
    await this.deps.audit.record({
      action,
      actorId: ctx.userId,
      orgId: this.deps.orgId,
      result,
      resourceType,
      resourceId,
      details,
      requestId: ctx.requestId,
      occurredAt: this.deps.now(),
    });
  }

  // ---- events ----
  async createEvent(ctx: ReqCtx, body: event.CreateEventRequest): Promise<event.DubEvent> {
    const title = nonEmptyString(body.title, "title");
    // A new event starts with the default app set (イベント・ガントチャート・ロール管理)
    // unless the creator picked one. Validated before any write.
    const enabledApps = validateSaveEventAppsRequest({
      enabledApps: body.enabledApps ?? [...eventNs.EVENT_DEFAULT_ENABLED_APPS],
    }).enabledApps;
    const now = this.deps.now();
    const row: EventRow = {
      id: this.deps.newEventId(),
      orgId: this.deps.orgId,
      title,
      description: body.description ?? null,
      phase: "planning",
      startsAt: body.startsAt ?? null,
      endsAt: body.endsAt ?? null,
      venue: body.venue === undefined ? null : venueOrThrow(body.venue),
      capacity: body.capacity === undefined ? null : capacityOrThrow(body.capacity),
      archivedAt: null,
      version: 1,
      createdBy: ctx.userId,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repo.createEvent(row);
    await this.deps.repo.putEventApps({ eventId: row.id, apps: enabledApps, updatedBy: ctx.userId, updatedAt: now });
    await this.deps.publisher.publish(
      "event.created",
      { eventId: row.id, title: row.title, phase: row.phase },
      { requestId: ctx.requestId, actorId: ctx.userId },
    );
    await this.auditWrite(ctx, "event.event.created", "event", row.id, { title: row.title });
    return toDubEvent(row);
  }

  /**
   * Load an event, asserting it is in scope for the caller; existence-hiding 404 otherwise.
   *
   * THIS IS LAYER 2 of the authorization split `@dub/policy-gate` prescribes (see
   * src/policy-table.ts and policy-gate's gate.ts). POLICY_TABLE answered the type-level
   * question ("does the caller hold `event:read` at all?"); it cannot answer the
   * instance-level one, because the event id lives in the request. Every route that takes an
   * `:id` therefore passes through here BEFORE reading or writing anything, so an id naming
   * an event outside the caller's org is refused — and refused as a 404, so the response
   * cannot be used to probe which event ids exist.
   *
   * Removing this call from any method re-opens exactly the hole the table cannot see. The
   * route-by-route proof lives in test/policy-table.test.ts.
   */
  private async loadEvent(id: common.EventId): Promise<EventRow> {
    const row = await this.deps.repo.getEvent(id);
    if (!row || row.orgId !== this.deps.orgId) throw errors.notFound("event", id);
    return row;
  }

  /**
   * Layer 2 for the three routes addressed by ACTION id (`/actions/:id`), where the caller
   * never names an event: resolve the action's parent event and apply the same scope
   * assertion as `loadEvent`. An action whose parent event is out of scope is a 404 — the
   * containment check that keeps a cross-event action id from leaking a row, and the reason
   * `GET|PATCH|DELETE /actions/:id` are safe with a table entry that names no resource.
   */
  private async loadAction(id: common.ActionId): Promise<{ action: ActionRow; event: EventRow }> {
    const action = await this.deps.repo.getAction(id);
    if (!action) throw errors.notFound("action", id);
    const ev = await this.deps.repo.getEvent(action.eventId);
    if (!ev || ev.orgId !== this.deps.orgId) throw errors.notFound("action", id);
    return { action, event: ev };
  }

  async getEvent(_ctx: ReqCtx, id: common.EventId): Promise<event.EventDetail> {
    const ev = await this.loadEvent(id);
    const actions = await this.deps.repo.actionsForEvent(id, INCLUDE_ACTIONS_CAP);
    const apps = await this.deps.repo.getEventApps(id);
    return { ...toEventDetail(ev, actions), enabledApps: eventNs.resolveEnabledApps(apps?.apps) };
  }

  // ---- per-event enabled apps (イベント設定 > 使うアプリ) ----
  private toAppsResponse(id: common.EventId, row: EventAppsRow | null): event.EventAppsResponse {
    return {
      eventId: id,
      enabledApps: eventNs.resolveEnabledApps(row?.apps),
      customized: row !== null,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async getEventApps(_ctx: ReqCtx, id: common.EventId): Promise<event.EventAppsResponse> {
    await this.loadEvent(id); // 404 if missing / cross-org
    return this.toAppsResponse(id, await this.deps.repo.getEventApps(id));
  }

  async saveEventApps(ctx: ReqCtx, id: common.EventId, body: unknown): Promise<event.EventAppsResponse> {
    const ev = await this.loadEvent(id);
    if (ev.archivedAt) throw errArchivedImmutable(id);
    // Layer 2: the table proved event:write org-wide-or-scoped; ask WITH this event's scope
    // so an organizer grant limited to another event cannot reconfigure this one.
    const ok = await this.deps.scopedAuthz.hasPermission(ctx.userId, this.deps.orgId, {
      permission: "event:write",
      resourceType: "event",
      resourceId: id,
    });
    if (!ok) throw new DubError(CommonErrorCodes.FORBIDDEN, "permission denied: event:write", { status: 403 });

    const { enabledApps } = validateSaveEventAppsRequest(body);
    const prev = await this.deps.repo.getEventApps(id);
    const row: EventAppsRow = { eventId: id, apps: enabledApps, updatedBy: ctx.userId, updatedAt: this.deps.now() };
    await this.deps.repo.putEventApps(row);
    await this.auditWrite(ctx, "event.event.apps_updated", "event", id, {
      before: eventNs.resolveEnabledApps(prev?.apps),
      after: enabledApps,
    });
    return this.toAppsResponse(id, row);
  }

  async listEvents(_ctx: ReqCtx, q: event.ListEventsQuery): Promise<event.ListEventsResponse> {
    const limit = requireLimit(q.limit);
    const after = q.cursor ? decodeCursor(q.cursor) ?? undefinedCursor(q.cursor) : undefined;
    const rows = await this.deps.repo.listEvents({
      orgId: this.deps.orgId,
      ...(q.phase ? { phase: q.phase } : {}),
      ...(q.startsAfter ? { startsAfter: q.startsAfter } : {}),
      ...(q.sort ? { sort: q.sort } : {}),
      includeArchived: q.includeArchived ?? false,
      limit: limit + 1, // fetch one extra to detect next page
      ...(after ? { after } : {}),
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(cursorFor(last, q.sort)) : null;
    return { items: page.map(toEventSummary), nextCursor };
  }

  async updateEvent(
    ctx: ReqCtx,
    id: common.EventId,
    body: event.UpdateEventRequest,
  ): Promise<event.DubEvent> {
    if (typeof body.version !== "number") {
      throw errors.validationFailed([{ field: "version", reason: "required" }]);
    }
    const ev = await this.loadEvent(id);
    if (ev.archivedAt) throw errArchivedImmutable(id);
    if (ev.version !== body.version) throw errVersionConflict(id);

    const changed: string[] = [];
    const next: EventRow = { ...ev };

    let phaseChange: { from: event.EventPhase; to: event.EventPhase } | null = null;
    if (body.phase !== undefined && body.phase !== ev.phase) {
      const from = ev.phase;
      const to = body.phase;
      if (!isValidPhaseTransition(from, to)) throw errInvalidPhase(from, to);
      if (phaseTransitionNeedsAdmin(from, to)) {
        // Layer 2, the body-dependent half: POLICY_TABLE gates this route on `event:write`,
        // and only the BODY reveals that this particular update is a transition needing
        // `event:admin`. Asked WITH the event scope attached, so an admin grant limited to
        // one event still decides correctly here.
        const ok = await this.deps.scopedAuthz.hasPermission(ctx.userId, this.deps.orgId, {
          permission: "event:admin",
          resourceType: "event",
          resourceId: id,
        });
        if (!ok) throw new DubError(CommonErrorCodes.FORBIDDEN, "permission denied: event:admin", { status: 403 });
      }
      next.phase = to;
      phaseChange = { from, to };
    }
    if (body.title !== undefined) {
      next.title = nonEmptyString(body.title, "title");
      changed.push("title");
    }
    if (body.description !== undefined) {
      next.description = body.description;
      changed.push("description");
    }
    if (body.startsAt !== undefined) {
      next.startsAt = body.startsAt;
      changed.push("startsAt");
    }
    if (body.endsAt !== undefined) {
      next.endsAt = body.endsAt;
      changed.push("endsAt");
    }
    if (body.venue !== undefined) {
      next.venue = venueOrThrow(body.venue);
      changed.push("venue");
    }
    if (body.capacity !== undefined) {
      next.capacity = capacityOrThrow(body.capacity);
      changed.push("capacity");
    }

    next.version = ev.version + 1;
    next.updatedAt = this.deps.now();
    const ok = await this.deps.repo.updateEvent(next, body.version);
    if (!ok) throw errVersionConflict(id);

    const actorCtx = { requestId: ctx.requestId, actorId: ctx.userId };
    if (phaseChange) {
      await this.deps.publisher.publish(
        "event.phase_changed",
        { eventId: id, previousPhase: phaseChange.from, phase: phaseChange.to },
        actorCtx,
      );
      await this.auditWrite(ctx, "event.event.phase_changed", "event", id, phaseChange);
    }
    if (changed.length > 0) {
      await this.deps.publisher.publish("event.updated", { eventId: id, changed }, actorCtx);
      await this.auditWrite(ctx, "event.event.updated", "event", id, { changed });
    }
    return toDubEvent(next);
  }

  async archiveEvent(ctx: ReqCtx, id: common.EventId): Promise<void> {
    const ev = await this.loadEvent(id);
    if (ev.archivedAt) return; // idempotent
    const next: EventRow = { ...ev, archivedAt: this.deps.now(), version: ev.version + 1, updatedAt: this.deps.now() };
    const ok = await this.deps.repo.updateEvent(next, ev.version);
    if (!ok) throw errVersionConflict(id);
    await this.deps.publisher.publish("event.archived", { eventId: id }, { requestId: ctx.requestId, actorId: ctx.userId });
    await this.auditWrite(ctx, "event.event.archived", "event", id, null);
  }

  async listParticipants(ctx: ReqCtx, id: common.EventId): Promise<ListParticipantsResponse> {
    const ev = await this.loadEvent(id);
    const actions = await this.deps.repo.actionsForEvent(id, INCLUDE_ACTIONS_CAP);
    const taskAssignees = await this.deps.taskClient.listAssigneeIds(
      { requestId: ctx.requestId, userId: ctx.userId },
      id,
    );
    const set = new Set<common.UserId>();
    set.add(ev.createdBy);
    for (const a of actions) set.add(a.createdBy);
    for (const u of taskAssignees) set.add(u);
    return { userIds: [...set] };
  }

  // ---- event details (free-form "何でも貯める" store) ----
  async getEventDetails(_ctx: ReqCtx, id: common.EventId): Promise<EventDetailsResponse> {
    await this.loadEvent(id); // 404 if missing / cross-org
    const row = await this.deps.repo.getEventDetails(id);
    if (!row) {
      return { eventId: id, data: { ...EMPTY_EVENT_DETAILS }, version: 0, updatedAt: null };
    }
    return { eventId: id, data: row.data, version: row.version, updatedAt: row.updatedAt };
  }

  async saveEventDetails(
    ctx: ReqCtx,
    id: common.EventId,
    body: SaveEventDetailsRequest,
  ): Promise<EventDetailsResponse> {
    if (typeof body.version !== "number") {
      throw errors.validationFailed([{ field: "version", reason: "required" }]);
    }
    const ev = await this.loadEvent(id);
    if (ev.archivedAt) throw errArchivedImmutable(id);

    const current = await this.deps.repo.getEventDetails(id);
    const currentVersion = current?.version ?? 0;
    if (body.version !== currentVersion) throw errVersionConflict(id);

    const next: EventDetailsRow = {
      eventId: id,
      data: normalizeEventDetails(body.data),
      version: currentVersion + 1,
      updatedBy: ctx.userId,
      updatedAt: this.deps.now(),
    };
    const ok = await this.deps.repo.upsertEventDetails(next, currentVersion);
    if (!ok) throw errVersionConflict(id);

    await this.auditWrite(ctx, "event.event.details_updated", "event", id, {
      version: next.version,
    });
    return { eventId: id, data: next.data, version: next.version, updatedAt: next.updatedAt };
  }

  // ---- event section layout (shared D&D order/visibility; event:write to edit) ----
  async getEventSectionLayout(_ctx: ReqCtx, id: common.EventId): Promise<EventSectionLayoutResponse> {
    await this.loadEvent(id); // 404 if missing / cross-org
    const row = await this.deps.repo.getEventSectionLayout(id);
    if (!row) {
      return { eventId: id, data: { ...EMPTY_EVENT_SECTION_LAYOUT }, version: 0, updatedAt: null };
    }
    return { eventId: id, data: row.data, version: row.version, updatedAt: row.updatedAt };
  }

  async saveEventSectionLayout(
    ctx: ReqCtx,
    id: common.EventId,
    body: SaveEventSectionLayoutRequest,
  ): Promise<EventSectionLayoutResponse> {
    if (typeof body.version !== "number") {
      throw errors.validationFailed([{ field: "version", reason: "required" }]);
    }
    const ev = await this.loadEvent(id);
    if (ev.archivedAt) throw errArchivedImmutable(id);

    const current = await this.deps.repo.getEventSectionLayout(id);
    const currentVersion = current?.version ?? 0;
    if (body.version !== currentVersion) throw errVersionConflict(id);

    const next: EventSectionLayoutRow = {
      eventId: id,
      data: normalizeEventSectionLayout(body.data),
      version: currentVersion + 1,
      updatedBy: ctx.userId,
      updatedAt: this.deps.now(),
    };
    const ok = await this.deps.repo.upsertEventSectionLayout(next, currentVersion);
    if (!ok) throw errVersionConflict(id);

    await this.auditWrite(ctx, "event.event.section_layout_updated", "event", id, {
      version: next.version,
    });
    return { eventId: id, data: next.data, version: next.version, updatedAt: next.updatedAt };
  }

  // ---- event page layout (free block-editor doc; event:write to edit) ----
  async getEventPageLayout(_ctx: ReqCtx, id: common.EventId): Promise<EventPageLayoutResponse> {
    await this.loadEvent(id); // 404 if missing / cross-org
    const row = await this.deps.repo.getEventPageLayout(id);
    if (!row) {
      return { eventId: id, data: { ...EMPTY_EVENT_PAGE_LAYOUT }, version: 0, updatedAt: null };
    }
    return { eventId: id, data: row.data, version: row.version, updatedAt: row.updatedAt };
  }

  async saveEventPageLayout(
    ctx: ReqCtx,
    id: common.EventId,
    body: SaveEventPageLayoutRequest,
  ): Promise<EventPageLayoutResponse> {
    if (typeof body.version !== "number") {
      throw errors.validationFailed([{ field: "version", reason: "required" }]);
    }
    const ev = await this.loadEvent(id);
    if (ev.archivedAt) throw errArchivedImmutable(id);

    const current = await this.deps.repo.getEventPageLayout(id);
    const currentVersion = current?.version ?? 0;
    if (body.version !== currentVersion) throw errVersionConflict(id);

    const next: EventPageLayoutRow = {
      eventId: id,
      data: normalizeEventPageLayout(body.data),
      version: currentVersion + 1,
      updatedBy: ctx.userId,
      updatedAt: this.deps.now(),
    };
    const ok = await this.deps.repo.upsertEventPageLayout(next, currentVersion);
    if (!ok) throw errVersionConflict(id);

    await this.auditWrite(ctx, "event.event.page_layout_updated", "event", id, {
      version: next.version,
      blocks: next.data.blocks.length,
    });
    return { eventId: id, data: next.data, version: next.version, updatedAt: next.updatedAt };
  }

  // ---- AI digest + Q&A (#879; feature flag default OFF) ----
  private digestOn() {
    const d = this.deps.digest;
    return d && d.enabled ? d : null;
  }

  async getEventDigest(_ctx: ReqCtx, id: common.EventId): Promise<event.GetEventDigestResponse> {
    const ev = await this.loadEvent(id);
    const d = this.digestOn();
    if (!d) {
      return {
        enabled: false,
        provider: { id: this.deps.digest?.provider.id ?? "none", status: "disabled" },
        digest: null,
        preview: await this.digestPreview(ev),
      };
    }
    const [status, digest] = await Promise.all([d.provider.status(), d.repo.getDigest(id)]);
    return { enabled: true, provider: { id: d.provider.id, status }, digest };
  }

  /** Flag OFF: the event's own rows only (no remote collectors, no LLM, no write). */
  private async digestPreview(ev: EventRow): Promise<event.EventDigestPreview> {
    const actions = await this.deps.repo.actionsForEvent(ev.id, INCLUDE_ACTIONS_CAP);
    const details = (await this.deps.repo.getEventDetails(ev.id))?.data ?? null;
    const snaps = [mapEvent(ev, details), mapActions(ev.id, actions)];
    return {
      lines: snaps
        .flatMap((s) => s.items.map((i) => ({ text: i.text, source: i.source, link: i.link })))
        .slice(0, MAX_DIGEST_LINES),
      discrepancies: findDiscrepancies(eventFacts(ev), snaps),
      collectedAt: this.deps.now(),
    };
  }

  /** 「今すぐ要約」 (admin) and the DO alarm. `userId` is whose read permissions the collectors carry. */
  async runEventDigest(
    ctx: ReqCtx,
    id: common.EventId,
    trigger: "manual" | "schedule" = "manual",
  ): Promise<event.RunEventDigestResponse> {
    const ev = await this.loadEvent(id);
    const d = this.digestOn();
    if (!d) throw errDigestDisabled();
    if (ev.archivedAt) throw errArchivedImmutable(id);
    const actions = await this.deps.repo.actionsForEvent(id, INCLUDE_ACTIONS_CAP);
    const details = (await this.deps.repo.getEventDetails(id))?.data ?? null;
    try {
      const out = await runDigest(d, {
        ev,
        actions,
        details,
        trigger,
        ctx: { requestId: ctx.requestId, userId: ctx.userId, eventId: id, now: this.deps.now() },
      });
      if (out.ran) {
        await this.auditWrite(ctx, "event.event.ai_digest_generated", "event", id, {
          trigger,
          model: d.provider.id,
          changed: out.changedSources,
        });
      }
      return out;
    } catch (err) {
      if (err instanceof ProviderOfflineError) throw errProviderOffline();
      throw err;
    }
  }

  async askEvent(ctx: ReqCtx, id: common.EventId, body: event.AskEventRequest): Promise<event.AskEventResponse> {
    const ev = await this.loadEvent(id);
    const question = typeof body?.question === "string" ? body.question.trim() : "";
    if (question === "" || question.length > eventNs.EVENT_ASK_QUESTION_MAX) {
      throw errors.validationFailed([{ field: "question", reason: question === "" ? "required" : "too_long" }]);
    }
    const d = this.digestOn();
    if (!d) return { status: "disabled", answer: null, sources: [] };
    if ((await d.provider.status()) !== "online") return { status: "offline", answer: null, sources: [] };
    try {
      const out = await d.provider.ask({
        eventId: id,
        question,
        context: async () => {
          const actions = await this.deps.repo.actionsForEvent(id, INCLUDE_ACTIONS_CAP);
          const details = (await this.deps.repo.getEventDetails(id))?.data ?? null;
          return collectAll(d, ev, actions, details, { requestId: ctx.requestId, userId: ctx.userId, eventId: id, now: this.deps.now() });
        },
      });
      return { status: "answered", answer: out.answer, sources: out.sources.filter((s) => typeof s.link === "string" && s.link !== "") };
    } catch (err) {
      if (err instanceof ProviderOfflineError) return { status: "offline", answer: null, sources: [] };
      throw err;
    }
  }

  /**
   * Header AI panel (T-1020). Any signed-in member, any screen. Reads no app data: the
   * question and the screen's name are the whole payload (both redacted like collector text).
   */
  async askAssistant(_ctx: ReqCtx, body: event.AskAssistantRequest): Promise<event.AskAssistantResponse> {
    const question = typeof body?.question === "string" ? body.question.trim() : "";
    if (question === "" || question.length > eventNs.EVENT_ASK_QUESTION_MAX) {
      throw errors.validationFailed([{ field: "question", reason: question === "" ? "required" : "too_long" }]);
    }
    const screen = safeText(body?.screen, eventNs.ASSISTANT_SCREEN_MAX);
    const d = this.digestOn();
    if (!d) return { status: "disabled", answer: null, sources: [] };
    if ((await d.provider.status()) !== "online") return { status: "offline", answer: null, sources: [] };
    try {
      const out = await d.provider.chat({ question: redactPii(question), screen });
      const answer = out.answer.trim();
      if (answer === "") return { status: "offline", answer: null, sources: [] };
      return { status: "answered", answer, sources: [] };
    } catch (err) {
      if (err instanceof ProviderOfflineError) return { status: "offline", answer: null, sources: [] };
      throw err;
    }
  }

  // ---- actions (hierarchy: only created under an existing, non-archived event) ----
  async createAction(ctx: ReqCtx, eventId: common.EventId, body: CreateActionRequest): Promise<event.DubAction> {
    const ev = await this.loadEvent(eventId); // 404 if event missing / cross-org
    if (ev.archivedAt) throw errArchivedImmutable(eventId);
    const kind = nonEmptyString(body.kind, "kind");
    const title = nonEmptyString(body.title, "title");
    const sortOrder =
      body.sortOrder ?? (await this.deps.repo.maxSortOrder(eventId)) + SORT_ORDER_GAP;
    const now = this.deps.now();
    const row: ActionRow = {
      id: this.deps.newActionId(),
      eventId,
      kind,
      title,
      sortOrder,
      archivedAt: null,
      version: 1,
      createdBy: ctx.userId,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repo.createAction(row);
    await this.deps.publisher.publish(
      "action.created",
      { actionId: row.id, eventId, kind: row.kind },
      { requestId: ctx.requestId, actorId: ctx.userId },
    );
    await this.auditWrite(ctx, "event.action.created", "action", row.id, { eventId, kind: row.kind });
    return toDubAction(row);
  }

  async getAction(_ctx: ReqCtx, id: common.ActionId): Promise<event.DubAction> {
    const { action } = await this.loadAction(id);
    return toDubAction(action);
  }

  async listActions(
    _ctx: ReqCtx,
    eventId: common.EventId,
    q: { cursor?: string; limit?: number; kind?: string; includeArchived?: boolean },
  ): Promise<ListActionsResponse> {
    await this.loadEvent(eventId); // 404 if missing / cross-org
    const limit = requireLimit(q.limit);
    const after = q.cursor ? decodeCursor(q.cursor) ?? undefinedCursor(q.cursor) : undefined;
    const rows = await this.deps.repo.listActions({
      eventId,
      ...(q.kind ? { kind: q.kind } : {}),
      includeArchived: q.includeArchived ?? false,
      limit: limit + 1,
      ...(after ? { after } : {}),
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const nextCursor = hasMore && last ? encodeCursor({ n: last.sortOrder, id: last.id }) : null;
    return { items: page.map(toDubAction), nextCursor };
  }

  async updateAction(ctx: ReqCtx, id: common.ActionId, body: UpdateActionRequest): Promise<event.DubAction> {
    if (typeof body.version !== "number") {
      throw errors.validationFailed([{ field: "version", reason: "required" }]);
    }
    const { action, event: ev } = await this.loadAction(id);
    if (ev.archivedAt || action.archivedAt) throw errArchivedImmutable(id);
    if (action.version !== body.version) throw errVersionConflict(id);

    const changed: string[] = [];
    const next: ActionRow = { ...action };
    if (body.kind !== undefined) {
      next.kind = nonEmptyString(body.kind, "kind");
      changed.push("kind");
    }
    if (body.title !== undefined) {
      next.title = nonEmptyString(body.title, "title");
      changed.push("title");
    }
    if (body.sortOrder !== undefined) {
      if (!Number.isFinite(body.sortOrder)) throw errors.validationFailed([{ field: "sortOrder", reason: "invalid" }]);
      next.sortOrder = body.sortOrder;
      changed.push("sortOrder");
    }
    next.version = action.version + 1;
    next.updatedAt = this.deps.now();
    const ok = await this.deps.repo.updateAction(next, body.version);
    if (!ok) throw errVersionConflict(id);

    if (changed.length > 0) {
      await this.deps.publisher.publish(
        "action.updated",
        { actionId: id, eventId: next.eventId, changed },
        { requestId: ctx.requestId, actorId: ctx.userId },
      );
      await this.auditWrite(ctx, "event.action.updated", "action", id, { changed });
    }
    return toDubAction(next);
  }

  async archiveAction(ctx: ReqCtx, id: common.ActionId): Promise<void> {
    const { action } = await this.loadAction(id);
    if (action.archivedAt) return; // idempotent
    const next: ActionRow = { ...action, archivedAt: this.deps.now(), version: action.version + 1, updatedAt: this.deps.now() };
    const ok = await this.deps.repo.updateAction(next, action.version);
    if (!ok) throw errVersionConflict(id);
    await this.deps.publisher.publish(
      "action.archived",
      { actionId: id, eventId: action.eventId },
      { requestId: ctx.requestId, actorId: ctx.userId },
    );
    await this.auditWrite(ctx, "event.action.archived", "action", id, { eventId: action.eventId });
  }
}

function cursorFor(row: EventRow, sort?: "startsAt"): Keyset {
  return sort === "startsAt" ? { s: row.startsAt, id: row.id } : { id: row.id };
}

// A malformed cursor is a client error (400), not silent full-scan.
function undefinedCursor(raw: string): never {
  throw errors.validationFailed([{ field: "cursor", reason: "invalid", message: `unparseable cursor: ${raw.slice(0, 16)}` }]);
}
