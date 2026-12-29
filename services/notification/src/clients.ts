// Outbound ports + their Service-Binding-backed implementations. Every downstream
// dependency is expressed as a narrow port so the delivery core stays testable with
// in-memory fakes and so mail/chat/push can be swapped in unchanged at the infra波
// (design test #14 — implementation交換 without touching the core).
import { createServiceClient } from "@dub/http";
import type { RequestContext } from "@dub/http";
import type { Fetcher } from "@cloudflare/workers-types";
import type { identity, mail } from "@dub/types";
import { SERVICE_NAME } from "./config";

// ---- identity ----
export interface IdentityPort {
  /** GET /internal/users?roleKey= — expand a role id into member user ids. Internal
   *  S2S route (x-dub-internal gated), so role fan-out works for any caller regardless
   *  of the acting user's identity:read permission. */
  listUserIdsByRole(roleKey: string, ctx: RequestContext): Promise<string[]>;
  /** GET /internal/permission-holders?key= — the roles holding a catalog key (with member
   *  counts) and the distinct ACTIVE users reached through them. Audience fan-out
   *  (notif:receive_admin / notif:receive_all) and 通知管理「誰に届くか」 both read it, so who
   *  receives an audience is decided in ロール管理, never by a hard-coded role list. */
  permissionHolders(key: string, ctx: RequestContext): Promise<PermissionHolders>;
  /** GET /users/:id — resolve a user's email (null when absent/unknown). */
  getEmail(userId: string, ctx: RequestContext): Promise<string | null>;
}

export interface PermissionHolders {
  roles: { id: string; name: string; memberCount: number }[];
  userIds: string[];
}

// ---- event ----
export interface EventPort {
  /** GET /internal/events/:id/participants (T-1688) — organizers assigned to the event's work. */
  listParticipantIds(eventId: string, ctx: RequestContext): Promise<string[]>;
}

// ---- mail-gateway (EmailAdapter) ----
export interface MailPort {
  send(req: mail.SendMailRequest, idempotencyKey: string, ctx: RequestContext): Promise<void>;
}

// ---- chat-service (ChatAdapter) ----
export interface ChatSystemMessage {
  userId: string;
  title: string;
  body: string | null;
}
export interface ChatPort {
  postSystemMessage(msg: ChatSystemMessage, ctx: RequestContext): Promise<void>;
}

// ---- mobile-bff (PushAdapter) ----
export interface PushDispatch {
  userId: string;
  type: string;
  notificationId: string;
  title: string;
  body: string | null;
  // string->string map carried in the platform payload (FCM data / APNs userInfo).
  // Always includes notificationId; includes deepLink when a target route is known.
  data: Record<string, string>;
}
export interface PushPort {
  dispatch(req: PushDispatch, ctx: RequestContext): Promise<void>;
}

// ---------- real implementations ----------

export function makeIdentityPort(binding: Fetcher): IdentityPort {
  const client = createServiceClient(binding, { service: "identity-roster", caller: SERVICE_NAME });
  return {
    async listUserIdsByRole(roleKey, ctx) {
      // Internal S2S route: NOT the permission-gated external GET /identity/users. The
      // bare GET /users has no list handler (404s), which previously made role fan-out
      // (feedback → admin inbox) silently fail; /internal/users is x-dub-internal gated.
      const res = await client.get<{ items: { id: string }[] }>(ctx, "/internal/users", { query: { roleKey } });
      return res.items.map((u) => u.id);
    },
    async permissionHolders(key, ctx) {
      const res = await client.get<PermissionHolders>(ctx, "/internal/permission-holders", { query: { key } });
      return { roles: res.roles ?? [], userIds: res.userIds ?? [] };
    },
    async getEmail(userId, ctx) {
      const user = await client.get<identity.IdentityUser>(ctx, `/users/${encodeURIComponent(userId)}`);
      return user.email ?? null;
    },
  };
}

export function makeEventPort(binding: Fetcher): EventPort {
  const client = createServiceClient(binding, { service: "event-service", caller: SERVICE_NAME });
  return {
    async listParticipantIds(eventId, ctx) {
      // INTERNAL route (T-1688): recipients are resolved from the freeq drain, which has no acting
      // user. The keyed GET /events/:id/participants answered 401 there -> 502 on every
      // event-audience notification (task.created / due_soon / archived, event.*).
      const res = await client.get<{ userIds: string[] }>(
        ctx,
        `/internal/events/${encodeURIComponent(eventId)}/participants`,
      );
      return res.userIds;
    },
  };
}

export function makeMailPort(binding: Fetcher): MailPort {
  const client = createServiceClient(binding, { service: "mail-gateway", caller: SERVICE_NAME });
  return {
    async send(req, idempotencyKey, ctx) {
      await client.post<mail.SendMailResponse, mail.SendMailRequest>(ctx, "/send", req, { idempotencyKey });
    },
  };
}

export function makeChatPort(binding: Fetcher): ChatPort {
  const client = createServiceClient(binding, { service: "chat-service", caller: SERVICE_NAME });
  return {
    async postSystemMessage(msg, ctx) {
      await client.post(ctx, "/internal/system-messages", msg);
    },
  };
}

export function makePushPort(binding: Fetcher): PushPort {
  const client = createServiceClient(binding, { service: "mobile-bff", caller: SERVICE_NAME });
  return {
    async dispatch(req, ctx) {
      // mobile-bff POST /internal/push/dispatch expects the frozen mobile.PushDispatchRequest
      // shape { userId, type, payload:{title, body, data} }, plus the off-wire notificationId
      // it threads into delivery rows. A flat body was silently rejected (payload required),
      // so no push was ever delivered before this. body is coerced to "" because
      // MobilePushPayload.body is a required string.
      const wire = {
        userId: req.userId,
        type: req.type,
        notificationId: req.notificationId,
        payload: {
          title: req.title,
          body: req.body ?? "",
          data: req.data,
        },
      };
      await client.post(ctx, "/internal/push/dispatch", wire);
    },
  };
}
