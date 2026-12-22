#!/bin/zsh
# LaunchAgent (com.company.dub-ai-agent) から呼ばれる起動スクリプト。
# 鍵は ~/.config/dub-ai-agent/prod.secret から読む（plist・ログに値を出さない）。
set -eu
SECRET_FILE="$HOME/.config/dub-ai-agent/prod.secret"
[ -r "$SECRET_FILE" ] || { echo "secret file missing: $SECRET_FILE" >&2; exit 78; }
export DIGEST_AGENT_SECRET="$(tr -d '\n' < "$SECRET_FILE")"
export DIGEST_HUB_URL="${DIGEST_HUB_URL:-wss://dub-api-gateway.developershub-site.workers.dev/agent/event-digest/ws}"
export LOCAL_LLM_URL="${LOCAL_LLM_URL:-http://127.0.0.1:11434/v1/chat/completions}"
export LOCAL_LLM_MODEL="${LOCAL_LLM_MODEL:-gemma3:4b}"
exec /opt/homebrew/bin/node "$(dirname "$0")/agent.mjs"
