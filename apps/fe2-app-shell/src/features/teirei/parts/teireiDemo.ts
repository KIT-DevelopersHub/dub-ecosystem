// 定例 Meeting の demo (VITE_DEMO): drive-share-service /meetings/teirei をメモリで真似る。定例は demo の
// カレンダー > ミーティング (繰り返しのもの) をそのまま使い、Drive は使わない: 作ったファイルは mock_ の ID で、
// 画面はダミーの見た目を埋め込む。一覧の作り方・前の回の探し方は本物と同じ @dub/types teirei / meeting。
import { meeting as meetingValues, teirei, type meeting } from "@dub/types";

const LIST = "/api/v1/meetings/teirei";
const DOC = /^\/api\/v1\/meetings\/teirei\/([^/]+)\/docs\/([^/]+)\/([^/]+)$/;
const AGENDA = /^\/api\/v1\/meetings\/teirei\/([^/]+)\/agenda\/([^/]+)$/;
const SETTINGS = /^\/api\/v1\/meetings\/teirei\/([^/]+)\/settings$/;
const DAY = 86_400_000;
const jst = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);

function json(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
const invalid = (field: string, reason: string) =>
  json({ error: { code: "VALIDATION_FAILED", message: "Validation failed", details: [{ field, reason }] } }, 400);

/** demo の見本テンプレート・フォルダ (この ID だけ「Drive に在る」ことにする)。 */
const KNOWN: Record<string, string> = {
  mock_tpl_minutes: teirei.DOC_MIME.minutes,
  mock_tpl_slides: teirei.DOC_MIME.slides,
  mock_folder_teirei: teirei.FOLDER_MIME,
};

export function createTeireiDemoStore(meetings: () => meeting.Meeting[], me: () => { id: string }) {
  const docs = new Map<string, teirei.MeetingDoc>();
  const settings = new Map<string, teirei.TeireiSettings>([["mtg_all", { minutesTemplateId: "mock_tpl_minutes", slidesTemplateId: "mock_tpl_slides", folderId: "mock_folder_teirei" }]]);
  const agendas = new Map<string, teirei.AgendaItem[]>();
  let seq = 0;
  const key = (m: string, d: string, k: string) => `${m}|${d}|${k}`;
  const recurring = () => meetings().filter((m) => m.recurrence !== "none");

  // 見本: 全体定例の直近の過去 2 回に資料、直近の回に議事録 (前の回からコピーを試せるように)。
  {
    const all = recurring().find((m) => m.id === "mtg_all");
    if (all) {
      const today = jst(Date.now());
      const past = meetingValues.occurrenceStarts(all, jst(Date.now() - 30 * DAY), today).map((o) => o.date).filter((d) => d < today).reverse();
      const at = new Date().toISOString();
      const put = (date: string, kind: teirei.DocKind) =>
        docs.set(key(all.id, date, kind), { meetingId: all.id, date, kind, fileId: `mock_seed_${kind}_${date}`, name: teirei.docName(all.title, date, kind), origin: "template", createdBy: "usr_demo", createdAt: at });
      if (past[0]) {
        put(past[0], "slides");
        put(past[0], "minutes");
      }
      if (past[1]) put(past[1], "slides");
    }
  }

  function list(): teirei.ListTeireiResponse {
    const now = Date.now();
    const from = jst(now - teirei.OCCURRENCE_PAST_DAYS * DAY);
    const to = jst(now + teirei.OCCURRENCE_FUTURE_DAYS * DAY);
    const items = recurring().map((m): teirei.TeireiMeeting => {
      const byDate = new Map<string, teirei.TeireiOccurrence>();
      for (const o of meetingValues.occurrenceStarts(m, from, to)) byDate.set(o.date, { date: o.date, startsAt: o.startsAt, minutes: null, slides: null });
      for (const d of docs.values()) {
        if (d.meetingId !== m.id) continue;
        const occ = byDate.get(d.date) ?? { date: d.date, startsAt: `${d.date}T00:00:00+09:00`, minutes: null, slides: null };
        occ[d.kind] = d;
        byDate.set(d.date, occ);
      }
      return {
        id: m.id, title: m.title, recurrence: m.recurrence as teirei.TeireiMeeting["recurrence"], startsAt: m.startsAt, durationMinutes: m.durationMinutes,
        until: m.until, targetName: m.targetName, meetUrl: m.meetUrl, htmlLink: m.htmlLink,
        settings: settings.get(m.id) ?? teirei.EMPTY_SETTINGS,
        occurrences: [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : -1)),
      };
    });
    return { items, account: { email: "hackit.dub@gmail.com" } };
  }

  const known = (id: string): string | null => {
    if (KNOWN[id]) return KNOWN[id]!;
    const d = [...docs.values()].find((x) => x.fileId === id);
    return d ? teirei.DOC_MIME[d.kind] : null;
  };

  function handle(method: string, pathname: string, body: unknown): Response | null {
    if (pathname === LIST) return method === "GET" ? json(list()) : null;
    const s = pathname.match(SETTINGS);
    if (s && method === "PUT") {
      const meetingId = decodeURIComponent(s[1]!);
      if (!recurring().some((m) => m.id === meetingId)) return json({ error: { code: "NOT_FOUND", message: "not found" } }, 404);
      const b = (body ?? {}) as Record<string, string>;
      const out: teirei.TeireiSettings = { ...teirei.EMPTY_SETTINGS };
      const fields: Array<[keyof teirei.UpdateSettingsRequest, keyof teirei.TeireiSettings, string]> = [
        ["minutesTemplate", "minutesTemplateId", teirei.DOC_MIME.minutes],
        ["slidesTemplate", "slidesTemplateId", teirei.DOC_MIME.slides],
        ["folder", "folderId", teirei.FOLDER_MIME],
      ];
      for (const [field, prop, mime] of fields) {
        const v = (b[field] ?? "").trim();
        if (!v) continue;
        const id = teirei.parseDriveFileId(v);
        if (!id) return invalid(field, "invalid_url");
        // demo は Drive が無いので、知らない ID も「見える」ことにして種類だけ見る。
        const type = known(id);
        if (type && type !== mime) return invalid(field, "wrong_type");
        out[prop] = id;
      }
      settings.set(meetingId, out);
      return json(out);
    }
    const ag = pathname.match(AGENDA);
    if (ag) {
      const meetingId = decodeURIComponent(ag[1]!);
      const date = decodeURIComponent(ag[2]!);
      const mtg = recurring().find((x) => x.id === meetingId);
      if (!mtg) return json({ error: { code: "NOT_FOUND", message: "not found" } }, 404);
      if (!teirei.isIsoDate(date)) return invalid("date", "invalid");
      if (meetingValues.occurrenceStarts(mtg, date, date).length === 0) return invalid("date", "not_an_occurrence");
      const k = `${meetingId}|${date}`;
      if (method === "GET") return json({ meetingId, date, items: agendas.get(k) ?? [] } satisfies teirei.AgendaResponse);
      if (method !== "PUT") return null;
      const raw = (body as { items?: unknown } | undefined)?.items;
      if (!Array.isArray(raw)) return invalid("items", "invalid");
      const items: teirei.AgendaItem[] = [];
      for (const r of raw as Array<Record<string, unknown>>) {
        const title = typeof r.title === "string" ? r.title.trim() : "";
        if (!title) return invalid("items", "required");
        const status = r.status ?? "todo";
        if (!teirei.isAgendaStatus(status)) return invalid("items", "invalid");
        items.push({ id: typeof r.id === "string" && r.id ? r.id : `agd_${++seq}`, title, minutes: typeof r.minutes === "number" ? r.minutes : null, slidePageId: typeof r.slidePageId === "string" && r.slidePageId ? r.slidePageId : null, status });
      }
      if (items.filter((x) => x.status === "doing").length > 1) return invalid("items", "multiple_doing");
      agendas.set(k, items);
      return json({ meetingId, date, items } satisfies teirei.AgendaResponse);
    }
    const m = pathname.match(DOC);
    if (!m) return null;
    const meetingId = decodeURIComponent(m[1]!);
    const date = decodeURIComponent(m[2]!);
    const kind = m[3]!;
    const mtg = recurring().find((x) => x.id === meetingId);
    if (!mtg) return json({ error: { code: "NOT_FOUND", message: "not found" } }, 404);
    if (!teirei.isIsoDate(date)) return invalid("date", "invalid");
    if (!teirei.isDocKind(kind)) return invalid("kind", "invalid");
    if (meetingValues.occurrenceStarts(mtg, date, date).length === 0) return invalid("date", "not_an_occurrence");
    const k = key(meetingId, date, kind);
    const at = new Date().toISOString();

    if (method === "DELETE") {
      docs.delete(k);
      return json(null, 204);
    }
    if (method === "PUT") {
      const id = teirei.parseDriveFileId(String((body as { url?: unknown } | undefined)?.url ?? ""));
      if (!id) return invalid("url", "invalid_url");
      const type = known(id);
      if (type && type !== teirei.DOC_MIME[kind]) return invalid("url", "wrong_type");
      const doc: teirei.MeetingDoc = { meetingId, date, kind, fileId: id.startsWith("mock_") ? id : `mock_linked_${id}`, name: `${teirei.DOC_KIND_LABELS[kind]} (紐付けた見本)`, origin: "linked", createdBy: me().id, createdAt: at };
      docs.set(k, doc);
      return json(doc);
    }
    if (method !== "POST") return null;
    const from = (body as { from?: unknown } | undefined)?.from;
    if (!teirei.isDocSource(from)) return invalid("from", "invalid");
    if (docs.has(k)) return json({ error: { code: "CONFLICT", message: "teirei_doc_exists" } }, 409);
    const occ = list().items.find((x) => x.id === meetingId)!.occurrences;
    if (from === "previous" && !teirei.previousDoc(occ, date, kind)) return invalid("from", "no_previous");
    const st = settings.get(meetingId) ?? teirei.EMPTY_SETTINGS;
    if (from === "template" && !(kind === "minutes" ? st.minutesTemplateId : st.slidesTemplateId)) return invalid("from", "no_template");
    const doc: teirei.MeetingDoc = { meetingId, date, kind, fileId: `mock_doc_${++seq}_${Date.now().toString(36)}`, name: teirei.docName(mtg.title, date, kind), origin: from, createdBy: me().id, createdAt: at };
    docs.set(k, doc);
    const roles = mtg.targets.filter((t) => t.kind === "role").map((t) => t.name);
    return json({ doc, sharedRoles: roles } satisfies teirei.CreateDocResponse, 201);
  }

  return { handle };
}
