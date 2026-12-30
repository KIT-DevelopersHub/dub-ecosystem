// T-1167 段階A (PR3): Dub のチャンネルに結んだロールから「期待するメンバー」を出す。
// identity-roster の既存の内部ルート GET /internal/users?role=<roleId>&status=active を使う
// (新しいルートは足さない)。読むだけ。Slack には一切触れない。
//
// 決まり (松本さん 12/29):
//  1. 返り値の roleIds で絞り直す。?role= は資源ごと (scoped) のロール割り当ても拾うので、
//     org 全体のロールを持つ人だけを残す。
//  2. 取れなかったら照合を止める。取得の失敗を「メンバー0人」と見なすと、全員を外す差分が出る。
//     なので1ロールでも取れなければ upstreamUnavailable を投げ、途中までの結果は返さない。
//  3. 複数ロールの和集合 (id で重複を除く)。
import { errors } from "@dub/errors";
import { createServiceClient, type RequestContext } from "@dub/http";
import type { Fetcher } from "@cloudflare/workers-types";

export const MAX_ROLES_PER_LOOKUP = 20;
export const MAX_PAGES_PER_ROLE = 50;
const PAGE_LIMIT = 100;
const TARGET = "identity-roster";

export interface RosterUser {
  id: string;
  email: string;
  displayName: string;
  status: string;
  roleIds: string[];
}

export interface RosterPage {
  items: RosterUser[];
  nextCursor: string | null;
}

/** 1ページ取る。失敗は throw する (握りつぶさない)。 */
export type FetchRosterPage = (roleId: string, cursor: string | undefined) => Promise<RosterPage>;

export interface ExpectedMember {
  id: string;
  email: string;
  displayName: string;
  /** 結んだロールのうち、この人が持っているもの */
  viaRoleIds: string[];
}

export function rosterPageFetcher(fetcher: Fetcher, rc: RequestContext): FetchRosterPage {
  const client = createServiceClient(fetcher, { service: TARGET, caller: "chat-service" });
  return (roleId, cursor) =>
    client.get<RosterPage>(rc, "/internal/users", {
      query: { role: roleId, status: "active", limit: String(PAGE_LIMIT), ...(cursor ? { cursor } : {}) },
      timeoutMs: 5000,
      retry: false,
    });
}

export async function expectedMembers(roleIds: readonly string[], fetchPage: FetchRosterPage): Promise<ExpectedMember[]> {
  const wanted = [...new Set(roleIds)];
  if (wanted.length > MAX_ROLES_PER_LOOKUP) {
    throw errors.validationFailed([{ field: "roleIds", reason: "too_many" }]);
  }
  const byId = new Map<string, ExpectedMember>();
  for (const roleId of wanted) {
    let cursor: string | undefined;
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES_PER_ROLE) throw errors.upstreamUnavailable(TARGET, new Error("too_many_pages"));
      let res: RosterPage;
      try {
        res = await fetchPage(roleId, cursor);
      } catch (err) {
        throw errors.upstreamUnavailable(TARGET, err);
      }
      if (!res || !Array.isArray(res.items)) throw errors.upstreamUnavailable(TARGET, new Error("bad_shape"));
      for (const u of res.items) {
        // scoped だけの人を外す: roleIds に結んだロールが入っている人だけ。
        if (u.status !== "active" || !Array.isArray(u.roleIds) || !u.roleIds.includes(roleId)) continue;
        const cur = byId.get(u.id);
        if (cur) cur.viaRoleIds.push(roleId);
        else byId.set(u.id, { id: u.id, email: u.email, displayName: u.displayName, viaRoleIds: [roleId] });
      }
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}
