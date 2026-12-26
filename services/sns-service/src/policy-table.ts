// THE authorization surface of sns-service. Every endpoint is listed here; `policyGate` (mounted first
// in app.ts) enforces it and nothing else in this service checks permissions.
//
// SNS投稿 tiers: VIEW = 送った記録を見る, SEND = 外 (Meta) に出す（app:sns:edit + sns:post）。
// 外に出るのは SEND だけ。LP管理の鍵とは混ぜない（別アプリ）。
//
// INTERNAL routes are reached over Service Bindings only (api-gateway の公開の道 → /sns/internal/media/:id)。
// 署名と期限の確認は handler の中（リクエストの値を見ないと決まらないので表の仕事ではない）。
import { definePolicyTable, appLevel, INTERNAL } from "@dub/policy-gate";

const VIEW = appLevel("sns", "view");
const SEND = appLevel("sns", "edit", "sns:post");

export const POLICY_TABLE = definePolicyTable({
  "GET /internal/health": INTERNAL,
  "GET /sns/internal/media/:id": INTERNAL,

  "GET /sns/instagram/status": VIEW,
  "GET /sns/instagram/stories": VIEW,
  "GET /sns/instagram/stories/:id": VIEW,

  "POST /sns/instagram/stories": SEND,
});
