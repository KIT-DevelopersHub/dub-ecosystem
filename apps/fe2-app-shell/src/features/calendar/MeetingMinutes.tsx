// 議事録 section of the meeting detail: the Meet transcript / Gemini notes Dub read after each
// occurrence, per occurrence — notes first, the full transcript folded. The text lives in Dub only
// (it is not shared on Drive); the API shows it to the invited, the creator and ミーティング編集 holders.
import { Badge, SkeletonList } from "@dub/ui";
import { useMeetingMinutesQuery } from "./useMeetings.tsx";

const muted = { color: "var(--dub-color-text-muted)", fontSize: "var(--dub-font-size-xs)" } as const;
const body = { color: "var(--dub-color-text-primary)", fontSize: "var(--dub-font-size-sm)", whiteSpace: "pre-wrap", wordBreak: "break-word" } as const;

export function MeetingMinutes({ meetingId }: { meetingId: string }): JSX.Element {
  const q = useMeetingMinutesQuery(meetingId);
  const tid = "calendar-meeting-minutes";
  const items = q.data?.items ?? [];

  return (
    <section
      aria-label="議事録"
      data-testid={tid}
      style={{ display: "flex", flexDirection: "column", gap: "var(--dub-space-2)", paddingTop: "var(--dub-space-3)", borderTop: "1px solid var(--dub-color-border-default)", marginTop: "var(--dub-space-2)" }}
    >
      <span style={{ fontSize: "var(--dub-font-size-sm)", fontWeight: "var(--dub-font-weight-medium)", color: "var(--dub-color-text-primary)" }}>議事録</span>
      {q.isPending ? (
        <SkeletonList rows={2} testId={`${tid}-loading`} />
      ) : q.isError ? (
        <span style={muted} data-testid={`${tid}-error`}>
          議事録を読み込めませんでした。時間をおいて開き直してください。
        </span>
      ) : items.length === 0 ? (
        <span style={muted} data-testid={`${tid}-empty`}>
          議事録はまだありません。会議が終わると、Meet の文字起こしが自動で取り込まれます。
        </span>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--dub-space-3)", maxHeight: "20rem", overflowY: "auto" }}>
          {items.map((it) => (
            <div key={`${it.date}|${it.conferenceRecord}`} data-testid={`${tid}-item`} style={{ display: "flex", flexDirection: "column", gap: "var(--dub-space-1)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "var(--dub-space-2)" }}>
                <span style={{ ...muted, fontWeight: "var(--dub-font-weight-medium)" }}>{it.date.replace(/-/g, "/")} の回</span>
                {it.pending ? (
                  <Badge tone="neutral" testId={`${tid}-pending`}>
                    取り込み中
                  </Badge>
                ) : null}
              </div>
              {it.notes ? (
                <div data-testid={`${tid}-notes`} style={{ display: "flex", flexDirection: "column", gap: "var(--dub-space-1)" }}>
                  <span style={muted}>メモ（Gemini）</span>
                  <span style={body}>{it.notes}</span>
                </div>
              ) : null}
              {it.transcript ? (
                <details data-testid={`${tid}-transcript`}>
                  <summary style={{ ...muted, cursor: "pointer" }}>文字起こしの全文</summary>
                  <div style={{ ...body, paddingTop: "var(--dub-space-1)" }}>{it.transcript}</div>
                </details>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
