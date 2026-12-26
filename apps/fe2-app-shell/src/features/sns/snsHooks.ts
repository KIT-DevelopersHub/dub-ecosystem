// SNS投稿のデータフック。送った記録は 1 本のクエリで持つ。
// sns-service は「GET :id を読んだときに」Meta の状態を 1 歩進める作りなので、終わっていない投稿があるあいだは
// 一覧を読むたびにその投稿の GET :id も読み（3 秒おき）、公開・失敗まで画面が進める。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@dub/ui";
import { sns } from "@dub/types";
import { queryKeys } from "../../lib/queryKeys.tsx";
import { ApiError, toDisplayableError } from "../../lib/api-client.tsx";
import { useSnsApi } from "./SnsProvider.tsx";

export const statusKey = queryKeys.feature("sns", "status");
export const postsKey = queryKeys.feature("sns", "posts");
const POLL_MS = 3000;

export const isPending = (p: sns.SnsPost): boolean => !sns.TERMINAL_STATUSES.includes(p.status);

export function messageFor(err: unknown): string {
  if (ApiError.isApiError(err)) {
    if (err.code === "meta_not_configured") return "Meta の連携がまだ設定されていないため、送れません。";
    if (err.status === 403) return "送る権限（sns:post）がありません。";
    const reason = Array.isArray(err.details) ? (err.details[0] as { reason?: string } | undefined)?.reason : undefined;
    if (err.status === 400 && reason) return reason;
    return toDisplayableError(err).message;
  }
  return "もう一度お試しください。";
}

export function useSnsStatus() {
  const api = useSnsApi();
  return useQuery({ queryKey: statusKey, queryFn: () => api.status(), staleTime: 30_000 });
}

export function useSnsPosts() {
  const api = useSnsApi();
  return useQuery({
    queryKey: postsKey,
    queryFn: async (): Promise<sns.SnsPostList> => {
      const list = await api.list();
      const items = await Promise.all(list.items.map((p) => (isPending(p) ? api.get(p.id).catch(() => p) : p)));
      return { items };
    },
    refetchInterval: (q) => (q.state.data?.items.some(isPending) ? POLL_MS : false),
  });
}

export function useSendStory() {
  const api = useSnsApi();
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (v: { blob: Blob; name: string; seconds?: number }) =>
      v.seconds === undefined ? api.sendImageStory(v.blob, v.name) : api.sendVideoStory(v.blob, v.name, v.seconds),
    onSuccess: (post) => {
      qc.setQueryData<sns.SnsPostList>(postsKey, (prev) => ({ items: [post, ...(prev?.items ?? []).filter((p) => p.id !== post.id)] }));
      void qc.invalidateQueries({ queryKey: postsKey });
      if (post.status === "failed") toast.show({ kind: "error", title: "送れませんでした", description: post.errorMessage ?? "" });
    },
    onError: (err) => {
      toast.show({ kind: "error", title: "送れませんでした", description: messageFor(err) });
    },
  });
}
