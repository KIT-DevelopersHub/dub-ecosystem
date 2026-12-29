// イベント ADR（運営の決定記録・T-1240）の画面用の型。契約の SoT は services/event-service/src/types.ts（AdrResponse）。
// 一覧に要る項目だけを写す（@dub/types には query 型しか無いため）。
export type AdrStatus = "draft" | "submitted" | "decided";

export interface AdrItem {
  id: string;
  eventId: string;
  seq: number;
  originalNo: string | null;
  title: string;
  status: AdrStatus;
  decision: string;
  reason: string;
  authorId: string;
  approverId: string | null;
  supersedesId: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListAdrsResponse {
  items: AdrItem[];
}

export const STATUS_LABELS: Record<AdrStatus, string> = { draft: "下書き", submitted: "提出済み", decided: "確定" };
export const STATUS_TONES: Record<AdrStatus, "neutral" | "info" | "success"> = { draft: "neutral", submitted: "info", decided: "success" };

/** 表示の番号。Drive の元の番号があればそれ、なければ連番から作る。 */
export const adrLabel = (a: Pick<AdrItem, "seq" | "originalNo">): string => a.originalNo ?? `ADR-${String(a.seq).padStart(3, "0")}`;

/** 作成の入力。サーバの CreateAdrRequest（title 必須・ほかは任意）に合わせる。 */
export interface CreateAdrInput {
  title: string;
  decision?: string;
  reason?: string;
}
export const ADR_TITLE_MAX = 200;

/** 提出・確定・差し戻しは version（楽観ロック）を付けて送る。 */
export interface SubmitAdrInput { version: number; approverId?: string }
export interface ApproveAdrInput { version: number }
export interface ReturnAdrInput { version: number; reason: string }

/** 提出時に選べる承認者の候補（統括）。id は identity の userId（approverId に入る値）。 */
export interface AdrApprover { id: string; name: string; roleLabel?: string }
