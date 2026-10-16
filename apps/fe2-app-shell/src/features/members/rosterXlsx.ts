// 運営名簿の .xlsx 生成(本物の Office Open XML)。CSV と同じ列定義(rosterColumns.ts)から
// 作るので、CSV と Excel で列や値がズレない。
//
// なぜ自前ライターか: 必要なのは「文字列だけの 1 シート」で、SheetJS/exceljs は
// その 100 倍の機能と bundle を連れてくる。ここでは zip 圧縮(fflate ~8KB gz)だけ借りて
// 最小構成のパートを手で書く。このモジュールはクリック時に動的 import され、初期
// バンドルには入らない(fflate も遅延チャンク側)。
//
// 全セルを t="inlineStr" で書くのが要点。電話番号 "09012345678" が 9012345678 の数値に
// なったり、学年 "3年" はともかく "2024-1" が日付に化けたりする自動型変換を根本から封じる
// (= CSV の数式インジェクションも xlsx 側では原理的に起きない)。
import { zipSync, strToU8 } from "fflate";
import type { OrgMember } from "./contracts.ts";
import { rosterExportHeaders, rosterExportRows, type RosterExportContext } from "./rosterColumns.ts";

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** XML テキストノード/属性用のエスケープ。XML 1.0 で禁止された制御文字も落とす。 */
export function escapeXml(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 0-based の列番号を Excel の列名へ (0 -> A, 25 -> Z, 26 -> AA)。 */
export function columnName(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** 全角を 2 文字と数えた表示幅(列幅の目安)。 */
function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[\u0000-ÿ]/.test(ch) ? 1 : 2;
  return w;
}

function cell(ref: string, value: string, bold: boolean): string {
  const style = bold ? ' s="1"' : "";
  // 先頭/末尾の空白を Excel が捨てないよう xml:space="preserve"。
  return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function sheetXml(headers: string[], rows: string[][]): string {
  const colCount = headers.length;
  const rowCount = rows.length + 1;
  const lastCol = columnName(colCount - 1);
  const widths = headers.map((h, i) =>
    Math.min(
      46,
      Math.max(10, displayWidth(h) + 4, ...rows.map((r) => displayWidth(r[i] ?? "") + 2)),
    ),
  );
  const cols = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join("");
  const headerRow = `<row r="1">${headers.map((h, i) => cell(`${columnName(i)}1`, h, true)).join("")}</row>`;
  const bodyRows = rows
    .map((r, ri) => {
      const rowNo = ri + 2;
      const cells = headers.map((_, ci) => cell(`${columnName(ci)}${rowNo}`, r[ci] ?? "", false)).join("");
      return `<row r="${rowNo}">${cells}</row>`;
    })
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="A1:${lastCol}${rowCount}"/>` +
    // 見出し行を固定して、長い名簿でもスクロール中に列が分かる。
    `<sheetViews><sheetView workbookViewId="0">` +
    `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>` +
    `</sheetView></sheetViews>` +
    `<cols>${cols}</cols>` +
    `<sheetData>${headerRow}${bodyRows}</sheetData>` +
    // 見出し行にオートフィルタ(受け取った側がそのまま絞り込める)。
    `<autoFilter ref="A1:${lastCol}${rowCount}"/>` +
    `</worksheet>`
  );
}

const CONTENT_TYPES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>` +
  `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
  `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
  `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
  `</Types>`;

const ROOT_RELS =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
  `</Relationships>`;

const WORKBOOK_RELS =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
  `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
  `</Relationships>`;

// cellXfs: 0 = 既定, 1 = 太字(見出し行)。fills は Excel の慣例で none + gray125 の 2 つ。
const STYLES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border/></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="2">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
  `</cellXfs>` +
  `</styleSheet>`;

function workbookXml(sheetName: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
    `</workbook>`
  );
}

/** ヘッダ + 行から .xlsx のバイト列を作る(1 シート・全セル文字列)。 */
export function buildXlsx(sheetName: string, headers: string[], rows: string[][]): Uint8Array {
  return zipSync(
    {
      "[Content_Types].xml": strToU8(CONTENT_TYPES),
      "_rels/.rels": strToU8(ROOT_RELS),
      "xl/workbook.xml": strToU8(workbookXml(sheetName)),
      "xl/_rels/workbook.xml.rels": strToU8(WORKBOOK_RELS),
      "xl/styles.xml": strToU8(STYLES),
      "xl/worksheets/sheet1.xml": strToU8(sheetXml(headers, rows)),
    },
    { level: 6 },
  );
}

/** 名簿の .xlsx Blob。members が空なら見出し行だけのブックになる。 */
export function buildRosterXlsxBlob(
  sheetName: string,
  members: OrgMember[],
  ctx: RosterExportContext,
): Blob {
  const bytes = buildXlsx(sheetName, rosterExportHeaders(), rosterExportRows(members, ctx));
  // 素の ArrayBuffer に詰め直して渡す(Uint8Array のまま渡すと lib.dom の BlobPart が
  // SharedArrayBuffer 裏付けを許さず型が合わない。offset 付きビューの事故も同時に防げる)。
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return new Blob([buf], { type: XLSX_MIME });
}
