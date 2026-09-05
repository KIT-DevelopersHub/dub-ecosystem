// Read-only loader for the published LP snapshot.
//
// 承認済み設計の結線ポイント（★＝実結線は次段階）:
//
//   [admin app] --write--> [publish] --snapshot--> [ここが読む] --render--> [LP]
//
// ★ base 段階では、publish スナップショットを「リポジトリ内の静的 JSON
//   (snapshot.json)」として持ち、ビルド時に読み取り専用で検証・配信する。
//   LP は内部サービス/管理 API を **ライブで直叩きしない**（設計の核）。
//
// TODO(publish-wiring): 実結線フェーズでは snapshot.json を、admin が publish 時に
//   生成するアーティファクト（例: R2/KV に置いた最新スナップショット、または CI が
//   admin API から取得してこのパスへ書き出すビルド生成物）に差し替える。読み取り側
//   （この関数）と型（./schema.ts の LpConfig）は不変のまま、供給元だけが変わる。
//   その際も LP からの **ライブ直叩きは行わない**（常に publish 済みスナップショットを配信）。

import rawSnapshot from "./snapshot.json";
import { lpConfigSchema, type LpConfig } from "./schema";

/**
 * Load + validate the published snapshot (read-only).
 *
 * Validation は fail-fast: スナップショットが契約に反していればビルドを止め、
 * 壊れた LP を配信しない。
 */
export function loadLpConfig(): LpConfig {
  const parsed = lpConfigSchema.safeParse(rawSnapshot);
  if (!parsed.success) {
    throw new Error(
      `[lp-conference] invalid publish snapshot (snapshot.json): ${parsed.error.message}`,
    );
  }
  return parsed.data;
}
