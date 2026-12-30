// T-1237 / T-1167 段階A: 「結んだロールの人」と「Slack チャンネルの今のメンバー」を比べる。
// 純関数。読むだけで、Slack にも D1 にも触れない (呼び出し側が読んだ結果を渡す)。
//
// 出力の決まり (計画 12/23):
//  - toAdd   「入れる予定」: ロールにいて、Slack の人は見つかったが、チャンネルにいない人
//  - outside 「ロール外の人」: チャンネルにいるが、ロールの人ではない人。**外す予定とは書かない**
//            (外すかどうかは運営が決める)。bot と退会済みは数えない
//  - unmatched 「未対応」: ロールにいるが、メールが Slack に見つからない人
// メールは大文字小文字を無視して突き合わせる。
import type { ExpectedMember } from "./expected-members";

/** Slack の users.list の1件 (使う項目だけ) */
export interface SlackUserLite {
  id: string;
  deleted?: boolean;
  is_bot?: boolean;
  name?: string;
  real_name?: string;
  profile?: { email?: string; real_name?: string; display_name?: string };
}

export interface DiffPerson {
  dubUserId: string;
  email: string;
  displayName: string;
  slackUserId: string | null;
}

export interface OutsidePerson {
  slackUserId: string;
  displayName: string;
  email: string | null;
}

export interface SlackSyncDiff {
  /** ロールの人のうち、Slack のチャンネルにもいる人の数 */
  inBoth: number;
  toAdd: DiffPerson[];
  outside: OutsidePerson[];
  unmatched: DiffPerson[];
}

const norm = (s: string | undefined | null): string => (s ?? "").trim().toLowerCase();

export function diffMembers(
  expected: readonly ExpectedMember[],
  slackUsers: readonly SlackUserLite[],
  slackMemberIds: readonly string[],
): SlackSyncDiff {
  const byEmail = new Map<string, SlackUserLite>();
  const byId = new Map<string, SlackUserLite>();
  for (const u of slackUsers) {
    byId.set(u.id, u);
    // 退会済み・bot は「人の突き合わせ先」にしない
    if (u.deleted || u.is_bot) continue;
    const e = norm(u.profile?.email);
    if (e && !byEmail.has(e)) byEmail.set(e, u);
  }
  const inChannel = new Set(slackMemberIds);
  const matchedSlackIds = new Set<string>();
  const toAdd: DiffPerson[] = [];
  const unmatched: DiffPerson[] = [];
  let inBoth = 0;

  for (const m of expected) {
    const su = byEmail.get(norm(m.email));
    const base = { dubUserId: m.id, email: m.email, displayName: m.displayName };
    if (!su) {
      unmatched.push({ ...base, slackUserId: null });
      continue;
    }
    matchedSlackIds.add(su.id);
    if (inChannel.has(su.id)) inBoth++;
    else toAdd.push({ ...base, slackUserId: su.id });
  }

  const outside: OutsidePerson[] = [];
  for (const id of slackMemberIds) {
    if (matchedSlackIds.has(id)) continue;
    const u = byId.get(id);
    if (u?.deleted || u?.is_bot) continue;
    outside.push({
      slackUserId: id,
      displayName: u?.profile?.display_name || u?.real_name || u?.profile?.real_name || u?.name || id,
      email: u?.profile?.email ?? null,
    });
  }

  const byName = (a: { displayName: string }, b: { displayName: string }) => a.displayName.localeCompare(b.displayName, "ja");
  toAdd.sort(byName);
  unmatched.sort(byName);
  outside.sort(byName);
  return { inBoth, toAdd, outside, unmatched };
}
