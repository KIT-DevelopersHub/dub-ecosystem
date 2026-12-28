// T-1167 段階A: Dub のチャンネル ⇄ Slack の dub- チャンネルの対応表と、チャンネルに結んだロール。
// 管理者だけ (POLICY_TABLE: 編集 + chat:slack_import)。ここは D1 を読み書きするだけで、Slack には
// 一切アクセスしない (投稿・招待・外しなし)。ロール結びも段階A では記録のみで、人は動かさない。
// 形は slack-bots.ts に合わせる (version の楽観ロック・全クエリに org_id)。
import type { D1Database } from "@cloudflare/workers-types";
import { errors } from "@dub/errors";

export const SLACK_CHANNEL_PREFIX = "dub-";
export const MAX_ROLES_PER_CHANNEL = 20;

export interface SlackChannelMapDeps {
  db: D1Database;
  orgId: string;
  now: () => string;
  newId: () => string;
}

export interface SlackChannelMapEntry {
  id: string;
  dubChannelId: string;
  slackChannelId: string;
  slackChannelName: string;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface MapRow {
  id: string;
  dub_channel_id: string;
  slack_channel_id: string;
  slack_channel_name: string;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

const toWire = (r: MapRow): SlackChannelMapEntry => ({
  id: r.id,
  dubChannelId: r.dub_channel_id,
  slackChannelId: r.slack_channel_id,
  slackChannelName: r.slack_channel_name,
  version: r.version,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function parseInput(body: unknown): { dubChannelId: string; slackChannelId: string; slackChannelName: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const dubChannelId = str(b.dubChannelId);
  const slackChannelId = str(b.slackChannelId);
  const slackChannelName = str(b.slackChannelName).replace(/^#/, "");
  const bad: { field: string; reason: string }[] = [];
  if (!dubChannelId) bad.push({ field: "dubChannelId", reason: "required" });
  if (!/^[CG][A-Z0-9]{2,}$/.test(slackChannelId)) bad.push({ field: "slackChannelId", reason: "invalid" });
  if (!slackChannelName.startsWith(SLACK_CHANNEL_PREFIX) || slackChannelName.length === SLACK_CHANNEL_PREFIX.length) {
    bad.push({ field: "slackChannelName", reason: `must_start_with_${SLACK_CHANNEL_PREFIX}` });
  }
  if (bad.length) throw errors.validationFailed(bad);
  return { dubChannelId, slackChannelId, slackChannelName };
}

export class SlackChannelMap {
  constructor(private readonly deps: SlackChannelMapDeps) {}

  private async load(id: string): Promise<MapRow> {
    const row = await this.deps.db
      .prepare("SELECT * FROM chat_slack_channel_map WHERE id = ? AND org_id = ?")
      .bind(id, this.deps.orgId)
      .first<MapRow>();
    if (!row) throw errors.notFound("slack_channel_map", id);
    return row;
  }

  private async requireDubChannel(dubChannelId: string): Promise<void> {
    const ch = await this.deps.db.prepare("SELECT id FROM chat_channels WHERE id = ?").bind(dubChannelId).first<{ id: string }>();
    if (!ch) throw errors.notFound("channel", dubChannelId);
  }

  async list(): Promise<{ items: SlackChannelMapEntry[] }> {
    const res = await this.deps.db
      .prepare("SELECT * FROM chat_slack_channel_map WHERE org_id = ? ORDER BY slack_channel_name, id")
      .bind(this.deps.orgId)
      .all<MapRow>();
    return { items: (res.results ?? []).map(toWire) };
  }

  async create(body: unknown, userId: string): Promise<SlackChannelMapEntry> {
    const v = parseInput(body);
    await this.requireDubChannel(v.dubChannelId);
    const now = this.deps.now();
    const row: MapRow = {
      id: this.deps.newId(),
      dub_channel_id: v.dubChannelId,
      slack_channel_id: v.slackChannelId,
      slack_channel_name: v.slackChannelName,
      version: 1,
      created_by: userId,
      created_at: now,
      updated_at: now,
    };
    try {
      await this.deps.db
        .prepare(
          `INSERT INTO chat_slack_channel_map (id, org_id, dub_channel_id, slack_channel_id, slack_channel_name, version, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .bind(row.id, this.deps.orgId, row.dub_channel_id, row.slack_channel_id, row.slack_channel_name, userId, now, now)
        .run();
    } catch (err) {
      if (/UNIQUE/i.test(String((err as Error)?.message))) throw errors.conflict("SLACK_CHANNEL_MAP_ALREADY_MAPPED");
      throw err;
    }
    return toWire(row);
  }

  async update(id: string, body: unknown): Promise<SlackChannelMapEntry> {
    const expected = (body as { expectedVersion?: unknown } | null)?.expectedVersion;
    if (typeof expected !== "number" || !Number.isInteger(expected)) throw errors.validationFailed([{ field: "expectedVersion", reason: "required" }]);
    const v = parseInput(body);
    await this.requireDubChannel(v.dubChannelId);
    let changes = 0;
    try {
      const res = await this.deps.db
        .prepare(
          `UPDATE chat_slack_channel_map SET dub_channel_id = ?, slack_channel_id = ?, slack_channel_name = ?, version = version + 1, updated_at = ?
           WHERE id = ? AND org_id = ? AND version = ?`,
        )
        .bind(v.dubChannelId, v.slackChannelId, v.slackChannelName, this.deps.now(), id, this.deps.orgId, expected)
        .run();
      changes = res.meta?.changes ?? 0;
    } catch (err) {
      if (/UNIQUE/i.test(String((err as Error)?.message))) throw errors.conflict("SLACK_CHANNEL_MAP_ALREADY_MAPPED");
      throw err;
    }
    if (changes === 0) {
      await this.load(id); // 404 when gone
      throw errors.conflict("SLACK_CHANNEL_MAP_VERSION_CONFLICT");
    }
    return toWire(await this.load(id));
  }

  async remove(id: string): Promise<void> {
    const res = await this.deps.db.prepare("DELETE FROM chat_slack_channel_map WHERE id = ? AND org_id = ?").bind(id, this.deps.orgId).run();
    if ((res.meta?.changes ?? 0) === 0) throw errors.notFound("slack_channel_map", id);
  }

  async listRoles(channelId: string): Promise<{ channelId: string; roleIds: string[] }> {
    const res = await this.deps.db
      .prepare("SELECT role_id FROM chat_channel_roles WHERE org_id = ? AND channel_id = ? ORDER BY role_id")
      .bind(this.deps.orgId, channelId)
      .all<{ role_id: string }>();
    return { channelId, roleIds: (res.results ?? []).map((r) => r.role_id) };
  }

  /** そのチャンネルのロール結びを丸ごと置き換える (空配列で全部外す)。記録だけで、人は動かさない。 */
  async setRoles(channelId: string, body: unknown, userId: string): Promise<{ channelId: string; roleIds: string[] }> {
    const raw = (body as { roleIds?: unknown } | null)?.roleIds;
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string" || x.trim() === "" || x.length > 128)) {
      throw errors.validationFailed([{ field: "roleIds", reason: "must_be_string_array" }]);
    }
    const roleIds = [...new Set((raw as string[]).map((x) => x.trim()))].sort();
    if (roleIds.length > MAX_ROLES_PER_CHANNEL) throw errors.validationFailed([{ field: "roleIds", reason: "too_many" }]);
    await this.requireDubChannel(channelId);
    const now = this.deps.now();
    const stmts = [
      this.deps.db.prepare("DELETE FROM chat_channel_roles WHERE org_id = ? AND channel_id = ?").bind(this.deps.orgId, channelId),
      ...roleIds.map((r) =>
        this.deps.db
          .prepare("INSERT INTO chat_channel_roles (org_id, channel_id, role_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
          .bind(this.deps.orgId, channelId, r, userId, now),
      ),
    ];
    await this.deps.db.batch(stmts);
    return { channelId, roleIds };
  }
}
