// 定例 Meeting の当日リマインド: 定例の当日 12:00 (JST) に、決まった Slack チャンネルへ 1 件投稿する。
// 告知はスレッドに分けず、1 投稿に全文を書く。送るのは TeireiReminderDO のアラーム (cron ではない:
// Workers Free の cron は上限いっぱい)。Slack のトークンは chat-service だけが持ち、ここは SVC_CHAT の
// 内部ルート (POST /internal/slack-post) に「宛先と文」を渡すだけ。
//
// 文面: 定例ごとに D1 に持つ (無ければ DEFAULT_TEMPLATE)。{…} の所は送る日に埋める。値が無い変数を含む行は消す
// (議事録がまだ無い週は「議事録：」の行が出ない)。Meet の URL は定例の予定 (meetUrl) から取る。
// 二重投稿: 回 (定例 × 日付) ごとの記録を、投稿の前に「送信中」で取る。取れなければ送らない。
import { errors } from "@dub/errors";
import { meeting, teirei } from "@dub/types";
import type { DbClient } from "@dub/db";
import type { MeetingRow } from "./meetings-store";

// ---- 設定・記録の型 ----

export interface ReminderConfig {
  meetingId: string;
  enabled: boolean;
  /** Slack のチャンネル ID (C… / G…)。 */
  channelId: string;
  channelName: string | null;
  /** 投稿の表示名 (null = 既定)。 */
  senderName: string | null;
  /** 文面のひな形 (null = 既定)。 */
  message: string | null;
  /** 予定に Meet が無い時の URL。 */
  meetUrl: string | null;
  /** 「第 N 回」の基準: この日が第 N 回 (定例の間隔で数える)。 */
  numberBaseDate: string | null;
  numberBaseNo: number | null;
  updatedBy: string;
  updatedAt: string;
}

export type ReminderState = "sending" | "sent" | "failed";
export interface ReminderLog {
  meetingId: string;
  date: string;
  state: ReminderState;
  slackTs: string | null;
  errorCode: string | null;
  claimedAt: string;
  sentAt: string | null;
}

export interface ReminderStore {
  list(orgId: string): Promise<ReminderConfig[]>;
  get(orgId: string, meetingId: string): Promise<ReminderConfig | null>;
  put(orgId: string, c: ReminderConfig): Promise<void>;
  getLog(meetingId: string, date: string): Promise<ReminderLog | null>;
  latestLog(meetingId: string): Promise<ReminderLog | null>;
  /** 送る権利を取る。false = 既に送った・送信中 (古い送信中は引き継ぐ)・取れなかった。 */
  claim(orgId: string, meetingId: string, date: string, at: string, staleBefore: string): Promise<boolean>;
  markSent(meetingId: string, date: string, slackTs: string, at: string): Promise<void>;
  markFailed(meetingId: string, date: string, errorCode: string): Promise<void>;
}

interface ConfigRow {
  meeting_id: string;
  enabled: number;
  channel_id: string;
  channel_name: string | null;
  sender_name: string | null;
  message: string | null;
  meet_url: string | null;
  number_base_date: string | null;
  number_base_no: number | null;
  updated_by: string;
  updated_at: string;
}
interface LogRow {
  meeting_id: string;
  date: string;
  state: ReminderState;
  slack_ts: string | null;
  error_code: string | null;
  claimed_at: string;
  sent_at: string | null;
}

const toConfig = (r: ConfigRow): ReminderConfig => ({
  meetingId: r.meeting_id,
  enabled: r.enabled === 1,
  channelId: r.channel_id,
  channelName: r.channel_name,
  senderName: r.sender_name,
  message: r.message,
  meetUrl: r.meet_url,
  numberBaseDate: r.number_base_date,
  numberBaseNo: r.number_base_no,
  updatedBy: r.updated_by,
  updatedAt: r.updated_at,
});
const toLog = (r: LogRow): ReminderLog => ({
  meetingId: r.meeting_id,
  date: r.date,
  state: r.state,
  slackTs: r.slack_ts,
  errorCode: r.error_code,
  claimedAt: r.claimed_at,
  sentAt: r.sent_at,
});

export function createD1ReminderStore(db: DbClient): ReminderStore {
  return {
    async list(orgId) {
      return (await db.all<ConfigRow>("SELECT * FROM driveshare_teirei_reminders WHERE org_id = ?", orgId)).map(toConfig);
    },
    async get(orgId, meetingId) {
      const r = await db.first<ConfigRow>("SELECT * FROM driveshare_teirei_reminders WHERE org_id = ? AND meeting_id = ?", orgId, meetingId);
      return r ? toConfig(r) : null;
    },
    async put(orgId, c) {
      await db.run(
        "INSERT OR REPLACE INTO driveshare_teirei_reminders (org_id, meeting_id, enabled, channel_id, channel_name, sender_name, message, meet_url, number_base_date, number_base_no, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        orgId, c.meetingId, c.enabled ? 1 : 0, c.channelId, c.channelName, c.senderName, c.message, c.meetUrl, c.numberBaseDate, c.numberBaseNo, c.updatedBy, c.updatedAt,
      );
    },
    async getLog(meetingId, date) {
      const r = await db.first<LogRow>("SELECT * FROM driveshare_teirei_reminder_log WHERE meeting_id = ? AND date = ?", meetingId, date);
      return r ? toLog(r) : null;
    },
    async latestLog(meetingId) {
      const r = await db.first<LogRow>("SELECT * FROM driveshare_teirei_reminder_log WHERE meeting_id = ? ORDER BY date DESC LIMIT 1", meetingId);
      return r ? toLog(r) : null;
    },
    async claim(orgId, meetingId, date, at, staleBefore) {
      const ins = await db.run(
        "INSERT OR IGNORE INTO driveshare_teirei_reminder_log (org_id, meeting_id, date, state, claimed_at) VALUES (?, ?, ?, 'sending', ?)",
        orgId, meetingId, date, at,
      );
      if (ins.meta.changes > 0) return true;
      const upd = await db.run(
        "UPDATE driveshare_teirei_reminder_log SET state = 'sending', claimed_at = ?, error_code = NULL WHERE meeting_id = ? AND date = ? AND (state = 'failed' OR (state = 'sending' AND claimed_at < ?))",
        at, meetingId, date, staleBefore,
      );
      return upd.meta.changes > 0;
    },
    async markSent(meetingId, date, slackTs, at) {
      await db.run("UPDATE driveshare_teirei_reminder_log SET state = 'sent', slack_ts = ?, sent_at = ?, error_code = NULL WHERE meeting_id = ? AND date = ?", slackTs, at, meetingId, date);
    },
    async markFailed(meetingId, date, errorCode) {
      await db.run("UPDATE driveshare_teirei_reminder_log SET state = 'failed', error_code = ? WHERE meeting_id = ? AND date = ? AND state = 'sending'", errorCode, meetingId, date);
    },
  };
}

export function createInMemoryReminderStore(): ReminderStore {
  const configs = new Map<string, ReminderConfig>();
  const logs = new Map<string, ReminderLog>();
  const k = (m: string, d: string) => `${m}|${d}`;
  return {
    async list() {
      return [...configs.values()];
    },
    async get(_o, m) {
      return configs.get(m) ?? null;
    },
    async put(_o, c) {
      configs.set(c.meetingId, c);
    },
    async getLog(m, d) {
      return logs.get(k(m, d)) ?? null;
    },
    async latestLog(m) {
      return [...logs.values()].filter((l) => l.meetingId === m).sort((a, b) => (a.date < b.date ? 1 : -1))[0] ?? null;
    },
    async claim(_o, m, d, at, staleBefore) {
      const cur = logs.get(k(m, d));
      if (cur && !(cur.state === "failed" || (cur.state === "sending" && cur.claimedAt < staleBefore))) return false;
      logs.set(k(m, d), { meetingId: m, date: d, state: "sending", slackTs: null, errorCode: null, claimedAt: at, sentAt: null });
      return true;
    },
    async markSent(m, d, ts, at) {
      const cur = logs.get(k(m, d));
      if (cur) logs.set(k(m, d), { ...cur, state: "sent", slackTs: ts, sentAt: at, errorCode: null });
    },
    async markFailed(m, d, code) {
      const cur = logs.get(k(m, d));
      if (cur?.state === "sending") logs.set(k(m, d), { ...cur, state: "failed", errorCode: code });
    },
  };
}

// ---- 文面 ----

/** 変数: {月} {日} {曜日} {回数} {開始} {終了} {Meet} {議事録} {スライド} {フォルダ}。 */
export const DEFAULT_TEMPLATE = `<!channel>
【 {月} / {日} 全体定例 Meeting 当日のお知らせ 】

みなさま、お疲れ様です！
本日 {月} / {日}（{曜日}）は第 {回数} 回目の全体ミーティングです！！
時間：{開始}~{終了} になります。{開始} に始められるように集合お願いします！
場所：パフォーミングスタジオ（対面）＋ オンライン（Meet）
オンライン：Meet : {Meet}
議事録：{議事録}
スライド：{スライド}
登壇資料のフォルダ：{フォルダ}

本日の流れ
・{開始}〜20:30 連絡・報告（連絡事項／前回の宿題の確認／チーム進捗／相談）
・20:30〜{終了} みんなで考える時間（LT（カンファレンス参加報告）またはレク／カンファレンスに取り入れるものを考える）

事前のお願い
チーム進捗と相談事項は、本日 18:00 までにスライドへ事前記入をお願いします！当日話すのは困っていることだけです。（進捗は自チームの頁に「完了／次にやること／困っていること」、なければ「なし」。相談はスライドの「相談事項」の頁に）
前回の宿題（議事録の前回の Next Actions）を確認しておいてください！
最近カンファレンスに行ってきた人は、後半の LT で話してもらえると嬉しいです！本日 18:00 までにこのスレッドで教えてください（いなければレクをします）
登壇者 : 本日 18:00 までに登壇資料のフォルダへ資料の追加をお願いいたします！

出欠の取り方
各自この投稿にリアクションをお願いします！
オフライン参加 → :meow_attention:
オンライン参加 → :hamster_break-dance:
カメラ off の人は理由をスレッドに！！
欠席 → 本日 {月} / {日} の 18:00 までにスレッドへ連絡お願いします！

よろしくお願いします！`;

/** 値の無い変数を含む行は消し、できた空行の連続は 1 つにまとめる。知らない {…} はそのまま残す。 */
export function renderTemplate(template: string, vars: Readonly<Record<string, string | null>>): string {
  const out: string[] = [];
  for (const line of template.split("\n")) {
    let drop = false;
    const filled = line.replace(/\{([^{}\n]+)\}/g, (whole, name: string) => {
      if (!(name in vars)) return whole;
      const v = vars[name];
      if (v === undefined || v === null || v === "") {
        drop = true;
        return "";
      }
      return v;
    });
    if (!drop) out.push(filled);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const DAY_MS = 86_400_000;
const JST_MS = 9 * 3_600_000;
const jstDate = (ms: number): string => new Date(ms + JST_MS).toISOString().slice(0, 10);
const dayNumber = (date: string): number => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / DAY_MS;
const jstHm = (iso: string): string => new Date(Date.parse(iso) + JST_MS).toISOString().slice(11, 16);

/** 基準の日 (第 N 回) から date が第何回か。間隔で割り切れない・基準より前・月次は null。 */
export function occurrenceNumber(m: Pick<meeting.Meeting, "recurrence">, c: Pick<ReminderConfig, "numberBaseDate" | "numberBaseNo">, date: string): number | null {
  if (!c.numberBaseDate || c.numberBaseNo === null) return null;
  const step = m.recurrence === "weekly" ? 7 : m.recurrence === "biweekly" ? 14 : 0;
  if (step === 0) return null;
  const diff = dayNumber(date) - dayNumber(c.numberBaseDate);
  if (diff < 0 || diff % step !== 0) return null;
  return c.numberBaseNo + diff / step;
}

export const DEFAULT_SENDER = "Dub 定例リマインド";
export const MEET_URL_RE = /^https:\/\/meet\.google\.com\/[a-z0-9-]{6,}$/;
const CHANNEL_RE = /^[CG][A-Z0-9]{6,}$/;
const MAX_MESSAGE = 8000;

// ---- サービス ----

export interface ChatPoster {
  (p: { channelId: string; text: string; username: string }): Promise<{ ok: true; ts: string } | { ok: false; error: { code: string; message: string } }>;
}

export interface ReminderView {
  config: ReminderConfig | null;
  /** 設定が無い・消している時に使う既定の文面。 */
  defaultMessage: string;
  lastRun: ReminderLog | null;
}

export interface PreviewResult {
  date: string;
  text: string;
  /** 予定にも設定にも Meet の URL が無い (Meet の行は出ない)。 */
  meetMissing: boolean;
}

export interface RunResult {
  sent: number;
  failed: number;
  /** 一時的な失敗が残っている: 少し後にもう一度。 */
  retry: boolean;
}

export interface ReminderDeps {
  store: ReminderStore;
  /** 定例の行 (D1 の meetings)。 */
  meetings: () => Promise<MeetingRow[]>;
  /** 議事録・資料・フォルダ。 */
  docs: () => Promise<{ docs: teirei.MeetingDoc[]; settings: Map<string, teirei.TeireiSettings> }>;
  post: ChatPoster;
  orgId: string;
  now: () => string;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

export interface ReminderService {
  view(meetingId: string): Promise<ReminderView>;
  put(meetingId: string, body: unknown, userId: string): Promise<ReminderView>;
  preview(meetingId: string, date?: string): Promise<PreviewResult>;
  /** 試し送信: 指定のチャンネルに文を送る (記録は付けない。本番のチャンネルに送らないこと)。 */
  testSend(meetingId: string, body: unknown): Promise<{ ok: boolean; error?: { code: string; message: string } }>;
  /** 今日が当日の定例のうち、まだ送っていないものを送る (アラームから)。 */
  runDue(): Promise<RunResult>;
}

const bad = (field: string, reason: string) => errors.validationFailed([{ field, reason }]);
/** 待っても直らない Slack のエラー: 同じ日にやり直さない。 */
const PERMANENT = new Set(["channel_not_found", "is_archived", "invalid_auth", "account_inactive", "token_revoked", "not_authed", "missing_scope", "slack_bot_not_configured", "invalid_arguments", "msg_too_long", "restricted_action"]);
/** 「送信中」のまま放置された記録を引き継ぐまでの時間。 */
const STALE_MS = 10 * 60 * 1000;
/** 当日の何時から送るか (JST)。 */
export const REMINDER_HOUR_JST = 12;

export function createReminderService(deps: ReminderDeps): ReminderService {
  const { store, orgId } = deps;
  const log = deps.log ?? ((event, fields) => console.log(JSON.stringify({ service: "drive-share-service", event, ...fields })));

  async function findMeeting(meetingId: string): Promise<MeetingRow> {
    const m = (await deps.meetings()).find((x) => x.id === meetingId);
    if (!m || m.recurrence === "none") throw errors.notFound("teirei_meeting", meetingId);
    return m;
  }

  async function render(m: MeetingRow, c: ReminderConfig | null, date: string): Promise<PreviewResult> {
    const occ = meeting.occurrenceStarts(m, date, date)[0];
    if (!occ) throw bad("date", "not_an_occurrence");
    const { docs, settings } = await deps.docs();
    const doc = (kind: teirei.DocKind) => docs.find((d) => d.meetingId === m.id && d.date === date && d.kind === kind) ?? null;
    const minutes = doc("minutes");
    const slides = doc("slides");
    const folderId = settings.get(m.id)?.folderId ?? null;
    const meetUrl = m.meetUrl ?? c?.meetUrl ?? null;
    const no = c ? occurrenceNumber(m, c, date) : null;
    const end = new Date(Date.parse(occ.startsAt) + m.durationMinutes * 60_000).toISOString();
    const text = renderTemplate(c?.message ?? DEFAULT_TEMPLATE, {
      月: String(Number(date.slice(5, 7))),
      日: String(Number(date.slice(8, 10))),
      曜日: WEEKDAYS[new Date(dayNumber(date) * DAY_MS).getUTCDay()]!,
      回数: no === null ? null : String(no),
      開始: jstHm(occ.startsAt),
      終了: jstHm(end),
      Meet: meetUrl,
      議事録: minutes ? `https://docs.google.com/document/d/${minutes.fileId}/edit` : null,
      スライド: slides ? `https://docs.google.com/presentation/d/${slides.fileId}/edit` : null,
      フォルダ: folderId ? `https://drive.google.com/drive/folders/${folderId}` : null,
    });
    return { date, text, meetMissing: meetUrl === null };
  }

  async function viewOf(meetingId: string): Promise<ReminderView> {
    return { config: await store.get(orgId, meetingId), defaultMessage: DEFAULT_TEMPLATE, lastRun: await store.latestLog(meetingId) };
  }

  async function preview(meetingId: string, date?: string): Promise<PreviewResult> {
    const m = await findMeeting(meetingId);
    const today = jstDate(Date.parse(deps.now()));
    let d = date;
    if (d === undefined) {
      // 日付を省いたら、今日以降で最初の回。
      const next = meeting.occurrenceStarts(m, today, jstDate(Date.parse(deps.now()) + 120 * DAY_MS))[0];
      if (!next) throw bad("date", "no_upcoming_occurrence");
      d = next.date;
    } else if (!teirei.isIsoDate(d)) throw bad("date", "invalid");
    return render(m, await store.get(orgId, meetingId), d);
  }

  return {
    view: async (meetingId) => {
      await findMeeting(meetingId);
      return viewOf(meetingId);
    },

    async put(meetingId, body, userId) {
      await findMeeting(meetingId);
      const b = (body ?? {}) as Record<string, unknown>;
      const str = (field: string, max: number): string | null => {
        const v = b[field];
        if (v === undefined || v === null || v === "") return null;
        if (typeof v !== "string" || v.trim().length > max) throw bad(field, "invalid");
        return v.trim();
      };
      const channelId = str("channelId", 40);
      if (!channelId || !CHANNEL_RE.test(channelId)) throw bad("channelId", "invalid");
      if (b.enabled !== undefined && typeof b.enabled !== "boolean") throw bad("enabled", "invalid");
      const message = typeof b.message === "string" && b.message.trim() ? b.message.replace(/\r\n/g, "\n").trim() : null;
      if (message && message.length > MAX_MESSAGE) throw bad("message", "too_long");
      const meetUrl = str("meetUrl", 200);
      if (meetUrl && !MEET_URL_RE.test(meetUrl)) throw bad("meetUrl", "invalid");
      const baseDate = str("numberBaseDate", 10);
      const baseNo = b.numberBaseNo === undefined || b.numberBaseNo === null ? null : b.numberBaseNo;
      if ((baseDate === null) !== (baseNo === null)) throw bad("numberBaseDate", "both_or_none");
      if (baseDate !== null && (!teirei.isIsoDate(baseDate) || typeof baseNo !== "number" || !Number.isInteger(baseNo) || baseNo < 1 || baseNo > 9999)) throw bad("numberBaseNo", "invalid");
      const config: ReminderConfig = {
        meetingId,
        enabled: b.enabled === undefined ? true : b.enabled === true,
        channelId,
        channelName: str("channelName", 80),
        senderName: str("senderName", 80),
        message,
        meetUrl,
        numberBaseDate: baseDate,
        numberBaseNo: baseNo as number | null,
        updatedBy: userId,
        updatedAt: deps.now(),
      };
      await store.put(orgId, config);
      return viewOf(meetingId);
    },

    preview,

    async testSend(meetingId, body) {
      const b = (body ?? {}) as Record<string, unknown>;
      const channelId = typeof b.channelId === "string" ? b.channelId.trim() : "";
      if (!CHANNEL_RE.test(channelId)) throw bad("channelId", "invalid");
      const date = typeof b.date === "string" ? b.date : undefined;
      const config = await store.get(orgId, meetingId);
      const { text } = await preview(meetingId, date);
      const res = await deps.post({ channelId, text, username: config?.senderName ?? DEFAULT_SENDER });
      return res.ok ? { ok: true } : { ok: false, error: res.error };
    },

    async runDue() {
      const result: RunResult = { sent: 0, failed: 0, retry: false };
      const nowIso = deps.now();
      const nowMs = Date.parse(nowIso);
      const today = jstDate(nowMs);
      const configs = (await store.list(orgId)).filter((c) => c.enabled);
      if (configs.length === 0) return result;
      const rows = await deps.meetings();
      for (const c of configs) {
        const m = rows.find((x) => x.id === c.meetingId);
        const occ = m && m.recurrence !== "none" ? meeting.occurrenceStarts(m, today, today)[0] : undefined;
        if (!m || !occ) continue;
        // 12:00 より前・始まったあとは送らない。
        if (nowMs < Date.parse(`${today}T${String(REMINDER_HOUR_JST).padStart(2, "0")}:00:00+09:00`)) continue;
        if (nowMs >= Date.parse(occ.startsAt)) continue;
        const prev = await store.getLog(m.id, today);
        if (prev?.state === "sent") continue;
        if (prev?.state === "failed" && prev.errorCode !== null && PERMANENT.has(prev.errorCode)) continue;
        if (!(await store.claim(orgId, m.id, today, nowIso, new Date(nowMs - STALE_MS).toISOString()))) continue;
        try {
          const { text, meetMissing } = await render(m, c, today);
          if (meetMissing) log("teirei_reminder_no_meet_url", { meetingId: m.id, date: today });
          const res = await deps.post({ channelId: c.channelId, text, username: c.senderName ?? DEFAULT_SENDER });
          if (res.ok) {
            await store.markSent(m.id, today, res.ts, deps.now());
            log("teirei_reminder_sent", { meetingId: m.id, date: today });
            result.sent++;
          } else {
            await store.markFailed(m.id, today, res.error.code);
            log("teirei_reminder_failed", { meetingId: m.id, date: today, code: res.error.code });
            result.failed++;
            if (!PERMANENT.has(res.error.code)) result.retry = true;
          }
        } catch (err) {
          // chat-service に届かない・想定外: 記録を戻し、あとでもう一度。
          await store.markFailed(m.id, today, "post_error");
          log("teirei_reminder_error", { meetingId: m.id, date: today, message: err instanceof Error ? err.message : String(err) });
          result.failed++;
          result.retry = true;
        }
      }
      return result;
    },
  };
}
