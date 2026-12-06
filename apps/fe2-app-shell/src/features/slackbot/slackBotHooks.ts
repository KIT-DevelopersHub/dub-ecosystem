// Slack bot のデータフック。イベントの中のアプリなので、一覧・書き込みはヘッダーで選んでいるイベント
// (useCurrentEventId) のボットだけを扱う。作成・編集・削除は楽観的 UI (先に一覧へ反映 → 失敗で戻す + エラートースト)。
// 「今送る」は外部 (Slack) への投稿で結果を予測できないので、ボタンのローディングを併用し結果をトーストで返す。
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useToast } from "@dub/ui";
import type { slackBot } from "@dub/types";
import { queryKeys } from "../../lib/queryKeys.tsx";
import { ApiError, toDisplayableError } from "../../lib/api-client.tsx";
import { useSlackBotApi } from "./SlackBotProvider.tsx";

export const listKey = (eventId: string) => queryKeys.feature("slackbot", "list", eventId);
const CHANNELS_KEY = queryKeys.feature("slackbot", "channels");

type List = slackBot.ListSlackBotsResponse;

function patchList(qc: QueryClient, eventId: string, fn: (items: slackBot.SlackBot[]) => slackBot.SlackBot[]): void {
  qc.setQueryData<List>(listKey(eventId), (prev) => (prev ? { ...prev, items: fn(prev.items) } : prev));
}

function messageFor(err: unknown): string {
  if (ApiError.isApiError(err) && err.status === 409) return "他の人が先に更新しました。最新の内容を確認してください";
  return ApiError.isApiError(err) ? toDisplayableError(err).message : "もう一度お試しください。";
}

export function useSlackBots(eventId: string | null) {
  const api = useSlackBotApi();
  return useQuery({ queryKey: listKey(eventId ?? ""), queryFn: () => api.list(eventId!), staleTime: 15_000, enabled: eventId !== null });
}

export function useSlackChannels(enabled: boolean) {
  const api = useSlackBotApi();
  return useQuery({ queryKey: CHANNELS_KEY, queryFn: () => api.channels(), staleTime: 60_000, enabled });
}

function useRollback(eventId: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return (title: string) => (err: unknown, _v: unknown, c: { snapshot?: List } | undefined) => {
    qc.setQueryData(listKey(eventId), c?.snapshot);
    void qc.invalidateQueries({ queryKey: listKey(eventId) });
    toast.show({ kind: "error", title, description: messageFor(err) });
  };
}

const TEMP_PREFIX = "tmp_";

export function useCreateSlackBot(eventId: string) {
  const api = useSlackBotApi();
  const qc = useQueryClient();
  const rollback = useRollback(eventId);
  return useMutation({
    mutationFn: (body: slackBot.CreateSlackBotRequest) => api.create(eventId, body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: listKey(eventId) });
      const snapshot = qc.getQueryData<List>(listKey(eventId));
      const now = new Date().toISOString();
      const temp: slackBot.SlackBot = { ...body, eventId, id: `${TEMP_PREFIX}${Date.now()}`, version: 1, lastSentAt: null, lastSendError: null, createdBy: "", createdAt: now, updatedAt: now };
      patchList(qc, eventId, (items) => [temp, ...items]);
      return { snapshot, tempId: temp.id };
    },
    onSuccess: (saved, _b, c) => patchList(qc, eventId, (items) => items.map((b) => (b.id === c?.tempId ? saved : b))),
    onError: rollback("ボットを作成できませんでした"),
  });
}

export function useUpdateSlackBot(eventId: string) {
  const api = useSlackBotApi();
  const qc = useQueryClient();
  const rollback = useRollback(eventId);
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: slackBot.UpdateSlackBotRequest }) => api.update(eventId, id, body),
    onMutate: async ({ id, body }) => {
      await qc.cancelQueries({ queryKey: listKey(eventId) });
      const snapshot = qc.getQueryData<List>(listKey(eventId));
      const { expectedVersion, ...settings } = body;
      patchList(qc, eventId, (items) => items.map((b) => (b.id === id ? { ...b, ...settings, version: expectedVersion + 1 } : b)));
      return { snapshot };
    },
    onSuccess: (saved) => patchList(qc, eventId, (items) => items.map((b) => (b.id === saved.id ? saved : b))),
    onError: rollback("ボットを保存できませんでした"),
  });
}

export function useRemoveSlackBot(eventId: string) {
  const api = useSlackBotApi();
  const qc = useQueryClient();
  const rollback = useRollback(eventId);
  return useMutation({
    mutationFn: (id: string) => api.remove(eventId, id),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: listKey(eventId) });
      const snapshot = qc.getQueryData<List>(listKey(eventId));
      patchList(qc, eventId, (items) => items.filter((b) => b.id !== id));
      return { snapshot };
    },
    onError: rollback("ボットを削除できませんでした"),
  });
}

export function useSendSlackBot(eventId: string) {
  const api = useSlackBotApi();
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (id: string) => api.send(eventId, id),
    onSuccess: (res) => {
      patchList(qc, eventId, (items) => items.map((b) => (b.id === res.bot.id ? res.bot : b)));
      if (res.ok) toast.show({ kind: "success", title: `#${res.bot.channelName} に送りました` });
      else toast.show({ kind: "error", title: "Slack に送れませんでした", description: res.error.message });
    },
    onError: (err) => toast.show({ kind: "error", title: "Slack に送れませんでした", description: messageFor(err) }),
  });
}

export const isTempBot = (b: slackBot.SlackBot): boolean => b.id.startsWith(TEMP_PREFIX);
