// 本人だけが読める受信箱 (T-914, 0030 mail_private_mailbox).
//
// A user turns this on for THEIR OWN mailbox. While on, their mail (received, sent, scheduled,
// and the archive@ copy of their sends) is hidden from every other account: mail:read_all
// oversight, role sharing / cross-role visibility, and 班・チームの閲覧 (#942). The filtering
// itself lives in repo.ts (inboundOwnerClause / ownerColumnClause) and managed-view.ts; this
// module only reads and writes the switch. Only the owner can turn it on or off (the routes
// use `ownerOf`), so no other account — admin included — can switch it off to look inside.
// Nothing is deleted: turning it off stamps disabled_at and restores the previous visibility exactly.
import type { DbClient } from "@dub/db";
import { nowIso } from "@dub/db";
import { DubError } from "@dub/errors";
import type { mail } from "@dub/types";

interface PrivateRow {
  owner_user_id: string;
  email: string;
  enabled_at: string;
  disabled_at: string | null;
  created_at: string;
}

export async function getPrivateMailbox(db: DbClient, owner: string): Promise<mail.MailPrivateMailboxSetting> {
  const row = await db.first<PrivateRow>("SELECT * FROM mail_private_mailbox WHERE owner_user_id = ? AND disabled_at IS NULL", owner);
  return { enabled: Boolean(row), since: row?.enabled_at ?? null };
}

/** True when `userId`'s mailbox is private (used by the 班・チーム view to refuse it). */
export async function isPrivateMailbox(db: DbClient, userId: string): Promise<boolean> {
  const row = await db.first<{ n: number }>("SELECT 1 AS n FROM mail_private_mailbox WHERE owner_user_id = ? AND disabled_at IS NULL", userId);
  return Boolean(row);
}

/** The subset of `userIds` whose mailbox is private. */
export async function privateMailboxOwners(db: DbClient, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db.all<{ owner_user_id: string }>(
    "SELECT owner_user_id FROM mail_private_mailbox WHERE disabled_at IS NULL AND owner_user_id IN (SELECT value FROM json_each(?))",
    JSON.stringify([...new Set(userIds)]),
  );
  return new Set(rows.map((r) => r.owner_user_id));
}

export function parsePrivateMailboxPut(body: unknown): { enabled: boolean } {
  const enabled = (body as { enabled?: unknown } | null)?.enabled;
  if (typeof enabled !== "boolean") throw new DubError("MAIL_INVALID_REQUEST", "enabled (boolean) required", { status: 400 });
  return { enabled };
}

/** Turn the switch on/off for the caller's own mailbox. `email` = the caller's roster address
 *  (required to turn ON: it is what hides the archive@ copies of their sends). */
export async function setPrivateMailbox(
  db: DbClient,
  owner: string,
  email: string | null,
  enabled: boolean,
): Promise<mail.MailPrivateMailboxSetting> {
  const now = nowIso();
  if (enabled) {
    if (!email) throw new DubError("MAIL_INVALID_REQUEST", "this account has no @developershub.jp address", { status: 400 });
    // Already on = no-op (keeps the original enabled_at).
    await db.run(
      "INSERT INTO mail_private_mailbox (owner_user_id, email, enabled_at, disabled_at, created_at) VALUES (?, ?, ?, NULL, ?)" +
        " ON CONFLICT(owner_user_id) DO UPDATE SET email = excluded.email," +
        " enabled_at = CASE WHEN mail_private_mailbox.disabled_at IS NULL THEN mail_private_mailbox.enabled_at ELSE excluded.enabled_at END," +
        " disabled_at = NULL",
      owner,
      email.trim().toLowerCase(),
      now,
      now,
    );
  } else {
    // Off = stamp, never a physical delete (the row stays as the record of when it was on).
    await db.run("UPDATE mail_private_mailbox SET disabled_at = ? WHERE owner_user_id = ? AND disabled_at IS NULL", now, owner);
  }
  return getPrivateMailbox(db, owner);
}
