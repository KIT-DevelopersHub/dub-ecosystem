# @dub/lp-conference

公開LP（北陸ITカンファレンス）の**土台(base)**。Dubエコシステムの1アプリだが、
認証済み管理面とは**別Worker**として配信する、匿名公開・軽量マーケLP。

- **Stack**: Astro SSG + TypeScript。スタイルは `@dub/tokens/css`（`--dub-*` CSS変数のみ、
  React不使用）で**light-fixed**。重い管理design-systemは載せない。
- **配信**: `dist/` を **assets-only Cloudflare Worker**（`wrangler.toml`）で配信。
  `main` を持たない静的Worker。
- **公開LPは内部を直叩きしない**: LP は publish スナップショット
  (`src/config/snapshot.json`) を**読み取り専用**でレンダリングする。内部サービス /
  管理API を**ライブで直接叩かない**（承認済み設計の核）。

## セクション骨格（プレースホルダ・後で差し替え）

Hero（イベント名/日程 2027.9.21-22/会場 金沢工業大学/一言）→ イベント概要 →
価値の3本柱 → スポンサー枠 → CTA（参加登録/問い合わせ）→ Footer。
文言は全て `src/config/snapshot.json` に集約してあり、構造を変えずに差し替え可能。

## publish スナップショットの結線（★実結線は次段階）

```
[admin app] --write--> [publish] --snapshot--> [loadLpConfig()] --render--> [LP]
```

- 契約 = `src/config/schema.ts` の `LpConfig`（zod・framework-agnostic・テスト可能）。
- base では snapshot を**リポジトリ内の静的 `snapshot.json`** として持ち、ビルド時に
  `loadLpConfig()` が検証して配信する。
- TODO(publish-wiring): 実結線では `snapshot.json` を admin publish 時の生成物
  （R2/KV の最新スナップショット、または CI が admin API から取得して書き出す
  ビルド生成物）へ差し替える。**読み取り側と型は不変**、供給元だけ変わる。契約は
  実結線時に `@dub/types` へ昇格する（[[dub-api-contract-sot]]）。

## コマンド

```
pnpm --filter @dub/lp-conference dev        # astro dev（ローカル起動）
pnpm --filter @dub/lp-conference build      # astro build → dist/（静的）
pnpm --filter @dub/lp-conference preview    # ビルド成果物のプレビュー
pnpm --filter @dub/lp-conference test       # vitest（schema / seo / loader）
pnpm --filter @dub/lp-conference typecheck  # tsc --noEmit
```

`@dub/*` の subpath 解決には foundation パッケージのビルドが先に必要
（`pnpm -r --filter ./packages/* build`）。CI の turbo `^build` が担保する。

## ビルド時 env

- `PUBLIC_SITE_URL` — LP の canonical site URL（build時に inline・秘密情報なし）。
  未設定時は `https://conference.developershub.jp`。

## デプロイ

base 段階では**デプロイしない**（ローカルで確認 → OK後に本人がデプロイ、
[[dub-local-preview-acceptance-gate]]）。`wrangler.toml` のコマンドは参考。
