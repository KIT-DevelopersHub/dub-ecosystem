import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { queryKeys } from "../../lib/queryKeys.tsx";
import { useAdrApi } from "./adrApi.tsx";
import type { AdrStatus, CreateAdrInput } from "./adrTypes.ts";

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
