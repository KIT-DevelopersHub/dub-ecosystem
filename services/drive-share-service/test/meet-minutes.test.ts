// 議事録: the post-meeting read of the Meet transcript / Gemini notes (entries first, the Doc only
// when the entries are empty, retried until read), the per-meeting view rule and GET /meetings/:id/minutes.
import { describe, it, expect } from "vitest";
import { common, meeting } from "@dub/types";
import { createApp } from "../src/app";
import { createDriveShareService } from "../src/service";
import { createMockDriveShareClient } from "../src/mock-client";
import { createMockDocsClient, type DocsClient } from "../src/docs-client";
import { createInMemoryMeetingStore, type MeetingRow } from "../src/meetings-store";
import { createInMemoryMinutesStore } from "../src/minutes-store";
import { createMinutesService, formatTranscript, minutesCandidates, runMinutesIngest } from "../src/meet-minutes";
import { createEmptyMeetRecordsClient, createGoogleMeetRecordsClient, type MeetArtifact, type MeetRecordsClient, type MeetTranscriptEntry } from "../src/google/meet-records-client";
import type { ActiveUser } from "../src/role-membership";
import { AUTHED, buildAttendance, buildGoogleLink, buildMeetings, buildRoleGrants, fakeRoster, memAuthzHolding, stubGoogleAccount } from "./helpers";

const ORG = common.DUB_DEFAULT_ORG_ID;
const MEET = "https://meet.google.com/abc-defg-hij";
const USERS: ActiveUser[] = [
  { id: "usr_1", email: "one@dub.example", name: "山田 一郎", roleIds: ["role_dev"] },
  { id: "usr_3", email: "three@dub.example", name: "鈴木 三郎", roleIds: ["role_pr"] },
];
const roster = () => fakeRoster({}, { role_dev: "開発", role_pr: "広報" }, USERS);
const CONF = "conferenceRecords/c1";
// One-off meeting 10-12 21:00-22:00 JST (12:00-13:00Z). "now" is the next morning.
const NOW = "2026-10-13T00:00:00.000Z";

function row(over: Partial<MeetingRow> = {}): MeetingRow {
  return {
    targets: [{ kind: "role", id: "role_dev" }],
    id: "dsm_1",
    orgId: ORG,
    targetId: "role_dev",
    accountId: "dga_1",
    calendarId: "cal",
    googleEventId: "ev",
    title: "開発ミーティング",
    description: null,
    startsAt: "2026-10-12T12:00:00.000Z",
    durationMinutes: 60,
    recurrence: "none",
    until: null,
    meetUrl: MEET,
    htmlLink: null,
    createdBy: "usr_admin",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    syncedAt: "2026-10-01T00:00:00.000Z",
    ...over,
  };
}

interface FakeData {
  transcripts?: MeetArtifact[];
  entries?: Record<string, MeetTranscriptEntry[]>;
  notes?: MeetArtifact[];
  docs?: Record<string, string>;
  noConference?: boolean;
}
function fakes(data: FakeData) {
  const calls: string[] = [];
  const client: MeetRecordsClient = {
    ...createEmptyMeetRecordsClient(),
    async listConferences() {
      calls.push("conf");
      return data.noConference ? [] : [{ name: CONF, startTime: "2026-10-12T12:00:00Z", endTime: "2026-10-12T13:00:00Z" }];
    },
    async listParticipants() {
      calls.push("parts");
      return [
        { name: "conferenceRecords/c1/participants/p1", kind: "signed_in", googleUserId: "g1", displayName: "山田 一郎", earliestStartTime: "x", latestEndTime: null },
        { name: "conferenceRecords/c1/participants/p2", kind: "signed_in", googleUserId: "g2", displayName: "佐藤 二郎", earliestStartTime: "x", latestEndTime: null },
      ];
    },
    async listTranscripts() {
      calls.push("transcripts");
      return data.transcripts ?? [];
    },
    async listTranscriptEntries(t) {
      calls.push("entries");
      return data.entries?.[t] ?? [];
    },
    async listSmartNotes() {
      calls.push("notes");
      return data.notes ?? [];
    },
  };
  const docs: DocsClient = {
    ...createMockDocsClient(),
    async exportText(id) {
      calls.push(`export ${id}`);
      if (!(id in (data.docs ?? {}))) throw new Error("drive 404");
      return data.docs![id]!;
    },
  };
  return { client, docs, calls };
}

const T1 = "conferenceRecords/c1/transcripts/t1";
const E = (p: string, text: string, startTime: string): MeetTranscriptEntry => ({ participant: `conferenceRecords/c1/participants/${p}`, text, startTime });
const ENTRIES = { [T1]: [E("p1", "始めます", "2026-10-12T12:01:00Z"), E("p1", "議題は3つです", "2026-10-12T12:01:05Z"), E("p2", "了解です", "2026-10-12T12:02:00Z")] };

async function setup(data: FakeData, now = NOW) {
  const meetings = createInMemoryMeetingStore();
  await meetings.insertMeeting(row());
  const store = createInMemoryMinutesStore();
  const f = fakes(data);
  const run = (budget = 35, at = now) => runMinutesIngest({ meetings, store, client: f.client, docs: f.docs, orgId: ORG, now: () => at }, { budget });
  return { meetings, store, run, ...f };
}

describe("formatTranscript", () => {
  it("labels each line 話者名：発言, joins a speaker's consecutive lines and orders by time", () => {
    const names = new Map([["a", "山田"], ["b", "佐藤"]]);
    const nameOf = (p: string | null) => (p ? names.get(p) : undefined) ?? "（不明）";
    const text = formatTranscript(
      [{ participant: "b", text: "了解です", startTime: "2026-01-01T00:02:00Z" }, { participant: "a", text: "始めます", startTime: "2026-01-01T00:01:00Z" }, { participant: "a", text: "どうぞ", startTime: "2026-01-01T00:01:05Z" }, { participant: null, text: "…", startTime: "2026-01-01T00:03:00Z" }],
      nameOf,
    );
    expect(text).toBe("山田：始めます どうぞ\n佐藤：了解です\n（不明）：…");
  });
});

describe("runMinutesIngest", () => {
  it("reads the entries (not the Doc) with speaker names, and the Gemini notes from their Doc", async () => {
    const t = await setup({ transcripts: [{ name: T1, state: "FILE_GENERATED", docId: "doc_t" }], entries: ENTRIES, notes: [{ name: "n1", state: "FILE_GENERATED", docId: "doc_n" }], docs: { doc_n: "要点: 3つ決めた", doc_t: "DOC TEXT" } });
    const r = await t.run();
    expect(r).toEqual({ occurrences: 1, complete: true });
    expect(t.calls.some((c) => c === "export doc_t")).toBe(false);
    const rows = [...t.store.rows.values()].filter((x) => x.conferenceRecord !== "");
    expect(rows.find((x) => x.kind === "transcript")).toMatchObject({ status: "done", text: "山田 一郎：始めます 議題は3つです\n佐藤 二郎：了解です", docsDocumentId: "doc_t", attempts: 1 });
    expect(rows.find((x) => x.kind === "notes")).toMatchObject({ status: "done", text: "要点: 3つ決めた", docsDocumentId: "doc_n" });
    // Everything is final: the next run reads nothing.
    t.calls.length = 0;
    expect(await minutesCandidates({ meetings: t.meetings, store: t.store, orgId: ORG }, Date.parse(NOW) + 3600_000)).toEqual([]);
  });

  it("falls back to the transcript's Doc only when the entries are empty", async () => {
    const t = await setup({ transcripts: [{ name: T1, state: "FILE_GENERATED", docId: "doc_t" }], entries: {}, docs: { doc_t: "山田：Docの本文" } });
    await t.run();
    expect(t.calls).toContain("export doc_t");
    expect([...t.store.rows.values()].find((x) => x.kind === "transcript" && x.conferenceRecord)).toMatchObject({ status: "done", text: "山田：Docの本文" });
  });

  it("keeps a partial transcript pending and retries it until it is final", async () => {
    const t = await setup({ transcripts: [{ name: T1, state: "STARTED", docId: null }], entries: ENTRIES });
    await t.run();
    const first = [...t.store.rows.values()].find((x) => x.kind === "transcript" && x.conferenceRecord)!;
    expect(first.status).toBe("pending");
    expect(first.text).toContain("始めます");
    expect(await minutesCandidates({ meetings: t.meetings, store: t.store, orgId: ORG }, Date.parse(NOW) + 3600_000)).toHaveLength(1);
    // Next hour: the call has ended.
    const t2 = { ...t };
    (t.client as { listTranscripts: unknown }).listTranscripts = async () => [{ name: T1, state: "ENDED", docId: null }];
    await t2.run(35, "2026-10-13T01:00:00.000Z");
    const again = [...t.store.rows.values()].find((x) => x.kind === "transcript" && x.conferenceRecord)!;
    expect(again).toMatchObject({ status: "done", attempts: 2 });
  });

  it("an empty ended transcript with no Doc yet stays pending (the Doc appears later)", async () => {
    const t = await setup({ transcripts: [{ name: T1, state: "ENDED", docId: null }], entries: {} });
    await t.run();
    expect([...t.store.rows.values()].find((x) => x.kind === "transcript" && x.conferenceRecord)).toMatchObject({ status: "pending", text: "" });
  });

  it("a meeting nobody held leaves a ledger row and is looked at again only for a few hours", async () => {
    const t = await setup({ noConference: true });
    await t.run(35, "2026-10-12T14:00:00.000Z");
    expect([...t.store.rows.values()]).toMatchObject([{ conferenceRecord: "", status: "no_conference" }]);
    const deps = { meetings: t.meetings, store: t.store, orgId: ORG };
    expect(await minutesCandidates(deps, Date.parse("2026-10-12T15:00:00Z"))).toHaveLength(1);
    // The last look is the first one made 6 hours after the end; after it, nothing is read again.
    await t.run(35, "2026-10-12T20:00:00.000Z");
    expect(await minutesCandidates(deps, Date.parse("2026-10-13T20:00:00Z"))).toHaveLength(0);

  });

  it("a conference with no transcript is 'none': no row is shown, and it is not read forever", async () => {
    const t = await setup({});
    await t.run();
    expect([...t.store.rows.values()].filter((x) => x.conferenceRecord).map((x) => `${x.kind}:${x.status}`).sort()).toEqual(["notes:none", "transcript:none"]);
    expect(await minutesCandidates({ meetings: t.meetings, store: t.store, orgId: ORG }, Date.parse("2026-10-13T20:00:00Z"))).toHaveLength(0);
  });

  it("covers every ended Meeting, not only 定例; skips ones still running, without a Meet, or past the window", async () => {
    const meetings = createInMemoryMeetingStore();
    await meetings.insertMeeting(row({ id: "dsm_ended" }));
    await meetings.insertMeeting(row({ id: "dsm_running", startsAt: "2026-10-12T23:30:00.000Z" }));
    await meetings.insertMeeting(row({ id: "dsm_nomeet", meetUrl: null }));
    await meetings.insertMeeting(row({ id: "dsm_old", startsAt: "2026-08-01T12:00:00.000Z" }));
    const c = await minutesCandidates({ meetings, store: createInMemoryMinutesStore(), orgId: ORG }, Date.parse(NOW));
    expect(c.map((x) => x.m.id)).toEqual(["dsm_ended"]);
  });

  it("stops when the Google budget runs out and reports incomplete", async () => {
    const t = await setup({ transcripts: [{ name: T1, state: "FILE_GENERATED", docId: "doc_t" }], entries: ENTRIES });
    const r = await t.run(2);
    expect(r.complete).toBe(false);
    expect([...t.store.rows.values()].every((x) => x.status !== "done")).toBe(true);
  });

  it("an error reads as pending (retried), not as final", async () => {
    const t = await setup({ transcripts: [{ name: T1, state: "ENDED", docId: "doc_t" }], entries: {}, docs: {} });
    await t.run();
    expect(await minutesCandidates({ meetings: t.meetings, store: t.store, orgId: ORG }, Date.parse(NOW) + 3600_000)).toHaveLength(1);
  });
});

describe("the Meet records client (transcripts / entries / smartNotes)", () => {
  it("maps the REST shapes", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: string | URL) => {
      const u = new URL(String(input));
      urls.push(u.pathname);
      if (u.pathname.endsWith("/transcripts")) return Response.json({ transcripts: [{ name: "conferenceRecords/c1/transcripts/t1", state: "FILE_GENERATED", docsDestination: { document: "docT", exportUri: "x" } }] });
      if (u.pathname.endsWith("/entries")) return Response.json({ transcriptEntries: [{ participant: "conferenceRecords/c1/participants/p1", text: "こんにちは", startTime: "2026-10-12T12:01:00Z" }, { participant: "x" }] });
      if (u.pathname.endsWith("/smartNotes")) return Response.json({ smartNotes: [{ name: "conferenceRecords/c1/smartNotes/s1", state: "ENDED" }] });
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const client = createGoogleMeetRecordsClient({ token: { getAccessToken: async () => "tok", grantedScopes: async () => null }, fetchImpl });
    expect(await client.listTranscripts(CONF)).toEqual([{ name: "conferenceRecords/c1/transcripts/t1", state: "FILE_GENERATED", docId: "docT" }]);
    expect(await client.listTranscriptEntries("conferenceRecords/c1/transcripts/t1")).toEqual([{ participant: "conferenceRecords/c1/participants/p1", text: "こんにちは", startTime: "2026-10-12T12:01:00Z" }]);
    expect(await client.listSmartNotes(CONF)).toEqual([{ name: "conferenceRecords/c1/smartNotes/s1", state: "ENDED", docId: null }]);
  });
});

describe("GET /meetings/:id/minutes", () => {
  async function appFor(userHolds: Parameters<typeof memAuthzHolding>, over: Partial<MeetingRow> = {}) {
    const meetings = createInMemoryMeetingStore();
    await meetings.insertMeeting(row(over));
    const store = createInMemoryMinutesStore();
    await store.put({ meetingId: "dsm_1", occurrenceDate: "2026-10-12", conferenceRecord: CONF, kind: "transcript", text: "山田：全文", docsDocumentId: "d", status: "done", attempts: 1, fetchedAt: NOW });
    await store.put({ meetingId: "dsm_1", occurrenceDate: "2026-10-12", conferenceRecord: CONF, kind: "notes", text: "要点", docsDocumentId: "d2", status: "done", attempts: 1, fetchedAt: NOW });
    await store.put({ meetingId: "dsm_1", occurrenceDate: "2026-10-12", conferenceRecord: "", kind: "transcript", text: "", docsDocumentId: null, status: "done", attempts: 1, fetchedAt: NOW });
    await store.put({ meetingId: "dsm_1", occurrenceDate: "2026-10-05", conferenceRecord: "conferenceRecords/c0", kind: "transcript", text: "", docsDocumentId: null, status: "none", attempts: 1, fetchedAt: NOW });
    const client = createMockDriveShareClient();
    const { service: roleGrants } = buildRoleGrants({ drive: client, roster: fakeRoster({}) });
    return createApp({
      service: createDriveShareService({ client, config: { listPageSize: 50 } }),
      roleGrants,
      authz: memAuthzHolding(...userHolds),
      googleAccount: stubGoogleAccount(),
      meetings: async () => buildMeetings({ roster: roster(), calendarReady: true }).service,
      attendance: () => buildAttendance().service,
      googleLink: () => buildGoogleLink().service,
      minutes: () => createMinutesService({ meetings, store, roster: roster(), orgId: ORG }),
    });
  }
  const as = (id: string) => ({ "x-dub-user-id": id });

  it("an invited member sees the notes first, the full transcript, per conference; empty and ledger rows are left out", async () => {
    const res = await (await appFor([])).request("/meetings/dsm_1/minutes", { headers: as("usr_1") });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [{ date: "2026-10-12", conferenceRecord: CONF, notes: "要点", transcript: "山田：全文", pending: false }] });
  });

  it("someone the meeting does not invite gets 403", async () => {
    expect((await (await appFor([])).request("/meetings/dsm_1/minutes", { headers: as("usr_3") })).status).toBe(403);
  });

  it("the creator and a calendar:meetings_edit holder (admin) get 200 even when not invited", async () => {
    expect((await (await appFor([])).request("/meetings/dsm_1/minutes", { headers: as("usr_admin") })).status).toBe(200);
    expect((await (await appFor(["calendar:meetings_edit"])).request("/meetings/dsm_1/minutes", { headers: as("usr_3") })).status).toBe(200);
  });

  it("an unknown meeting is 404, a missing session 401", async () => {
    const app = await appFor(["calendar:meetings_edit"]);
    expect((await app.request("/meetings/nope/minutes", { headers: as("usr_1") })).status).toBe(404);
    expect((await app.request("/meetings/dsm_1/minutes")).status).toBe(401);
  });

  it("a meeting with nothing read yet answers an empty list", async () => {
    const meetings = createInMemoryMeetingStore();
    await meetings.insertMeeting(row());
    const svc = createMinutesService({ meetings, store: createInMemoryMinutesStore(), roster: roster(), orgId: ORG });
    expect(await svc.list("usr_1", "dsm_1", { editor: false })).toEqual({ items: [] } satisfies meeting.ListMeetingMinutesResponse);
  });
});
