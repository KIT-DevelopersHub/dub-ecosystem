// GitHub Issue text for a free-tier escalation (#902). Pure: the workflow script fetches the
// numbers and posts; this only renders.
//
// PUBLIC-TEXT RULE (owner decision 2026-12-07): everything rendered here, and everything the
// workflow prints, may be read by anyone (dub-ecosystem is a public repo, Actions logs and
// artifacts are public). So it carries NO usage / limit / percentage numbers, NO metric or
// service names and NO level names (80% / 95% / warn / critical ...). It only says that some
// item is near its ceiling and points to the logged-in Dub app (/usage), where the detail is.
// There is ONE Issue for all items; severity is never encoded in labels either.

export const AREA_LABEL = "area:usage";
/** Fixed for every post: a P0/P1 split would leak "critical". */
export const PRIORITY_LABEL = "P1";
/** Title prefix = the dedup key (one open Issue in total). */
export const ISSUE_TITLE_PREFIX = "[usage]";
/** Hidden mark in the body. Public repo: anyone can write it, so it only counts together with
 *  the author check (escalate.ts: created by github-actions[bot]). */
export const ISSUE_MARKER = "<!-- usage-escalation -->";
export const ISSUE_TITLE = `${ISSUE_TITLE_PREFIX} 無料枠の上限に近い項目があります`;

export interface EscalationPost {
  title: string;
  body: string;
  labels: string[];
}

/** The single Issue. Same text every time: nothing here depends on the readings. */
export function buildIssue(): EscalationPost {
  const body = [
    "無料枠の上限に近い項目があります。",
    "",
    "詳しくは Dub アプリの使用量の画面（ログイン後。ランチャー → 無料枠 / 課金ガード、`/usage`）で見てください。",
    "どの項目か・今の様子・対策の手順書・課金する場合の値段は、そちらに出ています。",
    "",
    "## 決めること",
    "対策で乗り切るか、課金するかを決め、どれかひとつにチェックを付けて、理由をコメントに残してください（課金は人が決めます。自動では上げません）。",
    "- [ ] 対策で乗り切る（手順書の対策を PR にする）",
    "- [ ] 課金する（契約したらこの Issue に日付と金額を書く）",
    "- [ ] 一時的な増加なので様子を見る",
    "",
    "## この Issue について",
    "- usage-escalation ワークフローが自動で作りました。この repo は公開なので、ここには数値も項目名も書きません。",
    "- 開いている間は新しく作りません。落ち着いたら閉じてください（まだ近ければ次の実行で作り直します）。",
    "- 手順書の一覧は repo の `docs/runbooks` にある「無料枠」のフォルダの README です",
    "",
    ISSUE_MARKER,
  ];
  return { title: ISSUE_TITLE, body: body.join("\n"), labels: [AREA_LABEL, PRIORITY_LABEL] };
}
