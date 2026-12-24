// 日時を JST（Asia/Tokyo）の YYYY-MM-DD にする。UTC の先頭10文字で切ると
// JST 9/13 0:00（= 9/12T15:00Z）が 9/12 になるため。
// 時刻のない 'YYYY-MM-DD' はそのまま返す。読めない値は ""。
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function jstDay(iso: string): string {
  if (DATE_ONLY.test(iso)) return iso;
  if (!/^\d{4}-\d{2}-\d{2}[T ]/.test(iso)) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "";
  return new Date(t + JST_OFFSET_MS).toISOString().slice(0, 10);
}
