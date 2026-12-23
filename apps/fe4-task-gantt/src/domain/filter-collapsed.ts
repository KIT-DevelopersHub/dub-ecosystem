// 絞り込み欄の「しまう／開く」の個人設定。表示だけの好みなので localStorage に置く
// （サーバーには送らない）。初期値は「開く」（今までの見た目を変えない）。
import { useCallback, useState } from "react";

export type FilterCollapseKey = "gantt" | "mytasks";

function storageKey(key: FilterCollapseKey): string {
  return `fe4:filter-collapsed:${key}`;
}

export function loadFilterCollapsed(key: FilterCollapseKey): boolean {
  try {
    return globalThis.localStorage?.getItem(storageKey(key)) === "1";
  } catch {
    return false;
  }
}

export function saveFilterCollapsed(key: FilterCollapseKey, collapsed: boolean): void {
  try {
    if (collapsed) globalThis.localStorage?.setItem(storageKey(key), "1");
    else globalThis.localStorage?.removeItem(storageKey(key));
  } catch {
    /* storage blocked — in-memory state still applies */
  }
}

export function useFilterCollapsed(key: FilterCollapseKey): [boolean, (next: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => loadFilterCollapsed(key));
  const set = useCallback(
    (next: boolean) => {
      setCollapsed(next);
      saveFilterCollapsed(key, next);
    },
    [key],
  );
  return [collapsed, set];
}
