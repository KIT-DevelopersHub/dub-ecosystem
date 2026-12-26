import { useQuery } from "@tanstack/react-query";
import { useApiClient } from "./client-context";
import { getWeekProgress } from "./endpoints";

/**
 * チームの今週の達成率。帯はおまけの表示なので、権限がない・集計できないときは
 * 再試行せず (data なし) 帯を出さない。0% に見せることはしない。
 */
export function useWeekProgress() {
  const client = useApiClient();
  return useQuery({
    queryKey: ["goals", "week"] as const,
    queryFn: () => getWeekProgress(client),
    staleTime: 60_000,
    retry: false,
  });
}
