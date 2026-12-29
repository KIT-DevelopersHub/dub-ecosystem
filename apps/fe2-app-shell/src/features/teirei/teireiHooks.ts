// 定例 Meeting のデータフック。一覧 (カレンダーの定例 × 回 × 議事録・資料) は 1 本のクエリで持ち、
// 作成・紐付け・外す・テンプレート設定はすべて楽観的 UI (先にキャッシュへ反映 → 失敗で戻す + エラートースト)。
// 作成中のファイルは仮の fileId (tmp_) で置き、埋め込みはスケルトンを出す。
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useToast } from "@dub/ui";
import { teirei } from "@dub/types";
import { queryKeys } from "../../lib/queryKeys.tsx";
import { ApiError, toDisplayableError } from "../../lib/api-client.tsx";
import { useTeireiApi } from "./TeireiProvider.tsx";

export const listKey = queryKeys.feature("teirei", "list");
type List = teirei.ListTeireiResponse;

const TEMP = "tmp_";
export const isTempDoc = (d: teirei.MeetingDoc): boolean => d.fileId.startsWith(TEMP);

const REASONS: Record<string, string> = {
  no_previous: "前の回にこの種類のファイルがありません。",
  no_template: "テンプレートが設定されていません。右上の設定から Drive の URL を入れてください。",
  invalid_url: "Google ドライブ / ドキュメント / スライドの URL を入れてください。",
  not_found: "共有の Google アカウントからそのファイルが見えません。Drive でこのアカウントにも共有してください。",
  wrong_type: "ファイルの種類が違います (議事録はドキュメント、資料はスライド、置き場はフォルダ)。",
  not_an_occurrence: "その日は定例の日ではありません。",
};

export function messageFor(err: unknown): string {
  if (ApiError.isApiError(err)) {
    if (err.status === 409) return "他の人が先に作りました。最新の内容を読み込み直しました。";
    const reason = Array.isArray(err.details) ? (err.details[0] as { reason?: string } | undefined)?.reason : undefined;
    if (reason && REASONS[reason]) return REASONS[reason]!;
    return toDisplayableError(err).message;
  }
  return "もう一度お試しください。";
}

function patchOccurrence(qc: QueryClient, meetingId: string, date: string, fn: (o: teirei.TeireiOccurrence) => teirei.TeireiOccurrence): void {
  qc.setQueryData<List>(listKey, (prev) =>
    prev
      ? { ...prev, items: prev.items.map((m) => (m.id === meetingId ? { ...m, occurrences: m.occurrences.map((o) => (o.date === date ? fn(o) : o)) } : m)) }
      : prev,
  );
}

export function useTeirei() {
  const api = useTeireiApi();
  return useQuery({ queryKey: listKey, queryFn: () => api.list(), staleTime: 30_000 });
}

function useOptimistic() {
  const qc = useQueryClient();
  const toast = useToast();
  return {
    qc,
    toast,
    async begin() {
      await qc.cancelQueries({ queryKey: listKey });
      return { snapshot: qc.getQueryData<List>(listKey) };
    },
    fail(title: string) {
      return (err: unknown, _v: unknown, c: { snapshot?: List } | undefined) => {
        qc.setQueryData(listKey, c?.snapshot);
        void qc.invalidateQueries({ queryKey: listKey });
        toast.show({ kind: "error", title, description: messageFor(err) });
      };
    },
  };
}

interface DocKey {
  meetingId: string;
  date: string;
  kind: teirei.DocKind;
}

const tempDoc = (k: DocKey, name: string, origin: teirei.DocOrigin, fileId = `${TEMP}${Date.now()}`): teirei.MeetingDoc => ({
  ...k, fileId, name, origin, createdBy: "", createdAt: new Date().toISOString(),
});

/** Drive に作って紐付ける (前の回 / テンプレート / 空)。 */
export function useCreateDoc(meetingTitle: string) {
  const api = useTeireiApi();
  const o = useOptimistic();
  return useMutation({
    mutationFn: ({ meetingId, date, kind, from }: DocKey & { from: teirei.DocSource }) => api.createDoc(meetingId, date, kind, { from }),
    onMutate: async (v) => {
      const ctx = await o.begin();
      patchOccurrence(o.qc, v.meetingId, v.date, (occ) => ({ ...occ, [v.kind]: tempDoc(v, teirei.docName(meetingTitle, v.date, v.kind), v.from) }));
      return ctx;
    },
    onSuccess: (res, v) => {
      patchOccurrence(o.qc, v.meetingId, v.date, (occ) => ({ ...occ, [v.kind]: res.doc }));
      const shared = res.sharedRoles.length > 0 ? `${res.sharedRoles.join("・")} に編集者として共有しました。` : "置き場フォルダの共有に従います。";
      o.toast.show({ kind: "success", title: `${teirei.DOC_KIND_LABELS[v.kind]}を Drive に作りました`, description: shared });
    },
    onError: o.fail("Drive にファイルを作れませんでした"),
  });
}

/** 既にある Drive のファイルを URL で紐付ける (共有は変えない)。 */
export function useLinkDoc() {
  const api = useTeireiApi();
  const o = useOptimistic();
  return useMutation({
    mutationFn: ({ meetingId, date, kind, url }: DocKey & { url: string }) => api.linkDoc(meetingId, date, kind, { url }),
    onMutate: async (v) => {
      const ctx = await o.begin();
      // 仮の表示は URL から読んだ ID で出す (名前はサーバが Drive から読む)。
      const id = teirei.parseDriveFileId(v.url);
      patchOccurrence(o.qc, v.meetingId, v.date, (occ) => ({ ...occ, [v.kind]: tempDoc(v, "読み込み中…", "linked", id ? `${TEMP}${id}` : undefined) }));
      return ctx;
    },
    onSuccess: (doc, v) => patchOccurrence(o.qc, v.meetingId, v.date, (occ) => ({ ...occ, [v.kind]: doc })),
    onError: o.fail("ファイルを紐付けられませんでした"),
  });
}

/** 紐付けを外す (Drive のファイルは消さない)。 */
export function useUnlinkDoc() {
  const api = useTeireiApi();
  const o = useOptimistic();
  return useMutation({
    mutationFn: ({ meetingId, date, kind }: DocKey) => api.unlinkDoc(meetingId, date, kind),
    onMutate: async (v) => {
      const ctx = await o.begin();
      patchOccurrence(o.qc, v.meetingId, v.date, (occ) => ({ ...occ, [v.kind]: null }));
      return ctx;
    },
    onError: o.fail("紐付けを外せませんでした"),
  });
}

export function useSaveSettings() {
  const api = useTeireiApi();
  const o = useOptimistic();
  return useMutation({
    mutationFn: ({ meetingId, body }: { meetingId: string; body: teirei.UpdateSettingsRequest }) => api.saveSettings(meetingId, body),
    onMutate: async ({ meetingId, body }) => {
      const ctx = await o.begin();
      const id = (v: string) => (v.trim() ? teirei.parseDriveFileId(v) : null);
      const next: teirei.TeireiSettings = { minutesTemplateId: id(body.minutesTemplate), slidesTemplateId: id(body.slidesTemplate), folderId: id(body.folder) };
      o.qc.setQueryData<List>(listKey, (prev) => (prev ? { ...prev, items: prev.items.map((m) => (m.id === meetingId ? { ...m, settings: next } : m)) } : prev));
      return ctx;
    },
    onSuccess: (saved, { meetingId }) =>
      o.qc.setQueryData<List>(listKey, (prev) => (prev ? { ...prev, items: prev.items.map((m) => (m.id === meetingId ? { ...m, settings: saved } : m)) } : prev)),
    onError: o.fail("設定を保存できませんでした"),
  });
}

// ---- 議題欄 (回ごとの議題リスト) ----

const agendaKey = (meetingId: string, date: string) => queryKeys.feature("teirei", "agenda", meetingId, date);

export function useAgenda(meetingId: string, date: string) {
  const api = useTeireiApi();
  return useQuery({ queryKey: agendaKey(meetingId, date), queryFn: () => api.getAgenda(meetingId, date), staleTime: 15_000 });
}

/** 議題を丸ごと置き換えて保存する (追加・並べ替え・進行の切り替え・削除はすべてこれ)。先にキャッシュへ反映 → 失敗で戻す。 */
export function useSaveAgenda(meetingId: string, date: string) {
  const api = useTeireiApi();
  const qc = useQueryClient();
  const toast = useToast();
  const key = agendaKey(meetingId, date);
  return useMutation({
    mutationFn: (items: teirei.UpdateAgendaRequest["items"]) => api.saveAgenda(meetingId, date, { items }),
    onMutate: async (items) => {
      await qc.cancelQueries({ queryKey: key });
      const snapshot = qc.getQueryData<teirei.AgendaResponse>(key);
      qc.setQueryData<teirei.AgendaResponse>(key, {
        meetingId,
        date,
        items: items.map((i, n) => ({ id: i.id ?? `tmp_${Date.now()}_${n}`, title: i.title, minutes: i.minutes ?? null, slidePageId: i.slidePageId ?? null, status: i.status ?? "todo" })),
      });
      return { snapshot };
    },
    onSuccess: (res) => qc.setQueryData(key, res),
    onError: (err, _v, c) => {
      qc.setQueryData(key, c?.snapshot);
      void qc.invalidateQueries({ queryKey: key });
      toast.show({ kind: "error", title: "議題を保存できませんでした", description: messageFor(err) });
    },
  });
}

// ---- カレンダー側の議事録 (Meet の文字起こし・Gemini のメモ) ----

/** その定例のカレンダー側の議事録 (全回ぶん)。会議のあとに自動で入るので、開くたびに読み直す (1 分は使い回す)。 */
export function useCalendarMinutes(meetingId: string) {
  const api = useTeireiApi();
  return useQuery({ queryKey: queryKeys.feature("teirei", "calendar-minutes", meetingId), queryFn: () => api.listCalendarMinutes(meetingId), staleTime: 60_000, retry: false });
}
