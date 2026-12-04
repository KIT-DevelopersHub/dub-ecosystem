#!/usr/bin/env bash
# Dub(DevHub)専用Cloudflareアカウントの環境変数をこのシェルに読み込む。
#
# 目的: シェル既定の CLOUDFLARE_API_TOKEN は個人アカウント(akokoa1221)用。
# Dubのデプロイ/wrangler操作の前に必ずこれをsourceして、
# DevHub専用アカウント(b8f6ddbf...)のトークンに明示的に切り替える。
#
# 使い方:
#   cd ~/dev/dub-ecosystem
#   source scripts/dub-env.sh
#   pnpm deploy:demo ...   # / wrangler ... など
#
# 注意: `bash scripts/dub-env.sh` のように実行(exec)すると
# 環境変数は現在のシェルに反映されない。必ず `source` すること。

DUB_TOKEN_FILE="$HOME/DubVault/secrets/cf-token.txt"

if [ ! -f "$DUB_TOKEN_FILE" ]; then
  echo "[dub-env] ERROR: token file not found: $DUB_TOKEN_FILE" >&2
  return 1 2>/dev/null || exit 1
fi

export CLOUDFLARE_ACCOUNT_ID="b8f6ddbf8fa8cf4e421eae870bdb6dac"
export CLOUDFLARE_API_TOKEN="$(tr -d '[:space:]' < "$DUB_TOKEN_FILE")"

echo "[dub-env] CLOUDFLARE_ACCOUNT_ID=${CLOUDFLARE_ACCOUNT_ID} (DevHub専用) / CLOUDFLARE_API_TOKEN=set" >&2
