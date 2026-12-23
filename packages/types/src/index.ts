// @dub/types — single source of truth for all inter-service HTTP contract types.
// Type-only package (no runtime beyond the declared-list constants). index.ts does
// namespace re-export only (flat export forbidden; avoids name collisions).
// 19 namespaces + common (D14).

export * as common from "./common";
export * as gateway from "./gateway"; // #1  api-gateway
export * as auth from "./auth"; // #2  auth-service
export * as identity from "./identity"; // #3  identity-roster (+PERMISSION_CATALOG)
export * as event from "./event"; // #4  event-service
export * as task from "./task"; // #5  task-service
export * as team from "./team"; // canonical Team entity (shared across apps)
export * as gantt from "./gantt"; // #6  gantt-service
export * as ganttCalc from "./gantt-calc"; // #7  gantt-calc
export * as notification from "./notification"; // #8  notification
export * as fileMeta from "./file-meta"; // #9  file-meta
export * as auditLog from "./audit-log"; // #10 audit-log (+SYNC_AUDIT_ACTIONS)
export * as drive from "./drive"; // #11 drive-proxy
export * as githubSync from "./github-sync"; // #12 github-sync
export * as webhook from "./webhook"; // #13 webhook-ingest (envelope contract)
export * as deploy from "./deploy"; // #14 deploy-service
export * as mail from "./mail"; // #15 mail-gateway (2-stage stub)
export * as mailAutomation from "./mail-automation"; // #16 mail-automation
export * as chat from "./chat"; // #17 chat-service (RT frozen, rest STUB)
export * as mobile from "./mobile"; // MO3 mobile-bff (D14)
export * as member from "./member"; // member-service (運営メンバー管理; canonical shared Team)
export * as appRegistry from "./app-registry"; // canonical launcher app set ↔ per-app RBAC keys (SoT)
export * as policy from "./policy"; // RBAC policy layer (PDP): 無効/閲覧/編集 levels, capability flags, decisions
export * as lp from "./lp"; // lp-analytics (LP管理: 公開版切り替え)
export * as lpTickets from "./lp-tickets"; // lp-tickets (LP チケット販売: 券種・注文・クーポン) — fe2 LP管理と共有
export * as lpMarkdown from "./lp-markdown"; // LP お知らせ詳細の Markdown 描画・Google ドライブ画像 URL の正規化（LP Worker と LP管理で共用）
export * as lpSponsor from "./lp-sponsor"; // LP スポンサー募集（/sponsors の資料請求）— lp-analytics・fe2 LP管理・LP Worker で共有
export * as lpInsights from "./lp-insights"; // LP アクセス解析（cookie なし・日次集計）— LP Worker・api-gateway・lp-analytics・fe2 LP管理で共有
export * as meeting from "./meeting"; // drive-share-service /meetings (カレンダー > ミーティング)
export * as hr from "./hr"; // member-service /members/hr/* (人事: 応募→選考→参加→オンボーディング)
export * as hrForm from "./hr-interview-form"; // 人事: 面談申し込みフォーム (編集できる質問 + 回答 → 応募者)
export * as hrInterview from "./hr-interview"; // 人事: 面談の日程調整 (面談枠・案内メールの保留・公開の日程選択)
export * as hrResult from "./hr-interview-result"; // 人事: 面談結果の登録 (合否メール・合格のアカウント発行)
export * as goal from "./goal"; // member-service /members/goals (目標管理: チームの月間目標と KPI)
export * as accounting from "./accounting"; // member-service /members/accounting/issuer (会計: 団体の発行者情報・領収書が読む)
export * as privacyPolicy from "./privacy-policy"; // 公式サイト /privacy の既定の文案と本文の検査 (会計アプリで編集・LP Worker が描く)
export * as slackBot from "./slack-bot"; // chat-service /chat/slack-bots (Slack bot: Dub の Slack ボットで定型メッセージを送る)
export * as teirei from "./teirei"; // drive-share-service /meetings/teirei (定例 Meeting: カレンダーの定例 × Drive の議事録・資料)
export * as sns from "./sns"; // sns-service /sns/instagram/stories (SNS投稿: インスタのストーリーを Dub から出す)
export * as sponsor from "./sponsor"; // member-service /members/sponsor/* (スポンサー: 名刺の共有)

export const CONTRACT_VERSION = "1.0.0";
