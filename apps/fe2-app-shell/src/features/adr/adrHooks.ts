import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { queryKeys } from "../../lib/queryKeys.tsx";
import { ApiError } from "../../lib/api-client.tsx";
import { useAdrApi } from "./adrApi.tsx";
import type { AdrStatus, ApproveAdrInput, CreateAdrInput, ReturnAdrInput, SubmitAdrInput } from "./adrTypes.ts";

export const adrListKey = (eventId: string, status?: AdrStatus) => queryKeys.feature("adr", "list", eventId, status ?? "all");

export function useAdrs(eventId: string, status?: AdrStatus) {
  const api = useAdrApi();
  return useQuery({ queryKey: adrListKey(eventId, status), queryFn: () => api.list(eventId, status), staleTime: 30_000 });
}

/** 下書きを作る。成功したら、そのイベントの一覧（どの絞り込みも）を取り直す。 */
export function useCreateAdr(eventId: string) {
  const api = useAdrApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateAdrInput) => api.create(eventId, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.feature("adr", "list", eventId) }),
  });
}

function useAdrTransition<T>(eventId: string, call: (api: ReturnType<typeof useAdrApi>, adrId: string, input: T) => Promise<unknown>) {
  const api = useAdrApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ adrId, input }: { adrId: string; input: T }) => call(api, adrId, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.feature("adr", "list", eventId) }),
  });
}

/** 提出（作成者）。 */
export const useSubmitAdr = (eventId: string) => useAdrTransition<SubmitAdrInput>(eventId, (api, id, i) => api.submit(eventId, id, i));
/** 確定（承認者）。 */
export const useApproveAdr = (eventId: string) => useAdrTransition<ApproveAdrInput>(eventId, (api, id, i) => api.approve(eventId, id, i));
/** 差し戻し（承認者・理由必須）。 */
export const useRejectAdr = (eventId: string) => useAdrTransition<ReturnAdrInput>(eventId, (api, id, i) => api.reject(eventId, id, i));

/** 承認者の候補（提出ダイアログ用）。 */
export function useAdrApprovers(enabled = true) {
  const api = useAdrApi();
  return useQuery({
    queryKey: queryKeys.feature("adr", "approvers"),
    queryFn: () => api.listApprovers(),
    staleTime: 5 * 60_000,
    enabled,
    // 権限なし（403）は待ち直しても変わらないので、すぐ画面に出す。
    retry: (count, e) => !(e instanceof ApiError && e.status === 403) && count < 2,
  });
}
