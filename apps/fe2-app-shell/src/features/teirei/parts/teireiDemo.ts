// 定例 Meeting の demo (VITE_DEMO): event-service /events/:eventId/teirei をメモリで真似る。
// 見本は evt_1 (北陸ITカンファレンス 2026) の「全体定例」に第15回・第16回。検査・次の回の作り方は本物と同じ @dub/types teirei。
import { teirei } from "@dub/types";

const PATH = /^\/api\/v1\/events\/([^/]+)\/teirei(?:\/([^/]+))?(?:\/(sessions)(?:\/([^/]+))?)?$/;

function json(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const problem = (code: string, message: string, status: number, details?: unknown) =>
  json({ error: { code, message, ...(details ? { details } : {}) } }, status);

function seedSessions(meetingId: string, at: string): teirei.MeetingSession[] {
  const first = teirei.defaultContent();
  first.attendees = ["代表", "スポンサー", "当日運営", "集客広報", "セッション", "会計", "開発"].map((name, i) => ({ id: `att_${i + 1}`, name, status: i === 3 ? "absent" : "present" }));
  first.decisions = [{ id: "dec_1", text: "12 月のカンファレンス情報は全体フォルダにまとめる" }];
  first.homework = [
    { id: "hw_1", text: "前夜祭の会場候補を 3 つ出す", assignee: "当日運営", due: "2026-11-30", done: false, fromNumber: null },
    { id: "hw_2", text: "作業チャンネルを作る", assignee: "開発", due: "2026-11-28", done: true, fromNumber: null },
  ];
  const s15: teirei.MeetingSession = { id: "tses_demo_15", meetingId, eventId: "evt_1", number: 15, date: "2026-11-23", content: first, version: 1, createdBy: "usr_demo", createdAt: at, updatedAt: at };

  const second = teirei.nextSessionContent(s15);
  const fill = (id: string, items: Array<[string, string?]>) => {
    const sec = second.sections.find((s) => s.id === id);
    if (sec) sec.items = items.map(([text, note], i) => ({ id: `${id}_d${i + 1}`, text, note: note ?? "" }));
  };
  fill("sec_notice", [
    ["12 月のカンファレンス情報は全体フォルダにある"],
    ["mini conference やるよ！ (しくじり LT)"],
    ["Lab2 は 206, 207 両方常に借りる (207 は黙々作業)"],
    ["作業チャンネルを作った"],
    ["デザインは集客広報に吸収"],
  ]);
  fill("sec_adr", [["登壇者のオファー金額", "65 万 + 別途交通費など"], ["前夜祭", "あり。軽食＋交流企画 (セッションなし)・担当は当日運営"]]);
  fill("sec_requests", [
    ["各チーム Meeting の有無 / 頻度は各 Org に裁量を持たせてほしい", "どちらにも持たせず、Org 全体で相談させてほしいです"],
    ["全体像を理解したいから Drive の Org 権限がほしい", "Org Meeting Minutes 以外は公開済みのため、変わらない見込みです"],
  ]);
  fill("sec_quiz", [["Dub の開催実績は？"], ["チームの種類は何チーム？"], ["北陸 IT カンファレンスのテーマは？"]]);
  second.attendees = second.attendees.map((a) => ({ ...a, status: a.name === "集客広報" ? "late" : "present" }));
  const s16: teirei.MeetingSession = { id: "tses_demo_16", meetingId, eventId: "evt_1", number: 16, date: "2026-11-30", content: second, version: 1, createdBy: "usr_demo", createdAt: at, updatedAt: at };
  return [s16, s15];
}

interface Row {
  meeting: Omit<teirei.Meeting, "latestSession" | "sessionCount">;
  sessions: teirei.MeetingSession[]; // 新しい回が先
}

export function createTeireiDemoStore(me: () => { id: string }) {
  const at = new Date().toISOString();
  const rows: Row[] = [
    {
      meeting: { id: "tmtg_demo_1", eventId: "evt_1", title: "全体定例", weekday: 1, startTime: "20:05", location: "Lab2 206", url: "", version: 1, createdBy: "usr_demo", createdAt: at, updatedAt: at },
      sessions: seedSessions("tmtg_demo_1", at),
    },
  ];
  let seq = 1;

  const wire = (r: Row): teirei.Meeting => {
    const top = r.sessions[0];
    return { ...r.meeting, sessionCount: r.sessions.length, latestSession: top ? { id: top.id, number: top.number, date: top.date } : null };
  };
  const invalid = (errors: teirei.MeetingFieldError[]) => problem("VALIDATION_FAILED", "Validation failed", 400, errors);

  function handle(method: string, pathname: string, body: unknown): Response | null {
    const m = pathname.match(PATH);
    if (!m) return null;
    const eventId = decodeURIComponent(m[1]!);
    const meetingId = m[2] === undefined ? null : decodeURIComponent(m[2]);
    const sessionId = m[4] === undefined ? null : decodeURIComponent(m[4]);
    const now = new Date().toISOString();

    if (meetingId === null) {
      if (method === "GET") return json({ items: rows.filter((r) => r.meeting.eventId === eventId).map(wire) } satisfies teirei.ListMeetingsResponse);
      if (method !== "POST") return null;
      const parsed = teirei.parseCreateMeeting(body);
      if (!parsed.ok) return invalid(parsed.errors);
      const { firstNumber, firstDate, ...settings } = parsed.value;
      const id = `tmtg_demo_${++seq}`;
      const session: teirei.MeetingSession = { id: `tses_demo_n${++seq}`, meetingId: id, eventId, number: firstNumber, date: firstDate, content: teirei.defaultContent(), version: 1, createdBy: me().id, createdAt: now, updatedAt: now };
      const row: Row = { meeting: { ...settings, id, eventId, version: 1, createdBy: me().id, createdAt: now, updatedAt: now }, sessions: [session] };
      rows.push(row);
      return json({ meeting: wire(row), session } satisfies teirei.CreateMeetingResponse, 201);
    }

    const row = rows.find((r) => r.meeting.id === meetingId && r.meeting.eventId === eventId);
    if (!row) return problem("NOT_FOUND", "teirei_meeting not found", 404);

    if (!m[3]) {
      if (method === "PUT") {
        const parsed = teirei.parseMeetingSettings(body);
        if (!parsed.ok) return invalid(parsed.errors);
        if ((body as { expectedVersion?: number }).expectedVersion !== row.meeting.version) return problem("CONFLICT", "teirei_meeting_version_conflict", 409);
        row.meeting = { ...row.meeting, ...parsed.value, version: row.meeting.version + 1, updatedAt: now };
        return json(wire(row));
      }
      if (method === "DELETE") {
        rows.splice(rows.indexOf(row), 1);
        return json(null, 204);
      }
      return null;
    }

    if (sessionId === null) {
      if (method === "GET") return json({ items: row.sessions } satisfies teirei.ListSessionsResponse);
      if (method !== "POST") return null;
      const date = (body as teirei.CreateNextSessionRequest | undefined)?.date;
      if (date !== undefined && !teirei.isIsoDate(date)) return invalid([{ field: "date", reason: "invalid" }]);
      const latest = row.sessions[0];
      const session: teirei.MeetingSession = {
        id: `tses_demo_n${++seq}`, meetingId, eventId,
        number: latest ? latest.number + 1 : 1,
        date: date ?? (latest ? teirei.nextMeetingDate(latest.date, row.meeting.weekday) : now.slice(0, 10)),
        content: latest ? teirei.nextSessionContent(latest) : teirei.defaultContent(),
        version: 1, createdBy: me().id, createdAt: now, updatedAt: now,
      };
      row.sessions.unshift(session);
      return json(session, 201);
    }

    const idx = row.sessions.findIndex((s) => s.id === sessionId);
    if (idx < 0) return problem("NOT_FOUND", "teirei_session not found", 404);
    const cur = row.sessions[idx]!;
    if (method === "PUT") {
      const parsed = teirei.parseUpdateSession(body);
      if (!parsed.ok) return invalid(parsed.errors);
      if (parsed.value.expectedVersion !== cur.version) return problem("CONFLICT", "teirei_session_version_conflict", 409);
      row.sessions[idx] = { ...cur, date: parsed.value.date, content: parsed.value.content, version: cur.version + 1, updatedAt: now };
      return json(row.sessions[idx]);
    }
    if (method === "DELETE") {
      row.sessions.splice(idx, 1);
      return json(null, 204);
    }
    return null;
  }

  return { handle };
}
