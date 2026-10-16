// 運営名簿の CSV 生成。依存ゼロ(自前実装)。
//
// 体裁は RFC4180: 区切りはカンマ、改行は CRLF、値に " , CR LF が含まれたらダブルクォートで
// 囲み、値中の " は "" に二重化する。先頭に UTF-8 BOM を付けるのは Excel(Windows) が BOM
// 無しの UTF-8 CSV を Shift_JIS と誤認して日本語が化けるため。
//
// セキュリティ: CSV を Excel が開くと先頭が = や @ のセルは「数式」として解釈される
// (CSV インジェクション / DDE)。名簿は運営が入力した内部データだが、出力物が社外に渡る
// 可能性もあるので危険な先頭文字は中和する。ただし連絡先の "+81 90-..." のような
// 正当な値まで壊さないよう、+ / - は「数式に出る記号を含むとき」だけ中和する。
// (.xlsx 側は全セルを inlineStr として書くので、そもそも数式解釈されない)
import type { OrgMember } from "./contracts.ts";
import { rosterExportHeaders, rosterExportRows, type RosterExportContext } from "./rosterColumns.ts";

const EOL = "\r\n";
/** 無条件に数式/DDE の起点になる先頭文字。 */
const FORMULA_LEAD = /^[=@\t\r]/;
/** 符号で始まる値(電話番号などの正当な値も該当する)。 */
const SIGN_LEAD = /^[+-]/;
/** 数式/DDE には必ず出るが、電話番号や学年には出ない記号。 */
const FORMULA_PAYLOAD = /[()|!=,]/;

/** Excel が数式として評価しうる値か(= 中和が必要か)。 */
export function isFormulaLike(value: string): boolean {
  if (value.length === 0) return false;
  if (FORMULA_LEAD.test(value)) return true;
  return SIGN_LEAD.test(value) && FORMULA_PAYLOAD.test(value);
}

/** 数式解釈を止めるための中和(先頭にシングルクォートを付けて文字列扱いにする)。 */
function neutralize(value: string): string {
  return isFormulaLike(value) ? `'${value}` : value;
}

/** RFC4180 の 1 フィールド。必要なときだけクォートし、内部の " を "" にする。 */
export function csvField(value: string): string {
  const v = neutralize(value);
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** ヘッダ + 行から CSV 本体(BOM なし)を組み立てる。 */
export function toCsv(headers: string[], rows: string[][]): string {
  return [headers, ...rows].map((r) => r.map(csvField).join(",")).join(EOL) + EOL;
}

/** Excel でも文字化けしない CSV Blob(先頭 BOM + text/csv;charset=utf-8)。 */
export function csvBlob(csv: string): Blob {
  return new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" });
}

/** 名簿の CSV テキスト。members が空ならヘッダ行だけが入る。 */
export function buildRosterCsv(members: OrgMember[], ctx: RosterExportContext): string {
  return toCsv(rosterExportHeaders(), rosterExportRows(members, ctx));
}
