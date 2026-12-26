#!/usr/bin/env bash
#
# Ordered, dependency-safe production deploy of the free-tier Worker set.
#
# Single source of truth for deploy ORDER + post-deploy health gating, shared by:
#   - CI:     .github/workflows/deploy.yml  (runs on every merge to main)
#   - manual: bash infra/deploy/deploy-prod.sh
#
# Why an ordered script (not "deploy everything at once"): api-gateway holds 14
# Service Bindings (SVC_AUTH, SVC_IDENTITY, ...) and mo3-mobile-bff binds 5 more.
# A bind target Worker must already exist or the binding fails to resolve. auth
# also binds SVC_IDENTITY, so identity must land first. Order therefore is:
#   identity-roster -> auth-service -> peripheral services -> api-gateway
#   -> fe2-app-shell -> lp-conference-next (public LP) -> mo3-mobile-bff
#
# Requires in env:
#   CLOUDFLARE_API_TOKEN     (Workers Scripts:Edit, D1:Edit, Workers KV:Edit — see docs/DEPLOY.md)
#   CLOUDFLARE_ACCOUNT_ID    (optional; only if the token spans multiple accounts)
#
# Optional env:
#   SKIP_HEALTHCHECK=1                 skip the post-deploy smoke checks
#   GATEWAY_HEALTH_URL=<origin>        public gateway origin (default: workers.dev)
#   MOBILE_BFF_HEALTH_URL=<origin>     public mobile-bff origin (checked only if set)
#
# This script does NOT:
#   - apply D1 migrations  (see docs/DEPLOY.md §Migrations — applied out-of-band)
#   - touch Worker secrets (wrangler deploy preserves existing `wrangler secret` values)
#
set -euo pipefail

# pnpm dlx (NOT npx): this repo is a pnpm workspace, and `npx` run inside a pnpm
# workspace refuses to fetch a package that isn't a local dependency — it falls
# through to PATH and dies with `sh: wrangler: not found` (exit 127). `pnpm dlx`
# downloads + runs the pinned wrangler regardless of workspace context.
WRANGLER="pnpm dlx wrangler@4.35.0"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

# Strip stray whitespace/newlines from the CF credentials before wrangler sees them.
# WHY (real prod-deploy outage, not a wrangler-version bug): wrangler embeds
# CLOUDFLARE_ACCOUNT_ID verbatim into the API URL path. A single trailing space in the
# secret turns  GET /accounts/<id>/workers/services/<name>  into ".../<id> /workers/..."
# which the Cloudflare API router rejects with:
#   Could not route to /accounts/<id> /workers/... object identifier is invalid? [code: 7003]
#   No route for that URI [code: 7000]
# (Confirmed by repro: a clean-but-WRONG id fails as auth [10000]; a trailing NEWLINE is
# auto-trimmed by wrangler; only a trailing SPACE yields 7003 — exactly the CI failure.)
# Account ids and API tokens are single whitespace-free tokens, so removing ALL whitespace
# is safe and also absorbs leading/CR/newline damage from copy-paste into GitHub secrets.
if [ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
  export CLOUDFLARE_ACCOUNT_ID="$(printf '%s' "${CLOUDFLARE_ACCOUNT_ID}" | tr -d '[:space:]')"
fi
if [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
  export CLOUDFLARE_API_TOKEN="$(printf '%s' "${CLOUDFLARE_API_TOKEN}" | tr -d '[:space:]')"
fi

if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  echo "::error::CLOUDFLARE_API_TOKEN is not set — cannot deploy. See docs/DEPLOY.md." >&2
  exit 1
fi

# lp-tickets の D1 id が未設定のまま進むと、途中の Worker だけ新しくなった状態で止まる。
# 何もデプロイする前に止める（手順: docs/runbooks/09-lp-tickets-cutover.md）。
if grep -q 'REPLACE_AT_CUTOVER' services/lp-tickets/wrangler.free.toml; then
  echo "::error::services/lp-tickets/wrangler.free.toml still has REPLACE_AT_CUTOVER. Create dub-tickets and set its id first — see docs/runbooks/09-lp-tickets-cutover.md." >&2
  exit 1
fi

# 公開 LP (lp-conference-next) の全版バンドルを、何もデプロイする前に作る（失敗したら途中まで新しい状態にしない）。
# versions.json の ref "HEAD" の版は作業ツリーから作るので、main に入った LP の変更はこのビルドで初めて本番に載る。
# ほかの版は固定 SHA を git archive するため、浅い checkout では作れない（deploy.yml は fetch-depth: 0）。
# WHY: 以前は LP だけ手動デプロイで、#821 の新セクションが main → 本番デプロイ後も LP に出なかった。
LP_APP=apps/lp-conference-next
if [ "$(git rev-parse --is-shallow-repository 2>/dev/null || echo false)" = "true" ]; then
  echo "::error::shallow clone — ${LP_APP}/scripts/build-bundle.mjs needs full history (actions/checkout fetch-depth: 0)." >&2
  exit 1
fi
echo "::group::build lp-conference-next bundle"
pnpm --filter @dub/lp-conference-next build:bundle
echo "::endgroup::"

deploy() {
  local name="$1" config="$2"
  if [ ! -f "$config" ]; then
    echo "::error::missing wrangler config: $config" >&2
    exit 1
  fi
  echo "::group::deploy ${name}"
  # Retry once: transient CF API 5xx / rate-limit should not fail the whole run.
  if ! $WRANGLER deploy --config "$config"; then
    echo "first attempt failed, retrying ${name} in 8s..." >&2
    sleep 8
    $WRANGLER deploy --config "$config"
  fi
  echo "::endgroup::"
}

check() {
  local name="$1" url="$2" want="$3"
  echo "healthcheck: ${name} -> ${url} (expect HTTP ${want})"
  local code
  code=$(curl -sS -o /dev/null -w '%{http_code}' \
    --retry 6 --retry-delay 4 --retry-all-errors --max-time 25 "$url" || echo "000")
  if [ "$code" != "$want" ]; then
    echo "::error::${name} healthcheck FAILED: got HTTP ${code}, expected ${want} (${url})" >&2
    exit 1
  fi
  echo "  ok (HTTP ${code})"
}

# --- 1. foundation: identity-roster (org/user lookup; nothing else deployed yet) ---
deploy identity-roster services/identity-roster/wrangler.free.toml

# --- 2. auth-service (binds SVC_IDENTITY -> must follow identity-roster) ---
deploy auth-service services/auth-service/wrangler.free.toml

# --- 3. peripheral services (no cross Service Binding among them; order-free) ---
deploy event-service   services/event-service/wrangler.free.toml
deploy task-service    services/task-service/wrangler.free.toml
deploy gantt-service   services/gantt-service/wrangler.free.toml
deploy notification    services/notification/wrangler.free.toml
deploy file-meta       services/file-meta/wrangler.free.toml
deploy drive-proxy     services/drive-proxy/wrangler.free.toml
# member-service (運営メンバー管理) binds only SVC_IDENTITY (step 1), but chat-service and
# drive-share-service now bind IT (SVC_MEMBER = チーム単位メンションの展開 / ミーティング招待先の名簿
# Gmail), mail-gateway binds it (Gmail safety-net forward) and api-gateway binds it too (step 4) — so it must land BEFORE both: binding a Worker
# that does not exist yet fails the deploy (CF 10143). It also binds mail-gateway (SVC_MAIL, スポンサーの
# メール連携) — a mutual pair; mail-gateway already exists in prod/staging, so the order above still holds.
deploy member-service  services/member-service/wrangler.free.toml
# drive-share-service binds SVC_IDENTITY (step 1) + SVC_MEMBER (just above); api-gateway binds it
# (SVC_DRIVE_SHARE, step 4), so it lands before the gateway. Owns a driveshare_* namespace on
# shared dub-core D1. SQLite-DO alarm (MeetingSyncDO, hourly meeting sync), no cron slot.
deploy drive-share-service services/drive-share-service/wrangler.free.toml
deploy chat-service    services/chat-service/wrangler.free.toml
deploy mail-gateway    services/mail-gateway/wrangler.free.toml
# mail-automation (自動返信) binds mail-gateway (just above), identity-roster and event-service;
# freeq-drain binds it (SVC_MAIL_AUTOMATION) so it must land before freeq-drain. It was never in
# this script, so prod ran an Aug-2026 build that 400'd every evt.mail-automation row (#836).
deploy mail-automation services/mail-automation/wrangler.free.toml
deploy deploy-service  services/deploy-service/wrangler.free.toml
deploy github-sync     services/github-sync/wrangler.free.toml
deploy audit-log       services/audit-log/wrangler.free.toml
# freeq-drain: the ONLY drainer of every freeq outbox (DO alarm, no cron slot). It used to be
# deployed by hand and fell out of this script, so drain fixes never reached prod. Its
# upstream bindings (audit-log, notification, task, gantt, file-meta, github-sync,
# mo3-mobile-bff, mail-automation) already exist in prod. mail-gateway binds it
# (SVC_FREEQ_DRAIN, cron backstop that re-arms the alarm every 5 minutes).
deploy freeq-drain     services/freeq-drain/wrangler.toml
# usage-meter binds SVC_IDENTITY (step 1) + SVC_NOTIFICATION/SVC_MAIL_GATEWAY (above), and is
# itself bound by api-gateway (SVC_USAGE_METER, step 4) — so it lands last in this tier, after
# its own upstreams exist and before the gateway that binds it. SQLite-DO alarm, no cron slot.
deploy usage-meter     services/usage-meter/wrangler.free.toml
# commander-relay binds SVC_IDENTITY (step 1) and is bound by api-gateway (SVC_COMMANDER_RELAY).
# SQLite-DO WebSocket relay (hibernation), no cron slot.
deploy commander-relay services/commander-relay/wrangler.free.toml
# lp-tickets (LP チケット販売・専用 D1 dub-tickets) binds only SVC_IDENTITY (step 1) and is bound by
# lp-analytics (just below), api-gateway (step 4) and the public LP Worker — so it lands before all
# of them (CF 10143 otherwise). SQLite-DO alarm (TicketReconcileDO), no cron slot.
# PRECONDITION (manual): services/lp-tickets/db/0001_init.sql applied to dub-tickets and its
# Stripe secrets set — docs/runbooks/09-lp-tickets-cutover.md.
deploy lp-tickets      services/lp-tickets/wrangler.free.toml
# lp-analytics (LP管理: 流入URL + LP 訪問ログ) binds SVC_IDENTITY (step 1) + SVC_LP_TICKETS (above) and
# is bound by api-gateway (SVC_LP_ANALYTICS, step 4) — so it lands before the gateway (CF 10143 otherwise).
# PRECONDITION (manual, like every D1 change — this script never migrates): apply
# infra/d1/migrations/lp/0001_init.sql to dub-core BEFORE the first deploy, else every LP
# pageview beacon 5xx's at the gateway and the LP管理 screens error.
deploy lp-analytics    services/lp-analytics/wrangler.free.toml
# sns-service (SNS投稿・インスタのストーリー) binds SVC_IDENTITY (step 1) and is bound by api-gateway
# (SVC_SNS, step 4) — so it lands before the gateway. 本番は live のまま・Meta の鍵なし＝送る API は
# 409 meta_not_configured で止まる（何も外へ出ない）。PRECONDITION (manual): infra/d1/migrations/sns/0001_init.sql
# と identity/0046_sns_app_perms.sql を dub-core に当てる。
deploy sns-service     services/sns-service/wrangler.free.toml

# --- 4. api-gateway (binds all 19 upstreams — deploy only after they exist) ---
deploy api-gateway services/api-gateway/wrangler.free.toml

# --- 4b. gateway smoke — fail-fast BEFORE the public faces (fe2/mo3) go out ---
# This directly guards the incident that motivated auto-deploy: a merged+green
# change that never reached prod, surfacing as a 404 on gateway routes.
if [ "${SKIP_HEALTHCHECK:-0}" != "1" ]; then
  GW="${GATEWAY_HEALTH_URL:-https://dub-api-gateway.developershub-site.workers.dev}"
  GW="${GW%/}"
  # liveness: gateway is up and self-reports ok
  check "gateway /healthz" "${GW}/healthz" 200
  # routing: unauthenticated /api/v1/me must reach auth and return 401 (NOT 404).
  # A 404 here means the route regressed / gateway is stale — exactly the failure
  # mode this pipeline exists to catch.
  check "gateway /api/v1/me routing" "${GW}/api/v1/me" 401
fi

# --- 5. fe2 admin SPA (assets-only; built earlier with the prod API base URL) ---
# Worker name is `dub-fe2-app-shell` (defined in the config). The old unprefixed
# `fe2-app-shell` worker is a decommissioned orphan (308-redirects to canonical).
deploy dub-fe2-app-shell apps/fe2-app-shell/wrangler.free.toml

# --- 5b. public LP (hokuriku-it-conf.com). Binds LP_FLAG (dub-lp-analytics) + LP_TICKETS (dub-lp-tickets),
#     both deployed in step 3. Bundle built at the top of this script. ---
deploy lp-conference-next "${LP_APP}/wrangler.toml"
if [ "${SKIP_HEALTHCHECK:-0}" != "1" ]; then
  LP="${LP_HEALTH_URL:-https://hokuriku-it-conf.com}"
  check "lp /" "${LP%/}/" 200
fi

# --- 6. mo3 mobile BFF (binds SVC_AUTH/IDENTITY/EVENT/TASK/NOTIFICATION) ---
deploy mo3-mobile-bff apps/mo3-mobile-bff/wrangler.free.toml

# --- 6b. mobile-bff smoke (only when a public origin is configured) ---
if [ "${SKIP_HEALTHCHECK:-0}" != "1" ] && [ -n "${MOBILE_BFF_HEALTH_URL:-}" ]; then
  M="${MOBILE_BFF_HEALTH_URL%/}"
  check "mobile-bff /healthz" "${M}/healthz" 200
fi

# --- 7. app-health-monitor (死活監視). Deployed LAST: it binds every upstream it probes, so all
#     of them must already exist. Hourly polling runs on the MonitorDO alarm (no cron slot). ---
deploy dub-app-health-monitor services/app-health-monitor/wrangler.free.toml

# --- 7b. arm the hourly poll alarm (idempotent). The monitor's /internal/monitor/kick is gated
#     by MONITOR_ADMIN_TOKEN; when that secret is provided in the env we arm it over the public
#     origin. Skipped (with a note) when unset — arm it once manually per wrangler.free.toml. ---
if [ -n "${MONITOR_ADMIN_TOKEN:-}" ]; then
  MON="${MONITOR_HEALTH_URL:-https://dub-app-health-monitor.developershub-site.workers.dev}"
  MON="${MON%/}"
  echo "arming app-health-monitor alarm: ${MON}/internal/monitor/kick"
  curl -sS -X POST -H "x-monitor-token: ${MONITOR_ADMIN_TOKEN}" \
    --retry 4 --retry-delay 3 --retry-all-errors --max-time 25 \
    "${MON}/internal/monitor/kick" || echo "::warning::app-health-monitor kick failed (arm manually; see wrangler.free.toml)"
  echo
else
  echo "note: MONITOR_ADMIN_TOKEN unset — app-health-monitor alarm NOT auto-armed (arm once manually per services/app-health-monitor/wrangler.free.toml)."
fi

echo "production deploy complete."
