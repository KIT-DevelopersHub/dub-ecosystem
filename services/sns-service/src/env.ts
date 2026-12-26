// Worker bindings for sns-service: the shared dub-core D1 (sns_* namespace), the R2 attachment
// bucket (sns/ prefix), and identity-roster for the policy gate. No queues / events / crons.
import type { D1Database, Fetcher, R2Bucket } from "@cloudflare/workers-types";

export interface Env {
  DB: D1Database;
  /** R2 dub-file-attachments。送る画像・動画の原本を sns/<postId> に置き、送ったあとも消さない。 */
  R2_FILES: R2Bucket;
  SVC_IDENTITY: Fetcher;
  DUB_DEFAULT_ORG_ID?: string;
  /** "live" | "mock"（既定 live）。mock は Meta を呼ばない（staging）。live で鍵が無ければ 409 meta_not_configured で止まる。 */
  SNS_META_MODE?: string;
  /** Meta が画像を取りに来る公開 URL の元（gateway の外向きの URL・末尾スラッシュなし）。 */
  SNS_PUBLIC_BASE_URL?: string;
  /** Graph API の元（既定 https://graph.instagram.com/v21.0）。 */
  SNS_META_GRAPH_BASE?: string;
  // ---- secrets（wrangler secret put。コードにもログにも出さない）----
  /** 署名つき URL の HMAC 鍵。 */
  SNS_MEDIA_SIGNING_SECRET?: string;
  /** Instagram のアカウント id（Meta アプリの鍵が来てから）。 */
  META_IG_USER_ID?: string;
  /** Instagram の長期トークン。 */
  META_IG_TOKEN?: string;
}
