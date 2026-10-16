// 「ダウンロード ▾ → CSV / Excel」— 運営名簿のエクスポート入口。運営名簿(/members/roster)と
// 運営メンバー(/members) の PageHeader actions で共有する 1 つの部品(画面ごとに実装を分けない)。
//
// 列と値は rosterColumns.ts(単一の真実)。渡された members 配列をそのまま出すので、呼び側が
// 絞り込み済みの配列を渡せば「画面に見えているものと同じ」が落ちてくる。
//
// 権限: エクスポートは読み取り操作。画面が見えている = 既にルートで identity:read を通って
// いるので canEdit ではゲートしない(閲覧ロールでもダウンロードできる)。
//
// .xlsx ライター(+ fflate)はクリック時に動的 import する。名簿を開くだけの人の初期
// バンドルを太らせないため。CSV は依存ゼロ・数百バイトなので静的 import のまま即時実行。
import { useState } from "react";
import { Menu, useToast } from "@dub/ui";
import type { MemberTeam, OrgMember } from "./contracts.ts";
import { buildRosterCsv, csvBlob } from "./rosterCsv.ts";
import { saveBlob } from "../../lib/save-blob.ts";

/** 配布物のシート名 / ファイル名の語幹。 */
const ROSTER_LABEL = "運営名簿";

type ExportKind = "csv" | "xlsx";

/** YYYY-MM-DD(ローカル日付)。ISO の UTC 変換で前日になるのを避けて手で組む。 */
export function todayStamp(now: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/**
 * ファイル名。日本語のまま出す — 画面も配布物の中身も日本語で、受け取る運営にとって
 * "dub-roster_..." より「運営名簿_2026-10-06.xlsx」の方が分かる。a.download は UTF-8
 * ファイル名をそのまま扱えるので(Content-Disposition の encoding 問題は起きない)、
 * macOS / Windows / iOS いずれでも化けない。
 */
export function rosterFileName(kind: ExportKind, now?: Date): string {
  return `${ROSTER_LABEL}_${todayStamp(now)}.${kind}`;
}

export function RosterExportMenu({
  members,
  teamsById,
  accountLabels,
  testId,
}: {
  /** 出力する行。画面の絞り込み適用後の配列を渡す(空配列なら見出し行だけのファイル)。 */
  members: OrgMember[];
  teamsById: Map<string, MemberTeam>;
  /** identity userId -> developershub.jp メール(未取得なら該当セルは空になる)。 */
  accountLabels: Map<string, string>;
  testId: string;
}): JSX.Element {
  const toast = useToast();
  const [busy, setBusy] = useState<ExportKind | null>(null);

  const run = async (kind: ExportKind): Promise<void> => {
    if (busy) return;
    setBusy(kind);
    try {
      const ctx = { teamsById, accountLabels };
      const blob =
        kind === "csv"
          ? csvBlob(buildRosterCsv(members, ctx))
          : // 遅延ロード: ここで初めて xlsx ライターと fflate を取りに行く。
            (await import("./rosterXlsx.ts")).buildRosterXlsxBlob(ROSTER_LABEL, members, ctx);
      saveBlob(blob, rosterFileName(kind));
      toast.show({
        kind: "success",
        title: kind === "csv" ? "CSVをダウンロードしました" : "Excelをダウンロードしました",
        description: `${ROSTER_LABEL} ${members.length}件`,
      });
    } catch {
      toast.show({
        kind: "error",
        title: "ダウンロードできませんでした",
        description: "時間をおいて、もう一度お試しください",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Menu
      label={busy ? "ダウンロード中…" : "ダウンロード"}
      menuLabel="名簿のダウンロード形式"
      icon="download"
      variant="secondary"
      align="end"
      testId={testId}
      items={[
        {
          id: "csv",
          label: "CSV (.csv)",
          icon: "file",
          disabled: busy !== null,
          onSelect: () => void run("csv"),
          testId: `${testId}-csv`,
        },
        {
          id: "xlsx",
          label: "Excel (.xlsx)",
          icon: "list",
          disabled: busy !== null,
          onSelect: () => void run("xlsx"),
          testId: `${testId}-xlsx`,
        },
      ]}
    />
  );
}
