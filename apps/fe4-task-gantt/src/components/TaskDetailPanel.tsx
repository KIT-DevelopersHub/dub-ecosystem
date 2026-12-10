import { useEffect, useMemo, useRef, useState } from "react";
import type { common, identity, task, team } from "@dub/types";
import { Button, Drawer, Icon, TextField, Textarea, Select, ConfirmDialog } from "@dub/ui";
import { allowedTransitions, BOARD_COLUMNS } from "../domain/status-transitions";
import { PRIORITY_LABEL, STATUS_LABEL, DATE_LABEL, dateInputFromIso, isoFromDateInput } from "../domain/task-form";
import { dependencyScopeOptions, pruneToScope, teamOf, type ScopeTask } from "../domain/task-hierarchy";
import { DateField } from "./DateField";
import { PredecessorPicker } from "./PredecessorPicker";
import { AssigneePicker } from "./AssigneePicker";
import { TaskStatusBadge } from "./TaskStatusBadge";
import { TaskTeamBadge } from "./TaskTeamBadge";
import { ASSIGNEE_REQUIRED_MESSAGE, deriveTaskTeam, hasAssignee } from "../domain/assignee";
import { useUserTeams } from "../api/useUserTeams";
import { TaskAttachmentsEditor } from "./TaskAttachmentsEditor";
import styles from "../styles/app.module.css";

const PRIORITIES: task.TaskPriority[] = ["low", "medium", "high", "urgent"];

/** Auto-save debounce: coalesce rapid edits (typing a title, flipping several selects)
 *  into ONE PATCH sent after the user pauses. 500ms sits in the 300–600ms sweet spot —
 *  long enough to batch a burst of keystrokes, short enough that "保存しました" feels instant. */
const AUTOSAVE_DEBOUNCE_MS = 500;

type SaveState = "idle" | "saving" | "saved" | "error";

/** Relation edits committed alongside the field patch (先行タスク＝依存 / 親子). */
export interface RelationEdit {
  parentChanged: boolean;
  parentTaskId: common.TaskId | null;
  depsChanged: boolean;
  dependsOnIds: common.TaskId[];
}

export interface TaskDetailPanelProps {
  task: task.Task;
  users: readonly identity.UserSummary[];
  teams?: readonly team.Team[];
  /** Persist an edit. Auto-save awaits the returned promise (if any) to drive the
   *  「保存中…／保存しました／保存に失敗しました」indicator: resolve `false` (or throw)
   *  on failure, anything else counts as success. */
  onSave: (patch: task.UpdateTaskRequest, relations: RelationEdit) => void | Promise<boolean>;
  onDelete: () => void;
  /** Called instead of opening the delete confirm when the task still has children
   *  (deleting would orphan them). The host surfaces this as a bottom-right warning
   *  toast (#375) — the old inline block message under the button was hard to notice. */
  onDeleteBlocked?: (childCount: number) => void;
  onClose: () => void;
  /** "ここから子タスクを作成": open the create modal with this task preset as the parent. */
  onCreateChild?: (parentId: common.TaskId) => void;
  /** "先行タスクを作成": create a new task and link it as this task's predecessor. */
  onCreatePredecessor?: (taskId: common.TaskId) => void;
  /** Candidate WBS parents (excludes this task). */
  parentOptions?: readonly { id: common.TaskId; title: string }[];
  /** This task's current WBS parent (親タスク), or null if top-level. */
  parentTaskId?: common.TaskId | null;
  /** every task with its team — predecessors are scoped to the task's team
   *  (ADR-0007: 同一チーム内なら別スコープ/別階層も依存可・別チームは不可). */
  scopeTasks?: readonly ScopeTask[];
  /** This task's current predecessors (先行タスク＝依存元). */
  dependsOnIds?: readonly common.TaskId[];
  /** The bar's DISPLAYED window (gantt row startsAt/endsAt). Seeds 開始日/期日 when the
   *  task has no explicit startAt/dueAt column yet — the gantt read model derives a bar
   *  window from dueAt (＋priority/CPM), so a task with only dueAt still SHOWS a start on
   *  its bar while its startAt column is null. Seeding from here makes 値(詳細)=バー=横軸. */
  barStartsAt?: common.ISODateTime | null;
  barEndsAt?: common.ISODateTime | null;
  /** True when this task is a WBS parent (work-package). A parent's bar span is the
   *  ROLLUP of its children, so the rolled bar window — not the parent's own (possibly
   *  stale) start_at/due_at column — is the authoritative value to show (症状#7 値ズレ). */
  hasChildren?: boolean;
  /** This task's subtree PLURALITY leaf status (recursive, any depth — see
   *  domain/child-progress), computed by the host from the SAME map that colours the
   *  gantt bars. When this task has children, this — NOT `task.status` — is the value
   *  shown in the status field/badge (症状#1: ドロップダウンが自分の status 列のままで
   *  子の集計と食い違う). Absent/undefined for a task with no children (nothing to
   *  aggregate; the field shows/edits `task.status` as before). */
  aggregatedStatus?: task.TaskStatus;
  fieldErrors?: Record<string, string>;
  canWrite: boolean;
  canDelete: boolean;
  /** #881: shown at the top when the task is read-only for this viewer (not assignee/creator). */
  readOnlyHint?: string;
  /** Debounce window (ms) before an edit auto-saves. Defaults to {@link AUTOSAVE_DEBOUNCE_MS};
   *  tests override it (e.g. 0) to assert the save synchronously. */
  autosaveDebounceMs?: number;
}

/** Side panel: edit form (title/status/priority/assignee/due) + delete confirm. */
export function TaskDetailPanel({
  task: t,
  users,
  teams = [],
  onSave,
  onDelete,
  onDeleteBlocked,
  onClose,
  onCreateChild,
  onCreatePredecessor,
  parentOptions = [],
  parentTaskId = null,
  scopeTasks = [],
  dependsOnIds = [],
  barStartsAt = null,
  barEndsAt = null,
  hasChildren = false,
  aggregatedStatus,
  fieldErrors,
  canWrite,
  canDelete,
  readOnlyHint,
  autosaveDebounceMs = AUTOSAVE_DEBOUNCE_MS,
}: TaskDetailPanelProps) {
  const [title, setTitle] = useState(t.title);
  const [description, setDescription] = useState(t.description ?? "");
  const [status, setStatus] = useState<task.TaskStatus>(t.status);
  const [priority, setPriority] = useState<task.TaskPriority>(t.priority);
  const [assigneeId, setAssigneeId] = useState<common.UserId | null>(t.assigneeId);
  // 担当チーム (#882) — exclusive with assigneeId (the picker sets one and clears the other).
  const curAssigneeTeam = t.assigneeTeamId ?? null;
  const [assigneeTeamId, setAssigneeTeamId] = useState<common.TeamId | null>(curAssigneeTeam);
  // 依頼者 (#881). Only tracked when the row carries the field (undefined = not loaded/unknown).
  const curRequester = t.requesterId;
  const [requesterId, setRequesterId] = useState<common.UserId | null | undefined>(curRequester);
  const [teamId, setTeamId] = useState<common.TeamId | null>(t.teamId ?? null);
  // Seed the date fields so 開始日/期日 always equal what the bar (and the axis) show.
  //  - LEAF task: prefer its own start_at/due_at column, falling back to the bar's derived
  //    window when the column is still null (real seed sets only due_at).
  //  - PARENT (work-package): its bar is the ROLLUP of its children, and its own
  //    start_at/due_at column is authoritatively null in the read model — but a stale value
  //    can linger in the task row from before it had children. The rolled bar window is the
  //    single source of truth, so it WINS over the stored column (症状#7 親子の値ズレ: detail
  //    /save must never show a parent date that disagrees with its children's rollup).
  const startInputSeed = dateInputFromIso(
    hasChildren ? barStartsAt ?? t.startAt ?? null : t.startAt ?? barStartsAt ?? null,
  );
  const dueInputSeed = dateInputFromIso(
    hasChildren ? barEndsAt ?? t.dueAt ?? null : t.dueAt ?? barEndsAt ?? null,
  );
  const [start, setStart] = useState<string | null>(startInputSeed);
  const [due, setDue] = useState<string | null>(dueInputSeed);
  // Relations (親子 / 先行タスク). Seeded from the gantt read model via props; the
  // panel is remounted per task (keyed on id) so these never go stale.
  const [parentId, setParentId] = useState<common.TaskId | null>(parentTaskId);
  const [deps, setDeps] = useState<common.TaskId[]>([...dependsOnIds]);
  const [confirming, setConfirming] = useState(false);

  // Predecessors are limited to this task's TEAM (ADR-0007): same-team tasks across any
  // hierarchy level, minus self. Cross-team tasks are excluded. Recomputes on team change.
  const depOptions = useMemo(
    () => dependencyScopeOptions(scopeTasks, teamId, t.id),
    [scopeTasks, teamId, t.id],
  );
  // How many tasks hang directly under this one (親タスクなら子の数を明示・feedback #39).
  const childCount = useMemo(
    () => scopeTasks.filter((s) => s.parentTaskId === t.id).length,
    [scopeTasks, t.id],
  );
  // 親子は同一チーム: このタスクが子（親を持つ）なら、チームは親のチームに固定し編集させない。
  // 親の付け替えで親のチームへ追従する（下の親セレクトの onChange）。親なし＝トップレベルなら自由。
  // サーバも 422 TASK_PARENT_CHILD_TEAM_MISMATCH で担保。
  const teamLockedToParent = parentId != null;
  const userTeams = useUserTeams();
  // 親タスク（子を持つ）のステータスは子孫タスクの内訳から自動集計される表示専用値
  // （親バーの色分け＝#374／再帰集計＝domain/child-progress）。手動で変えられると集計と
  // 食い違って挙動がおかしくなるため、子が1件以上ある間はステータス編集を無効化する。
  // childCount は scopeTasks 由来で子の増減に追従するので、最後の子が外れて0件になれば
  // 通常タスクとして自動的に編集可へ戻る。
  const statusLockedToChildren = childCount > 0;
  // ロック中に画面へ出す値。集計結果(aggregatedStatus)を優先し、まだ届いていなければ
  // 現在の status state にフォールバックする（集計はあくまで表示専用: `status`/`dirty`/
  // `save()` は一切これを経由しないので、自動保存が集計値で t.status を上書きすることはない）。
  const displayStatus: task.TaskStatus =
    statusLockedToChildren && aggregatedStatus != null ? aggregatedStatus : status;

  // status may move only to an allowed target (or stay) — same source as board D&D.
  // Locked (子を持つ親): the field is disabled and shows the AGGREGATED value, which is
  // never a manual transition target — offer every status so `displayStatus` always
  // matches a real option (otherwise a Select could render blank for an aggregated
  // value outside t.status's own transition set).
  const statusOptions = statusLockedToChildren
    ? BOARD_COLUMNS
    : [t.status, ...allowedTransitions(t.status)].filter((s, i, arr) => arr.indexOf(s) === i);
  const nextStartIso = isoFromDateInput(start);
  const nextDueIso = isoFromDateInput(due);
  // A date edit relative to the seeded (displayed) window.
  const datesChanged = start !== startInputSeed || due !== dueInputSeed;
  const curTeam = t.teamId ?? null;
  const parentChanged = parentId !== parentTaskId;
  const sameDeps =
    deps.length === dependsOnIds.length && deps.every((id) => dependsOnIds.includes(id));
  const depsChanged = !sameDeps;
  // メモ/詳細: an empty box clears the description (null), any text stores it.
  const curDescription = t.description ?? "";
  const descriptionChanged = description !== curDescription;
  const assigneeMissing = !hasAssignee({ assigneeId, assigneeTeamId });
  const dirty =
    title !== t.title ||
    descriptionChanged ||
    status !== t.status ||
    priority !== t.priority ||
    assigneeId !== t.assigneeId ||
    assigneeTeamId !== curAssigneeTeam ||
    requesterId !== curRequester ||
    teamId !== curTeam ||
    datesChanged ||
    parentChanged ||
    depsChanged;

  const save = () => {
    const patch: task.UpdateTaskRequest = { version: t.version };
    if (title !== t.title) patch.title = title;
    if (descriptionChanged) patch.description = description.trim() === "" ? null : description;
    if (status !== t.status) patch.status = status;
    if (priority !== t.priority) patch.priority = priority;
    if (assigneeId !== t.assigneeId) patch.assigneeId = assigneeId;
    if (assigneeTeamId !== curAssigneeTeam) patch.assigneeTeamId = assigneeTeamId;
    if (requesterId !== undefined && requesterId !== curRequester) patch.requesterId = requesterId;
    if (teamId !== curTeam) patch.teamId = teamId;
    // Any 開始日/期日 change materialises BOTH edges (startsAt↔startAt, endsAt↔dueAt) so the
    // saved task carries an explicit window. The gantt bar then equals the detail values
    // exactly (no re-derivation drift when startAt was previously null), and the optimistic
    // bar move matches the authoritative refetch — no post-save jump.
    if (datesChanged) {
      patch.startAt = nextStartIso;
      patch.dueAt = nextDueIso;
    }
    if (parentChanged) patch.parentTaskId = parentId;
    return onSave(patch, { parentChanged, parentTaskId: parentId, depsChanged, dependsOnIds: deps });
  };

  // ── Auto-save (保存ボタン廃止) ──────────────────────────────────────────────
  // No save button: every field/relation edit is debounced and persisted for the
  // user (optimistic reflection + rollback live in the host's onSave). A subtle
  // 「保存中…／保存しました」indicator replaces the button so the write stays visible.
  const [saveState, setSaveState] = useState<SaveState>("idle");
  // A stable fingerprint of the editable state — recomputed whenever any field/relation
  // changes, so the auto-save effect fires exactly once per distinct edit. description is
  // included so free-text 詳細 edits auto-save too (現main版で追加された項目).
  const signature = useMemo(
    () =>
      JSON.stringify([
        title,
        description,
        status,
        priority,
        assigneeId,
        assigneeTeamId,
        requesterId ?? null,
        teamId,
        start,
        due,
        parentId,
        [...deps].sort(),
      ]),
    [title, description, status, priority, assigneeId, assigneeTeamId, requesterId, teamId, start, due, parentId, deps],
  );
  // The signature already handed to onSave. Seeded to the mount state (== server truth),
  // it guards against re-firing the same save after the confirmed task/props flow back in.
  const savedSigRef = useRef(signature);
  // Always invoke the freshest save() closure (it captures the current field values).
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    if (!canWrite) return;
    if (!dirty) return; // matches the server — nothing to persist
    // 担当は必須: 担当なしの古いタスクは、担当を選ぶまで保存しない (選んだら他の変更と一緒に送る)。
    if (assigneeMissing) return;
    if (signature === savedSigRef.current) return; // this exact edit was already saved
    const handle = setTimeout(() => {
      savedSigRef.current = signature;
      setSaveState("saving");
      Promise.resolve(saveRef.current())
        .then((ok) => setSaveState(ok === false ? "error" : "saved"))
        .catch(() => setSaveState("error"));
    }, autosaveDebounceMs);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, dirty, canWrite, autosaveDebounceMs, assigneeMissing]);

  // Let 「保存しました」fade back to the idle hint so it stays a micro-indicator.
  useEffect(() => {
    if (saveState !== "saved") return;
    const h = setTimeout(() => setSaveState("idle"), 1600);
    return () => clearTimeout(h);
  }, [saveState]);

  return (
    // 詳細は右サイドバー(Drawer)。Drawer が自前でヘッダー(タイトル＋×閉じる)を描くので、
    // 本文をスクロール領域に、保存/削除/閉じるは常時見える固定フッターに置く(判断75②)。
    <Drawer open onClose={onClose} title="タスクの詳細" side="right" testId="fe4-detail-panel">
      <div className={styles.detailDrawer}>
        <div className={styles.detailDrawerScroll}>
      <div className={styles.detailPanelBody} aria-label="タスク詳細">
        <div className={styles.panelHeadInfo}>
          <TaskStatusBadge status={statusLockedToChildren ? displayStatus : t.status} />
          <TaskTeamBadge name={teams.find((tm) => tm.id === teamId)?.name} testId="fe4-detail-team-badge" />
        </div>
        {readOnlyHint && (
          <p className={styles.readOnlyHint} role="note" data-testid="fe4-detail-readonly-hint">
            {readOnlyHint}
          </p>
        )}

        <div className={styles.formField}>
          <label className={styles.formLabel} htmlFor="fe4-detail-title">
            タイトル
          </label>
          <TextField id="fe4-detail-title" value={title} disabled={!canWrite} onChange={setTitle} testId="fe4-detail-title" />
          {fieldErrors?.title && (
            <span className={styles.fieldError} data-testid="fe4-error-title">
              {fieldErrors.title}
            </span>
          )}
        </div>

        <div className={styles.formRow}>
          <div className={styles.formField}>
            <label className={styles.formLabel} htmlFor="fe4-detail-status">
              ステータス
            </label>
            <Select
              id="fe4-detail-status"
              value={displayStatus}
              disabled={!canWrite || statusLockedToChildren}
              onChange={(v) => setStatus(v as task.TaskStatus)}
              options={statusOptions.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
              testId="fe4-detail-status"
            />
            {statusLockedToChildren && (
              <p className={styles.fieldHint} data-testid="fe4-detail-status-locked">
                子タスクの進捗から自動集計されます（手動では変更できません）
              </p>
            )}
          </div>
          <div className={styles.formField}>
            <label className={styles.formLabel} htmlFor="fe4-detail-priority">
              重要度
            </label>
            <Select
              id="fe4-detail-priority"
              value={priority}
              disabled={!canWrite}
              onChange={(v) => setPriority(v as task.TaskPriority)}
              options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))}
              testId="fe4-detail-priority"
            />
          </div>
        </div>

        <div className={styles.formField}>
          <label className={styles.formLabel} htmlFor="fe4-detail-assignee">
            担当<span className={styles.req}>*</span>
          </label>
          <AssigneePicker
            id="fe4-detail-assignee"
            users={users}
            teams={teams}
            value={{ assigneeId, assigneeTeamId }}
            disabled={!canWrite}
            invalid={assigneeMissing}
            aria-describedby={assigneeMissing ? "fe4-detail-assignee-error" : undefined}
            onChange={(next) => {
              setAssigneeId(next.assigneeId);
              setAssigneeTeamId(next.assigneeTeamId);
              // チームは担当に従う（親タスクがある間は親のチーム固定）。
              if (teamLockedToParent) return;
              const derived = deriveTaskTeam(next, teamId, userTeams, teams.map((tm) => tm.id));
              if (derived !== teamId) {
                setTeamId(derived);
                // dependencies are same-team only (ADR-0007).
                setDeps((d) => pruneToScope(scopeTasks, derived, d).filter((id) => id !== t.id));
              }
            }}
            testId="fe4-detail-assignee"
          />
          {assigneeMissing && (
            <span id="fe4-detail-assignee-error" className={styles.fieldError} role="alert" data-testid="fe4-detail-assignee-error">
              {canWrite ? `${ASSIGNEE_REQUIRED_MESSAGE}（選ぶまで変更は保存されません）` : "担当が未設定です"}
            </span>
          )}
        </div>

        <div className={styles.formField}>
          <label className={styles.formLabel} htmlFor="fe4-detail-requester">
            依頼者（任意）
          </label>
          <Select
            id="fe4-detail-requester"
            value={requesterId ?? ""}
            disabled={!canWrite}
            onChange={(v) => setRequesterId(v ? (v as common.UserId) : null)}
            options={[{ value: "", label: "なし" }, ...users.map((u) => ({ value: u.id, label: u.displayName }))]}
            testId="fe4-detail-requester"
          />
        </div>

        {/* 開始日 / 終了日: a task with both gets an exact gantt bar (arrow-linkable). */}
        <div className={styles.formRow}>
          <div className={styles.formField}>
            <label className={styles.formLabel} htmlFor="fe4-detail-start">
              {DATE_LABEL.start}
            </label>
            <DateField id="fe4-detail-start" value={start} disabled={!canWrite} onChange={setStart} testId="fe4-detail-start" />
          </div>
          <div className={styles.formField}>
            <label className={styles.formLabel} htmlFor="fe4-detail-due">
              {DATE_LABEL.end}
            </label>
            <DateField id="fe4-detail-due" value={due} disabled={!canWrite} onChange={setDue} testId="fe4-detail-due" />
          </div>
        </div>

        {/* 子タスク数: shown when this task is itself a work-package (親). */}
        {childCount > 0 && (
          <div className={styles.detailChildCount} data-testid="fe4-detail-child-count">
            <span className={styles.detailChildCountLabel}>子タスク</span>
            <span className={styles.detailChildCountValue}>{childCount}個</span>
          </div>
        )}

        {/* 親子（親タスク）: change/detach which work-package this task hangs under. */}
        <div className={styles.formField}>
          <label className={styles.formLabel} htmlFor="fe4-detail-parent">
            親タスク（親子関係）
          </label>
          <Select
            id="fe4-detail-parent"
            value={parentId ?? ""}
            disabled={!canWrite}
            onChange={(v) => {
              const next = v ? (v as common.TaskId) : null;
              setParentId(next);
              // 親子は同一チーム: 親を付け替えたら子のチームを新しい親のチームへ合わせる（親子で
              // チームが食い違う状態を作らせない）。トップレベルへ分離（next=null）ならチームは維持。
              const parentTeam = next ? teamOf(scopeTasks, next) : teamId;
              if (next) setTeamId(parentTeam);
              // deps are team-scoped (ADR-0007): re-scope predecessors to the (parent's) team.
              setDeps((d) => pruneToScope(scopeTasks, parentTeam, d).filter((id) => id !== t.id));
            }}
            options={[{ value: "", label: "なし（トップレベル）" }, ...parentOptions.map((o) => ({ value: o.id, label: o.title }))]}
            testId="fe4-detail-parent"
          />
          {/* 関係タイプの変換: 親（親子）→ 先行（依存）。保存で親子/依存を一括反映。 */}
          {canWrite && parentId && (
            <button
              type="button"
              className={styles.relConvertBtn}
              onClick={() => {
                const p = parentId;
                setParentId(null);
                // detach to top-level, then keep p as a predecessor. The parent is the same
                // team as this task (親子は同一チーム), so it stays a valid same-team dep
                // (ADR-0007). Prune to this task's team to drop any cross-team leftovers.
                setDeps((d) => pruneToScope(scopeTasks, teamId, [...new Set([...d, p])]).filter((id) => id !== t.id));
              }}
              data-testid="fe4-detail-parent-to-dep"
            >
              ⇄ 先行タスク（依存）に変換
            </button>
          )}
        </div>

        {/* 先行タスク（依存）: add/remove predecessors after the fact (same team only).
            Each chip can be promoted to the 親タスク (依存→親子) via 「親に」. */}
        <div className={styles.formField}>
          <span className={styles.formLabel}>先行タスク（依存・同じチーム内のタスク）</span>
          <PredecessorPicker
            options={canWrite ? depOptions : []}
            value={deps}
            onChange={(next) => canWrite && setDeps(next)}
            {...(canWrite
              ? {
                  onPromoteToParent: (id: common.TaskId) => {
                    // 依存 → 親子: this predecessor becomes the parent; drop it from deps.
                    // Promoting a parent does not change this task's team, so the remaining
                    // predecessors stay same-team and are preserved (ADR-0007).
                    setParentId(id);
                    setDeps((d) => pruneToScope(scopeTasks, teamId, d.filter((x) => x !== id)).filter((x) => x !== t.id));
                  },
                }
              : {})}
            testId="fe4-detail-deps"
          />
        </div>

        {canWrite && (onCreateChild || onCreatePredecessor) && (
          <div className={styles.relCreateRow}>
            {onCreateChild && (
              <button type="button" className={styles.childCreateBtn} onClick={() => onCreateChild(t.id)} data-testid="fe4-detail-create-child">
                ＋ 子タスクを作成
                <span className={styles.childCreateHint}>このタスクを親にして新規作成（親子）</span>
              </button>
            )}
            {onCreatePredecessor && (
              <button type="button" className={styles.childCreateBtn} onClick={() => onCreatePredecessor(t.id)} data-testid="fe4-detail-create-predecessor">
                ＋ 先行タスクを作成
                <span className={styles.childCreateHint}>このタスクの先行（依存元）として新規作成</span>
              </button>
            )}
          </div>
        )}

        {/* 添付（ファイル・URL）: upload/add, list, download/open, delete. */}
        <TaskAttachmentsEditor taskId={t.id} canWrite={canWrite} />

        {/* 詳細（旧「内容」）: free-text body/notes. Moved to the very bottom of the panel
            per feedback ② — the everyday fields (ステータス/担当/日付…) stay above the fold,
            the long-form note sits last. */}
        <div className={styles.formField}>
          <label className={styles.formLabel} htmlFor="fe4-detail-description">
            詳細
          </label>
          <Textarea
            id="fe4-detail-description"
            value={description}
            disabled={!canWrite}
            onChange={setDescription}
            rows={4}
            placeholder="タスクの背景・手順・補足などを書けます"
            testId="fe4-detail-description"
          />
        </div>

      </div>
        </div>

        {/* 固定フッター: 本文スクロールと独立して常に見える(判断75②)。保存ボタンは廃止し、
            自動保存の状態インジケータ(左寄せ)＋削除/閉じる(右)を置く。 */}
        <div className={styles.detailDrawerFooter}>
          {canWrite && (
            <div
              className={styles.saveStatus}
              data-testid="fe4-detail-save-status"
              data-state={saveState}
              role="status"
              aria-live="polite"
            >
              {saveState === "saving" && (
                <>
                  <Icon name="refresh" size="sm" className={styles.saveSpin} />
                  <span>保存中…</span>
                </>
              )}
              {saveState === "saved" && (
                <>
                  <Icon name="check" size="sm" />
                  <span>保存しました</span>
                </>
              )}
              {saveState === "error" && <span>保存に失敗しました</span>}
              {saveState === "idle" &&
                (assigneeMissing ? (
                  <span className={styles.saveStatusHint} data-testid="fe4-detail-save-needs-assignee">担当を選ぶと保存されます</span>
                ) : (
                  <span className={styles.saveStatusHint}>変更は自動保存されます</span>
                ))}
            </div>
          )}
          {canDelete && !confirming && (
            <Button
              variant="danger"
              // A task with children cannot be deleted (it would orphan them). Hand the block
              // to the host as a bottom-right warning toast (#375) instead of confirming.
              onClick={() => (childCount > 0 ? onDeleteBlocked?.(childCount) : setConfirming(true))}
              testId="fe4-detail-delete"
            >
              削除
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} testId="fe4-detail-close">
            閉じる
          </Button>
        </div>
      </div>

      {/* Leaf (no children) delete confirm — a ConfirmDialog modal (#375), unified with
          運営メンバー削除 etc. A parent-with-children NEVER reaches here — its 削除 fires
          onDeleteBlocked (bottom-right warning toast), never a confirm. Rendered outside the
          Drawer's scroll region (it portals to <body> anyway). */}
      <ConfirmDialog
        open={confirming}
        title="タスクを削除しますか？"
        message="このタスクを削除します。この操作は取り消せません。"
        confirmLabel="削除する"
        cancelLabel="やめる"
        danger
        onConfirm={onDelete}
        onCancel={() => setConfirming(false)}
        testId="fe4-confirm-delete"
      />
    </Drawer>
  );
}
