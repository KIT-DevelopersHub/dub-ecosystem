# LP管理: セクション切替と公開設定の統合（設計案）

Status: 設計案（未実装）。ブランチ `design/lp-admin-sections`。

## 目次

1. [現状の構造](#1-現状の構造)
2. [提案するしくみ](#2-提案するしくみ)
3. [管理画面の UI 案](#3-管理画面の-ui-案)
4. [実装の分割案](#4-実装の分割案)
5. [決めてほしいこと](#5-決めてほしいこと)

---

## 1. 現状の構造

### LP管理（`apps/fe2-app-shell/src/features/lp`）

- タブは 6 つで、URL に紐づく（`LpTabs.tsx`）。
  - バージョン `/lp`（`LpManagementScreen`）
  - プレビュー `/lp/preview`（`LpPreviewScreen`）
  - 流入URL `/lp/links`
  - ログ管理 `/lp/visits`
  - チケット `/lp/tickets`
  - 登壇者募集 `/lp/proposals`
- **本番側 = 「バージョン」タブ。** 版の一覧は `lpVersions.ts` の静的カタログ。「公開中」はサーバーのフラグ（`GET /api/v1/lp/publish`）で決まる。`lp:publish` を持つ人は「この版を公開」を押せて、`Modal` で確認したあと楽観的に切り替わる。
- **プレビュー側 = 「プレビュー」タブ。** 何も保存しない。版・チケットあり/なし・登壇者募集あり/なしを選ぶと `?version=&tickets=on|off&proposals=on|off` の URL を作り、`LpViewer` で開く。条件は開いた人にだけ効く。チケットはテスト購入トークンを発行できる。
- 2 つのタブは別々の画面で、使っている部品も違う。

### 公開・本番反映のしくみ

- 公開中の版は D1 `lp_publish`（site ごとに 1 行・`0002_publish.sql`）に入っている。lp-analytics（`services/lp-analytics/src/app.ts`）の `POST /lp/publish` で切り替える。必要な権限は `lp` の edit と `lp:publish`。
- LP Worker（`apps/lp-conference-next/worker/index.ts`）は service binding `LP_FLAG` 経由で `/lp/internal/publish`・`/lp/internal/tickets`・`/lp/internal/proposals` を読む。どれも **30 秒キャッシュ**。取れなかったときは前回の正常値、それも無ければ `DEFAULT_VERSION` を使う。
- Worker 1 つが全版を同梱している（`versions.json` と `scripts/build-bundle.mjs`、`dist-bundle/versions/<id>/`）。`?version=` を付けるとプレビュー cookie が入り、プレビュー帯を差し込む。
- HTML への差し込みには **すでに HTMLRewriter を使っている**。チケット CTA・CTA 差し替えのスクリプト/CSS・プレビュー帯を `body` の末尾に足している。
- 版の一覧の正本は `@dub/types` `lp.LP_PUBLISHABLE_VERSION_IDS`（`packages/types/src/lp.ts`）。

### チケット販売・登壇者募集の on/off

- 値は `lp_ticket_settings.enabled` と `cta_enabled`（参加登録ボタンの差し替え）、`lp_proposal_settings.enabled`。
- 切り替えは「チケット」タブ・「登壇者募集」タブのスイッチから行い、確認 `Modal` と ack チェックが付く。API は `POST /lp/tickets/enabled`・`/lp/tickets/cta`・`/lp/proposals/enabled`（`lp:publish`）。

### LP のセクション（`apps/lp-conference-next/src`）

- Next.js 14 の `output: "export"` による完全な SSG。`page.tsx` が `Header / Hero / Apply(Join) / Program / Marquee / About / Crowdfunding / Vision / Contact / Footer` を順に並べている。
- 文言は `src/config/snapshot.json`（型は `config/types.ts`）でビルド時に固定される。セクションは**コンポーネントにはなっているが、切り替える仕組みは無い**。
- ヘッダーの帯（`CrowdfundingRibbon`）は `snapshot.crowdfunding.banner` があれば出る。消すには snapshot を書き換えてビルド・デプロイし直すしかない。
- 一部は `"use client"` で動く（Header ほか）。React はブラウザ側で RSC payload から hydrate する。

### 規約

- API 契約の正本は `@dub/types`（`packages/types/src/lp.ts`）。fe2 の `lpApi.tsx`、lp-analytics の `types.ts`、demo の `lib/demo-seed.tsx createLpStore` を同時に揃える。
- gateway は `segment: "lp"` で lp-analytics にそのまま転送するので、ルートを足す必要はない。`/lp/internal/` は外から呼べない。
- D1 は `dub-core`。マイグレーションは `infra/d1/migrations/lp/NNNN_*.sql` で、追加のみ・`IF NOT EXISTS`・冪等。次の番号は `0010`。
- フロントは `docs/FRONTEND_GUIDE.md` に従う（@dub/ui と @dub/tokens、読み込み中はスケルトン必須（5.1）、楽観的 UI（5.3）、閲覧権限だけなら操作を無効化（5.4））。確認ダイアログは `@dub/ui` `ConfirmDialog`（`docs/dialog-unification.md`）。

---

## 2. 提案するしくみ

### 2.1 Config schema（`packages/types/src/lp.ts` に追記・正本）

```ts
// セクション登録簿。LP コード・lp-analytics の検証・LP管理の UI がすべてこれを読む。
export interface LpOptionDef {
  kind: "boolean" | "enum";
  label: string;
  default: boolean | string;
  values?: Record<string, string>; // enum の値 → 表示名
}
export interface LpSectionDef {
  label: string;
  hideable: boolean;                 // 「表示しない」を許すか
  defaultVariant: string;
  variants: Record<string, string>;  // variantId → 表示名
  options?: Record<string, LpOptionDef>;
}

export const LP_SECTION_REGISTRY = {
  header: {
    label: "ヘッダー", hideable: false, defaultVariant: "a", variants: { a: "標準" },
    options: { banner: { kind: "boolean", label: "帯（告知バナー）を表示", default: true } },
  },
  hero:         { label: "ヒーロー",       hideable: false, defaultVariant: "a", variants: { a: "標準" } },
  apply:        { label: "参加・登壇 (Join)", hideable: true, defaultVariant: "a", variants: { a: "2カード" } },
  program:      { label: "プログラム",     hideable: true,  defaultVariant: "a", variants: { a: "標準" } },
  about:        { label: "とは？",         hideable: true,  defaultVariant: "a", variants: { a: "3点" } },
  crowdfunding: { label: "クラファン情報", hideable: true,  defaultVariant: "a", variants: { a: "帯" } },
  vision:       { label: "ビジョン",       hideable: true,  defaultVariant: "a", variants: { a: "標準" } },
  contact:      { label: "お問い合わせ",   hideable: true,  defaultVariant: "a", variants: { a: "標準" } },
  footer:       { label: "フッター",       hideable: false, defaultVariant: "a", variants: { a: "標準" } },
} as const satisfies Record<string, LpSectionDef>;

export type LpSectionId = keyof typeof LP_SECTION_REGISTRY;

export interface LpSectionSetting {
  variant: string;                           // 登録簿に無い値なら default 扱い
  visible: boolean;
  options: Record<string, boolean | string>;
}
/** 見た目の設定（新テーブルに保存）。 */
export interface LpLayout {
  schema: 1;
  sections: Partial<Record<LpSectionId, LpSectionSetting>>; // 書いていないセクションは既定値
}
/** 本番反映の設定。本番の値は既存テーブル（lp_publish / lp_ticket_settings / lp_proposal_settings）が正本。 */
export interface LpRelease {
  versionId: string;
  ticketsEnabled: boolean;
  ticketsCtaEnabled: boolean;
  proposalsEnabled: boolean;
}
export interface LpSiteConfig { layout: LpLayout; release: LpRelease }

/** GET /api/v1/lp/site-config */
export interface LpSiteConfigState {
  site: string;
  draft: LpSiteConfig;      // プレビュー（下書き）
  published: LpSiteConfig;  // 本番。release は既存テーブルから組み立てる
  revision: number;         // 楽観ロック（同時編集の上書きを防ぐ）
  draftUpdatedAt: string | null; draftUpdatedBy: string | null;
  publishedAt: string | null;    publishedBy: string | null;
}
export function normalizeLayout(raw: unknown): LpLayout; // 未知のキー・値は捨てる（LP・サーバー・UI で共用）
```

- 下書きと本番は**同じ型**にする。だから UI も同じものを使える。
- 本番の `release` は今のテーブルをそのまま正本にする。値を 2 か所に持たないので、ずれが起きない。

### 2.2 Storage（`infra/d1/migrations/lp/0010_site_config.sql`・追加のみ）

```sql
CREATE TABLE IF NOT EXISTS lp_site_config (
  site            TEXT PRIMARY KEY,               -- lp_publish と同じキー
  draft_json      TEXT NOT NULL DEFAULT '{}',     -- LpSiteConfig（layout + release の下書き）
  published_json  TEXT NOT NULL DEFAULT '{}',     -- LpLayout のみ（release は既存テーブル）
  revision        INTEGER NOT NULL DEFAULT 0,
  draft_updated_by TEXT, draft_updated_at TEXT,
  published_by    TEXT,  published_at    TEXT
);
CREATE TABLE IF NOT EXISTS lp_site_config_history (  -- 本番反映の履歴（1 つ前に戻す・監査）
  id TEXT PRIMARY KEY, site TEXT NOT NULL,
  config_json TEXT NOT NULL,                       -- 反映した LpSiteConfig 全体
  published_by TEXT, published_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lp_site_config_history_site ON lp_site_config_history (site, published_at);
```

行が無いときは、アプリ側が「全セクション既定値・帯あり」と既存テーブルの値を返す。だからマイグレーション前のコードもそのまま動く。

### 2.3 API（lp-analytics・gateway の変更は不要）

| Method / Path | 権限 | 内容 |
|---|---|---|
| `GET /lp/site-config` | view | `LpSiteConfigState` |
| `PUT /lp/site-config/draft` | edit | `{config, revision}` で下書きを保存する。revision が違えば 409 |
| `POST /lp/site-config/draft/reset` | edit | 下書きを本番の内容に戻す |
| `POST /lp/site-config/publish` | edit + `lp:publish` | `{config, revision}` を本番に反映する。`lp_site_config.published_json`・`lp_publish`・`lp_ticket_settings.enabled/cta_enabled`・`lp_proposal_settings.enabled` と履歴を **D1 batch 1 回でまとめて** 書く。チケット公開のときの既存チェックは `tickets.setEnabled` と同じものを使う |
| `GET /lp/internal/site-config` | x-dub-internal | `{ published: LpLayout, draft: LpLayout }`（LP Worker 用） |

既存の `POST /lp/publish`・`/lp/tickets/enabled`・`/lp/proposals/enabled` は残す（移行中と後方互換のため）。

### 2.4 LP 側でバリアントを選ぶ方法

**推奨: 全バリアントを SSG で事前に描画しておき、Worker が `<html>` に data 属性を立て、CSS で選んだもの以外を消す。**

1. ビルド時: `page.tsx` は各セクションを `<SectionSlot id="program">` で包み、その中に登録済みのバリアントを全部 `<div data-lp-variant="b">` として描く。既定のバリアントには `data-lp-default` を付ける。アンカーの `id="program"` は Slot 側に 1 つだけ置く（バリアント間で id が重複しないように）。
2. CSS は登録簿から自動で作る。
   - `html:not([data-lp-s-program]) [data-lp-slot=program] > :not([data-lp-default]) {display:none}`
   - `html[data-lp-s-program="b"] [data-lp-slot=program] > :not([data-lp-variant="b"]) {display:none}`
   - `html[data-lp-s-program="off"] [data-lp-slot=program], html[data-lp-s-program="off"] [data-lp-nav=program] {display:none}`
   - オプションも同じ形で作る（`data-lp-o-header-banner="off"` なら帯を消す）。
3. 配信時: Worker は publish フラグと同じ流儀で `/lp/internal/site-config` を 30 秒キャッシュして読み、HTMLRewriter で `<html>` に `data-lp-s-*`／`data-lp-o-*` を `setAttribute` する。登録簿に無い値は付けない（= 既定値になる）。
4. `layout.tsx` の `<html>` に `suppressHydrationWarning` を付ける（next-themes と同じ方法）。DOM の木そのものは RSC payload と一致するので、**hydration の不一致は起きない**。
5. 失敗しても安全: config が取れない、Worker を通らない、または古い版のときは属性が付かず、静的 HTML のまま既定のバリアントが出る。古い版（v3.5 以前）は属性を無視するので害が無い。
6. 下書きのプレビュー: `?config=draft` で cookie `lp_config=draft` を入れる（既存の `ticketsCookie` と同じ流儀）。`?config=live` で外す。draft cookie を持つリクエストだけ下書きの layout を当て、プレビュー帯に「下書き設定のプレビュー表示中」と出し、`x-robots-tag: noindex` を付ける。**下書きはキャッシュ 3 秒**にする（プレビューした人だけなので無料枠に響かない）。本番は 30 秒のまま。
7. 無料で収まる: HTMLRewriter と service binding は Workers Free で使える。追加は 1 isolate あたり 30 秒に 1 回の内部 fetch だけ。KV・DO・Queues は使わない。

**採らなかった案**

| 案 | 採らない理由 |
|---|---|
| ビルド時に焼き込む（snapshot に書く） | 切り替えるたびにビルドと LP Worker の手動デプロイ（オーナー承認）が要る。管理画面から切り替える意味が無くなる |
| HTMLRewriter で選ばれていないバリアントを `remove()` する | HTML は軽く SEO もきれいになる。ただし RSC payload には全バリアントが残るので hydration が不一致になり、React がクライアント側で描き直して消したはずのものがチラつく。セクションを全部サーバー専用の静的マークアップにできたら再検討する |
| クライアント JS で config を fetch して切り替える | 既定バリアントがちらつき CLS が出る。公開エンドポイントも増える。JS が無いと切り替わらない |
| 組み合わせごとに別ページを事前ビルドする | 組み合わせの数が爆発する |
| KV / Durable Object に config を置く | D1 と 30 秒キャッシュの既存の流儀で足りる。インフラを増やす理由が無い |

トレードオフ: 使っていないバリアントも HTML と JS の payload に入る（`display:none`）。バリアントが少ないうちは問題にならない。増えすぎたら、使わないものを登録簿から外す運用で抑える。

### 2.5 オーナーが新しいバリアントを足す手順

1. `apps/lp-conference-next/src/components/sections/program/ProgramB.tsx` を作る（props は既存の `Program` と同じ snapshot 型）。
2. `packages/types/src/lp.ts` の `LP_SECTION_REGISTRY.program.variants` に `b: "カード型"` を足す。
3. `apps/lp-conference-next/src/sections/variants.tsx` のマップに `program: { a: Program, b: ProgramB }` を足す。マップは `satisfies` で登録簿と型を突き合わせるので、登録漏れは typecheck で落ちる。
4. `versions.json` に新しい版（例 `v3.6`, ref `HEAD`）を足し、`LP_PUBLISHABLE_VERSION_IDS` にも足す。そのあとバンドルをビルドし、LP Worker をデプロイする（承認制）。
5. LP管理で「プレビュー」を選んで program を B にし、プレビューで確認してから「本番」に切り替えて反映する。

---

## 3. 管理画面の UI 案

### 3.1 新しい「公開設定」画面（`/lp`）

```text
LP管理
[公開設定] [流入URL] [ログ管理] [チケット] [登壇者募集]

環境: ( プレビュー(下書き) | 本番 )        本番: 2026/11/02 14:05 反映 by xx
+--------------------------------------------------------------+
| 本番反映                                                      |
|   公開する版         [ v3.6 (公開中)          v ]  [版の一覧] |
|   チケット販売       [on/off]   参加登録ボタン差替 [on/off]   |
|   登壇者募集         [on/off]                                 |
+--------------------------------------------------------------+
| ヘッダー                                                      |
|   バリアント ( A )        帯（告知バナー）を表示 [on]         |
+--------------------------------------------------------------+
| 参加・登壇 (Join)   ( A | B | C )   表示 [on]                 |
| プログラム          ( A | B )       表示 [on]                 |
| とは？ / クラファン / ビジョン / お問い合わせ / フッター ...  |
+--------------------------------------------------------------+
  プレビュー時: [プレビューを開く] [本番の内容に戻す] [この下書きを本番へ反映...]
  本番時:       変更 3 件 [取り消す] [本番に反映...]
```

- 部品は 1 つで、`env: "draft" | "live"` を渡して下書きか本番を描き分ける。環境の切り替えは `SegmentedControl` を使い、URL の `?env=` に載せる（deep link やリロードに耐えるように）。
- **プレビュー（下書き）**: 変えるたびに自動で `PUT draft` する（楽観的に先に反映し、失敗したら戻してトースト）。確認ダイアログは出さない。「プレビューを開く」は下書きの版・チケット・募集の値で既存の `lpPreviewUrl` を作り、そこに `&config=draft` を足して `LpViewer` で開く（テスト購入トークンの流れは今のまま）。
- **本番**: 変えた内容はまず画面の中だけに溜めて、「変更 N 件」と差分を出す。「本番に反映」を押すと `ConfirmDialog` が出る。
- 本番の画面は帯の色やバッジで本番だと一目で分かるようにする。
- 閲覧だけの人（`lp:publish` なし）は本番環境を見られるが操作は無効にする（FRONTEND_GUIDE 5.4）。
- 読み込み中はカードごとにスケルトンを出す。

### 3.2 確認ダイアログを出す操作

| 操作 | ダイアログ |
|---|---|
| 本番環境で「本番に反映」 | **「これは本番です。反映してよいですか？」** 現在 → 反映後の差分（版・チケット・募集・各セクション）を出す。チケット販売を公開にする変更が含まれるときは、今と同じ ack チェックを必須にする |
| プレビュー環境で「この下書きを本番へ反映」 | 同じダイアログ（差分は 下書き vs 本番） |
| プレビュー環境での編集・「本番の内容に戻す」 | 出さない（下書きにしか効かない。戻すときは軽い確認だけ） |

### 3.3 既存タブの扱い

- 「バージョン」と「プレビュー」は「公開設定」の 1 タブにまとめる。`/lp/preview` は `/lp?env=draft` にリダイレクトする。版の一覧（説明・PR リンク・見る）は「版の一覧」ボタンから開く Drawer に移す。
- 「チケット」「登壇者募集」は券種・入力項目・クーポン・購入者・応募の管理画面として残す。販売・募集の on/off スイッチは「公開設定」に移し、元の場所は状態バッジと「公開設定で切り替え」へのリンクにする。
- 「流入URL」「ログ管理」は変えない。

---

## 4. 実装の分割案

| # | PR | 規模 | リスク | 本番作業 |
|---|---|---|---|---|
| 1 | 契約とバックエンド: `@dub/types` の登録簿・型・`normalizeLayout`、`0010_site_config.sql`、lp-analytics の repo・service・routes（memory-repo とテスト込み） | M (~600 行) | 低（追加のみ・既存の API は変えない） | **本番 D1 マイグレーション `0010` を `dub-core` に（オーナーが実行）** |
| 2 | LP 側の仕組み: `SectionSlot`・`variants.tsx`・CSS 自動生成・`suppressHydrationWarning`。既存のセクションをバリアント `a` として包む（見た目は同一）。`v3.6` を `versions.json` と `LP_PUBLISHABLE_VERSION_IDS` に追加 | M | 中（見た目の退行。スクショ比較で確かめる） | — |
| 3 | LP Worker: `/lp/internal/site-config` の読み込み（本番 30 秒・下書き 3 秒）、`<html>` への属性付与、`?config=draft` cookie、プレビュー帯、テスト | S-M | 中（公開 LP。失敗したら既定に倒れる） | **PR2 と PR3 をまとめて LP Worker を手動デプロイ（オーナー承認制）** |
| 4 | 管理画面: 「公開設定」画面（環境切り替え・本番反映カード・セクションカード・本番の確認ダイアログ）、`lpApi`・hooks・demo-seed の store、単体テスト | M-L | 中 | fe2 の通常デプロイ |
| 5 | 片付け: 旧「バージョン」「プレビュー」タブの廃止とリダイレクト、チケット・募集タブの on/off を状態表示とリンクに置き換え、ドキュメント | S | 低 | — |

- 順序は 1 → 2 → 3 → 4 → 5。4 は 1 がマージされれば 2・3 と並行で進められる。LP Worker がデプロイされるまでは、セクションを切り替えても見た目は変わらない。そのあいだ画面には「LP 側未対応（v3.6 以降で有効）」と出す。
- 本番に出す前に、production build を実ブラウザで E2E する（下書きのプレビューと本番反映の往復、確認ダイアログ、帯の on/off）。

---

## 5. 決めてほしいこと

| # | 問い | 推奨（このまま進める既定） |
|---|---|---|
| 1 | 本番に反映する単位 | **画面の変更をまとめて「本番に反映」1 回で一括**（確認ダイアログ 1 回・D1 batch で一度に書く）。項目ごとに即反映する案は事故の窓が増えるので採らない |
| 2 | 下書きプレビューを誰が見られるか | **`?config=draft` を知っていれば誰でも見られる**（今の `?tickets=on` と同じ・noindex）。未発表のバリアントを隠したい場合だけ、テスト購入と同じトークン方式（lp:edit・1 時間）に切り替える |
| 3 | 「細かい設定」の範囲 | **v1 はバリアントの切り替え・表示/非表示・boolean/enum のオプション（帯の on/off など）だけ。** 文言やリンクの上書きは snapshot（コード）のまま。管理画面で文言を編集できるようにするのは次の段階 |
