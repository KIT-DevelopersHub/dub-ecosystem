// 定例 Meeting のデータフック。イベントの中のアプリなので、ヘッダーで選んでいるイベント (useCurrentEventId) の定例だけを扱う。
// 書き込みはすべて楽観的 UI (先にキャッシュへ反映 → 失敗で戻す + エラートースト)。回の中身は打つたびに画面へ反映し、
// 少し止まったら保存する (useSessionAutosave)。保存は 1 本ずつ流し、楽観ロック (version) は最後に保存できた値を使う。
import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useToast } from "@dub/ui";
import { teirei } from "@dub/types";
import { queryKeys } from "../../lib/queryKeys.tsx";
import { ApiError, toDisplayableError } from "../../lib/api-client.tsx";
import { useTeireiApi } from "./TeireiProvider.tsx";

export const meetingsKey = (eventId: string) => queryKeys.feature("teirei", "meetings", eventId);
export const sessionsKey = (eventId: string, meetingId: string) => queryKeys.feature("teirei", "sessions", eventId, meetingId);

type Meetings = teirei.ListMeetingsResponse;
type Sessions = teirei.ListSessionsResponse;

const TEMP_PREFIX = "tmp_";
export const isTemp = (x: { id: string }): boolean => x.id.startsWith(TEMP_PREFIX);

export function messageFor(err: unknown): string {
  if (ApiError.isApiError(err) && err.status === 409) return "他の人が先に更新しました。最新の内容を読み込み直しました。";
  return ApiError.isApiError(err) ? toDisplayableError(err).message : "もう一度お試しください。";
}

function patchMeetings(qc: QueryClient, eventId: string, fn: (items: teirei.Meeting[]) => teirei.Meeting[]): void {
  qc.setQueryData<Meetings>(meetingsKey(eventId), (prev) => (prev ? { ...prev, items: fn(prev.items) } : prev));
}

function patchSessions(qc: QueryClient, eventId: string, meetingId: string, fn: (items: teirei.MeetingSession[]) => teirei.MeetingSession[]): void {
  qc.setQueryData<Sessions>(sessionsKey(eventId, meetingId), (prev) => (prev ? { ...prev, items: fn(prev.items) } : prev));
}

/** 回の並びから、定例カードに出す「一番新しい回」と回数を作り直す。 */
function syncLatest(qc: QueryClient, eventId: string, meetingId: string): void {
  const items = qc.getQueryData<Sessions>(sessionsKey(eventId, meetingId))?.items ?? [];
  const top = items[0];
  patchMeetings(qc, eventId, (ms) =>
    ms.map((m) => (m.id === meetingId ? { ...m, sessionCount: items.length, latestSession: top ? { id: top.id, number: top.number, date: top.date } : null } : m)),
  );
}

export function useMeetings(eventId: string | null) {
  const api = useTeireiApi();
  return useQuery({ queryKey: meetingsKey(eventId ?? ""), queryFn: () => api.list(eventId!), staleTime: 15_000, enabled: eventId !== null });
}

export function useSessions(eventId: string | null, meetingId: string | null) {
  const api = useTeireiApi();
  return useQuery({
    queryKey: sessionsKey(eventId ?? "", meetingId ?? ""),
    queryFn: () => api.sessions(eventId!, meetingId!),
    staleTime: 15_000,
    enabled: eventId !== null && meetingId !== null && !meetingId.startsWith(TEMP_PREFIX),
  });
}

export function useCreateMeeting(eventId: string) {
  const api = useTeireiApi();
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (body: teirei.CreateMeetingRequest) => api.create(eventId, body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: meetingsKey(eventId) });
      const snapshot = qc.getQueryData<Meetings>(meetingsKey(eventId));
      const now = new Date().toISOString();
      const { firstNumber, firstDate, ...settings } = body;
      const temp: teirei.Meeting = {
        ...settings, id: `${TEMP_PREFIX}${Date.now()}`, eventId, version: 1, sessionCount: 1,
        latestSession: { id: `${TEMP_PREFIX}s`, number: firstNumber, date: firstDate }, createdBy: "", createdAt: now, updatedAt: now,
      };
      patchMeetings(qc, eventId, (items) => [...items, temp]);
      return { snapshot, tempId: temp.id };
    },
    onSuccess: (res, _b, c) => {
      qc.setQueryData<Sessions>(sessionsKey(eventId, res.meeting.id), { items: [res.session] });
      patchMeetings(qc, eventId, (items) => items.map((m) => (m.id === c?.tempId ? res.meeting : m)));
    },
    onError: (err, _b, c) => {
      qc.setQueryData(meetingsKey(eventId), c?.snapshot);
      toast.show({ kind: "error", title: "定例を作成できませんでした", description: messageFor(err) });
    },
  });
}

export function useUpdateMeeting(eventId: string) {
  const api = useTeireiApi();
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: teirei.UpdateMeetingRequest }) => api.update(eventId, id, body),
    onMutate: async ({ id, body }) => {
      await qc.cancelQueries({ queryKey: meetingsKey(eventId) });
      const snapshot = qc.getQueryData<Meetings>(meetingsKey(eventId));
      const { expectedVersion, ...settings } = body;
      patchMeetings(qc, eventId, (items) => items.map((m) => (m.id === id ? { ...m, ...settings, version: expectedVersion + 1 } : m)));
      return { snapshot };
    },
    onSuccess: (saved) => patchMeetings(qc, eventId, (items) => items.map((m) => (m.id === saved.id ? saved : m))),
    onError: (err, _v, c) => {
      qc.setQueryData(meetingsKey(eventId), c?.snapshot);
      void qc.invalidateQueries({ queryKey: meetingsKey(eventId) });
      toast.show({ kind: "error", title: "定例を保存できませんでした", description: messageFor(err) });
    },
  });
}

export function useRemoveMeeting(eventId: string) {
  const api = useTeireiApi();
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (id: string) => api.remove(eventId, id),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: meetingsKey(eventId) });
      const snapshot = qc.getQueryData<Meetings>(meetingsKey(eventId));
      patchMeetings(qc, eventId, (items) => items.filter((m) => m.id !== id));
      return { snapshot };
    },
    onError: (err, _id, c) => {
      qc.setQueryData(meetingsKey(eventId), c?.snapshot);
      toast.show({ kind: "error", title: "定例を削除できませんでした", description: messageFor(err) });
    },
  });
}

/** 一番新しい回をコピーして次の回を作る。手元で同じ関数 (teirei.nextSessionContent) を使って先に一覧へ出す。 */
export function useCreateNextSession(eventId: string, meeting: teirei.Meeting) {
  const api = useTeireiApi();
  const qc = useQueryClient();
  const toast = useToast();
  const key = sessionsKey(eventId, meeting.id);
  return useMutation({
    mutationFn: (body: teirei.CreateNextSessionRequest) => api.createNext(eventId, meeting.id, body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: key });
      const snapshot = qc.getQueryData<Sessions>(key);
      const latest = snapshot?.items[0];
      const now = new Date().toISOString();
      const temp: teirei.MeetingSession = {
        id: `${TEMP_PREFIX}${Date.now()}`, meetingId: meeting.id, eventId,
        number: latest ? latest.number + 1 : 1,
        date: body.date ?? (latest ? teirei.nextMeetingDate(latest.date, meeting.weekday) : now.slice(0, 10)),
        content: latest ? teirei.nextSessionContent(latest) : teirei.defaultContent(),
        version: 1, createdBy: "", createdAt: now, updatedAt: now,
      };
      patchSessions(qc, eventId, meeting.id, (items) => [temp, ...items]);
      syncLatest(qc, eventId, meeting.id);
      return { snapshot, tempId: temp.id };
    },
    onSuccess: (saved, _b, c) => {
      patchSessions(qc, eventId, meeting.id, (items) => items.map((s) => (s.id === c?.tempId ? saved : s)));
      syncLatest(qc, eventId, meeting.id);
      toast.show({ kind: "success", title: `第${saved.number}回を作りました`, description: "前の回のアジェンダと出欠の名前をコピーし、終わっていない宿題を引き継ぎました。" });
    },
    onError: (err, _b, c) => {
      qc.setQueryData(key, c?.snapshot);
      syncLatest(qc, eventId, meeting.id);
      void qc.invalidateQueries({ queryKey: key });
      toast.show({ kind: "error", title: "次の回を作れませんでした", description: messageFor(err) });
    },
  });
}

export function useRemoveSession(eventId: string, meetingId: string) {
  const api = useTeireiApi();
  const qc = useQueryClient();
  const toast = useToast();
  const key = sessionsKey(eventId, meetingId);
  return useMutation({
    mutationFn: (id: string) => api.removeSession(eventId, meetingId, id),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: key });
      const snapshot = qc.getQueryData<Sessions>(key);
      patchSessions(qc, eventId, meetingId, (items) => items.filter((s) => s.id !== id));
      syncLatest(qc, eventId, meetingId);
      return { snapshot };
    },
    onError: (err, _id, c) => {
      qc.setQueryData(key, c?.snapshot);
      syncLatest(qc, eventId, meetingId);
      toast.show({ kind: "error", title: "回を削除できませんでした", description: messageFor(err) });
    },
  });
}

export type SaveStatus = "saved" | "pending" | "saving" | "error";
export type SessionDraft = Pick<teirei.MeetingSession, "date" | "content">;

const AUTOSAVE_MS = 700;

/**
 * 回の中身の下書き。edit() は画面とキャッシュへすぐ反映し (楽観的)、少し止まったら PUT する。
 * 失敗したら最後に保存できた中身へ戻してトーストを出す (409 は読み込み直す)。
 */
export function useSessionAutosave(eventId: string, meetingId: string, session: teirei.MeetingSession) {
  const api = useTeireiApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<SessionDraft>({ date: session.date, content: session.content });
  const [status, setStatus] = useState<SaveStatus>("saved");
  const draftRef = useRef<SessionDraft>(draft);
  const savedRef = useRef<SessionDraft>(draft);
  const versionRef = useRef(session.version);
  const pendingRef = useRef(false);
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idRef = useRef(session.id);

  const reset = useCallback((s: teirei.MeetingSession) => {
    const d = { date: s.date, content: s.content };
    draftRef.current = d;
    savedRef.current = d;
    versionRef.current = s.version;
    pendingRef.current = false;
    idRef.current = s.id;
    setDraft(d);
    setStatus("saved");
  }, []);

  // 別の回を開いた時だけ読み直す (自分の保存でキャッシュが変わっても下書きは上書きしない)。
  useEffect(() => {
    if (idRef.current !== session.id) reset(session);
  }, [session, reset]);

  const flush = useCallback(async (): Promise<void> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (inFlightRef.current || !pendingRef.current || isTemp({ id: idRef.current })) return;
    const sessionId = idRef.current;
    const body = draftRef.current;
    pendingRef.current = false;
    inFlightRef.current = true;
    setStatus("saving");
    try {
      const saved = await api.updateSession(eventId, meetingId, sessionId, { ...body, expectedVersion: versionRef.current });
      if (idRef.current !== sessionId) return;
      versionRef.current = saved.version;
      savedRef.current = body;
      patchSessions(qc, eventId, meetingId, (items) => items.map((s) => (s.id === saved.id ? { ...saved, ...draftRef.current } : s)));
      setStatus(pendingRef.current ? "pending" : "saved");
    } catch (err) {
      if (idRef.current !== sessionId) return;
      toast.show({ kind: "error", title: "回の内容を保存できませんでした", description: messageFor(err) });
      if (ApiError.isApiError(err) && err.status === 409) {
        await qc.refetchQueries({ queryKey: sessionsKey(eventId, meetingId) });
        const fresh = qc.getQueryData<Sessions>(sessionsKey(eventId, meetingId))?.items.find((s) => s.id === sessionId);
        if (fresh) reset(fresh);
        return;
      }
      // 最後に保存できた中身へ戻す。
      const back = savedRef.current;
      draftRef.current = back;
      pendingRef.current = false;
      setDraft(back);
      patchSessions(qc, eventId, meetingId, (items) => items.map((s) => (s.id === sessionId ? { ...s, ...back } : s)));
      setStatus("error");
    } finally {
      inFlightRef.current = false;
      if (pendingRef.current && idRef.current === sessionId) void flush();
    }
  }, [api, eventId, meetingId, qc, reset, toast]);

  const edit = useCallback(
    (fn: (d: SessionDraft) => SessionDraft) => {
      const next = fn(draftRef.current);
      draftRef.current = next;
      pendingRef.current = true;
      setDraft(next);
      setStatus("pending");
      patchSessions(qc, eventId, meetingId, (items) => items.map((s) => (s.id === idRef.current ? { ...s, ...next } : s)));
      if (idRef.current === session.id && next.date !== session.date) syncLatest(qc, eventId, meetingId);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => void flush(), AUTOSAVE_MS);
    },
    [eventId, meetingId, qc, flush, session.id, session.date],
  );

  // 画面を離れる・別の回に移る時は待たずに保存する。
  useEffect(() => () => void flush(), [flush, session.id]);

  return { draft, edit, status, flush };
}
