import type { common, goal } from "@dub/types";
import styles from "../styles/app.module.css";

export interface TeamWeekProgressProps {
  data: goal.WeekProgressResponse | undefined;
  /** 選んでいるチーム。undefined = 全チーム。 */
  teamId: common.TeamId | undefined;
}

const md = (iso: string): string => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;

/**
 * チームの今週の達成率の帯。期限が今週 (月曜〜日曜) のタスクの完了/対象。
 * 対象 0 件は「対象なし」(0% にしない)。データが取れないときは何も出さない。
 */
export function TeamWeekProgress({ data, teamId }: TeamWeekProgressProps) {
  if (!data) return null;
  const rows = data.teams.filter((t) => (teamId ? t.teamId === teamId : t.dueTotal > 0));
  if (rows.length === 0) {
    if (teamId) return null;
    return (
      <div className={styles.weekBar} data-testid="fe4-week-progress">
        <span className={styles.weekLead}>
          今週（{md(data.weekStart)}〜{md(data.weekEnd)}）
        </span>
        <span className={styles.weekNone}>対象なし</span>
      </div>
    );
  }
  return (
    <div className={styles.weekBar} data-testid="fe4-week-progress">
      <span className={styles.weekLead}>
        今週（{md(data.weekStart)}〜{md(data.weekEnd)}）
      </span>
      {rows.map((t) => (
        <span key={t.teamId} className={styles.weekItem} data-testid={`fe4-week-${t.teamId}`}>
          <span className={styles.weekName}>{t.name}</span>
          {t.percent === null ? (
            <span className={styles.weekNone}>対象なし</span>
          ) : (
            <>
              <span>
                {t.dueDone}/{t.dueTotal} ＝ {t.percent}%
              </span>
              <span
                className={styles.weekTrack}
                role="progressbar"
                aria-valuenow={t.percent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`${t.name}の今週の達成率`}
              >
                <span className={styles.weekFill} style={{ width: `${t.percent}%` }} />
              </span>
            </>
          )}
        </span>
      ))}
    </div>
  );
}
