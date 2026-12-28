import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "../../lib/queryKeys.tsx";
import { useAdrApi } from "./adrApi.tsx";
import type { AdrStatus } from "./adrTypes.ts";

export const adrListKey = (eventId: string, status?: AdrStatus) => queryKeys.feature("adr", "list", eventId, status ?? "all");

export function useAdrs(eventId: string, status?: AdrStatus) {
  const api = useAdrApi();
  return useQuery({ queryKey: adrListKey(eventId, status), queryFn: () => api.list(eventId, status), staleTime: 30_000 });
}
