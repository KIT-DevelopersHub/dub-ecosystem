// 定例の当日リマインドの組み立て: Worker (設定の API) と TeireiReminderDO (アラーム) で同じものを使う。
// Slack には直接出ず、SVC_CHAT の POST /internal/slack-post に宛先と文を渡す (トークンは chat-service だけ)。
import { createDbClient, newId, nowIso } from "@dub/db";
import { createServiceClient } from "@dub/http";
import { common } from "@dub/types";
import { createD1MeetingStore } from "./meetings-store";
import { createD1TeireiStore } from "./teirei-service";
import { createD1ReminderStore, createReminderService, type ChatPoster, type ReminderService } from "./teirei-reminder";
import type { Env } from "./env";

const reminderStub = (ns: NonNullable<Env["TEIREI_REMINDER"]>) => ns.get(ns.idFromName(`teirei-reminder:${common.DUB_DEFAULT_ORG_ID}`));

/** TeireiReminderDO のアラームが張られているようにする (binding が無ければ何もしない)。 */
export async function kickReminder(env: Env): Promise<void> {
  if (!env.TEIREI_REMINDER) return;
  await reminderStub(env.TEIREI_REMINDER).fetch("https://teirei-reminder/kick", { method: "POST" });
}

export function chatPoster(env: Env, ctx: { requestId: string }): ChatPoster {
  return async ({ channelId, text, username }) => {
    if (!env.SVC_CHAT) return { ok: false, error: { code: "slack_bot_not_configured", message: "SVC_CHAT is not bound" } };
    const client = createServiceClient(env.SVC_CHAT, { service: "chat-service", caller: "drive-share-service" });
    return client.post<Awaited<ReturnType<ChatPoster>>>(ctx, "/internal/slack-post", { channelId, text, username });
  };
}

export async function buildReminderService(env: Env, ctx: { requestId?: string } = {}): Promise<ReminderService> {
  const requestId = ctx.requestId ?? newId("req");
  const db = createDbClient(env.DB, { namespace: "driveshare", requestId });
  const orgId = common.DUB_DEFAULT_ORG_ID;
  const teireiStore = createD1TeireiStore(db);
  return createReminderService({
    store: createD1ReminderStore(db),
    meetings: () => createD1MeetingStore(db).listMeetings(orgId),
    docs: async () => ({ docs: await teireiStore.listDocs(orgId), settings: await teireiStore.listSettings(orgId) }),
    post: chatPoster(env, { requestId }),
    orgId,
    now: nowIso,
  });
}
