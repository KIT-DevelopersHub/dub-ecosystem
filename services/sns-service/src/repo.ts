// D1-backed SnsRepo. Owns namespace `sns_*` only (enforced by @dub/db strict client).
import type { DbClient } from "@dub/db";
import type { sns } from "@dub/types";
import type { PostRow, SnsRepo } from "./types";

interface Db {
  id: string;
  provider: string;
  kind: string;
  original_name: string;
  r2_key: string;
  content_type: string;
  size_bytes: number;
  status: string;
  meta_container_id: string | null;
  meta_media_id: string | null;
  error_code: string | null;
  error_message: string | null;
  mode: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  last_checked_at: string | null;
  published_at: string | null;
}

const toRow = (r: Db): PostRow => ({
  id: r.id,
  provider: "instagram",
  kind: r.kind as sns.SnsPostKind,
  originalName: r.original_name,
  r2Key: r.r2_key,
  contentType: r.content_type,
  sizeBytes: r.size_bytes,
  status: r.status as sns.SnsPostStatus,
  metaContainerId: r.meta_container_id,
  metaMediaId: r.meta_media_id,
  errorCode: r.error_code,
  errorMessage: r.error_message,
  mode: r.mode as sns.SnsMode,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  lastCheckedAt: r.last_checked_at,
  publishedAt: r.published_at,
});

const COLUMN: Record<string, string> = {
  status: "status",
  metaContainerId: "meta_container_id",
  metaMediaId: "meta_media_id",
  errorCode: "error_code",
  errorMessage: "error_message",
  updatedAt: "updated_at",
  lastCheckedAt: "last_checked_at",
  publishedAt: "published_at",
};

export function createD1SnsRepo(db: DbClient): SnsRepo {
  return {
    async insert(r) {
      await db.run(
        `INSERT INTO sns_posts (id, provider, kind, original_name, r2_key, content_type, size_bytes, status, meta_container_id,
           meta_media_id, error_code, error_message, mode, created_by, created_at, updated_at, last_checked_at, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        r.id, r.provider, r.kind, r.originalName, r.r2Key, r.contentType, r.sizeBytes, r.status, r.metaContainerId,
        r.metaMediaId, r.errorCode, r.errorMessage, r.mode, r.createdBy, r.createdAt, r.updatedAt, r.lastCheckedAt, r.publishedAt,
      );
    },
    async get(id) {
      const r = await db.first<Db>("SELECT * FROM sns_posts WHERE id = ?", id);
      return r ? toRow(r) : null;
    },
    async list(limit) {
      return (await db.all<Db>("SELECT * FROM sns_posts ORDER BY created_at DESC, id DESC LIMIT ?", limit)).map(toRow);
    },
    async update(id, patch) {
      const sets: string[] = [];
      const binds: unknown[] = [];
      for (const [k, v] of Object.entries(patch)) {
        const col = COLUMN[k];
        if (!col || v === undefined) continue;
        sets.push(`${col} = ?`);
        binds.push(v);
      }
      if (sets.length === 0) return;
      await db.run(`UPDATE sns_posts SET ${sets.join(", ")} WHERE id = ?`, ...binds, id);
    },
    async claim(id, from, to, at) {
      const res = await db.run("UPDATE sns_posts SET status = ?, updated_at = ? WHERE id = ? AND status = ?", to, at, id, from);
      return res.meta.changes === 1;
    },
  };
}
