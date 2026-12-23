import type { PermissionGranter } from "@dub/policy-gate";
import type { R2Bucket } from "@cloudflare/workers-types";
import type { sns } from "@dub/types";
import type { MetaClient } from "./meta-client";

/** D1 の行（r2Key は内部だけ。画面には出さない）。 */
export interface PostRow extends sns.SnsPost {
  r2Key: string;
  metaContainerId: string | null;
  lastCheckedAt: string | null;
}

export interface SnsRepo {
  insert(row: PostRow): Promise<void>;
  get(id: string): Promise<PostRow | null>;
  list(limit: number): Promise<PostRow[]>;
  update(id: string, patch: Partial<Omit<PostRow, "id">>): Promise<void>;
  /** from の状態のときだけ to に変える。変えられたら true（二重 publish を防ぐ）。 */
  claim(id: string, from: sns.SnsPostStatus, to: sns.SnsPostStatus, at: string): Promise<boolean>;
}

export interface AppDeps {
  repo: SnsRepo;
  authz: PermissionGranter;
  r2: R2Bucket;
  meta: MetaClient;
  /** 署名の HMAC 鍵。未設定なら送れない（500 ではなく 409 sns_not_configured）。 */
  signingSecret: string | undefined;
  /** Meta が取りに来る公開 URL の元（末尾スラッシュなし）。 */
  publicBaseUrl: string;
  now: () => string;
  newId: () => string;
  /** Meta への状態確認の最短間隔（ms）。mock は 0。 */
  statusIntervalMs: number;
  /** 作ってからこの時間を超えても終わらなければ failed（ms・既定 5 分）。 */
  giveUpAfterMs: number;
}
