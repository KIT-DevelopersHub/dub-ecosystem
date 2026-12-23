#!/usr/bin/env bash
#
# Ordered, dependency-safe STAGING deploy of the full Worker set — a like-for-like replica
# of production on dedicated `-staging` Workers + dedicated staging D1/KV/R2 ($0, free tier).
#
# Same deploy ORDER as production (infra/deploy/deploy-prod.sh); the only differences are
# the `-staging` Worker names and staging resource ids, both produced by
# gen-staging-configs.sh from each wrangler.free.toml. Called by .github/workflows/staging.yml
# after the fe2 bundle is built against the STAGING gateway URL.
#
# Requires in env: CLOUDFLARE_API_TOKEN (+ optional CLOUDFLARE_ACCOUNT_ID).
# Optional: SKIP_HEALTHCHECK=1
set -euo pipefail

WRANGLER="pnpm dlx wrangler@4.35.0"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
. infra/deploy/staging-worker-set.sh
. infra/deploy/staging-slot.sh   # STAGING_SLOT=1|2 -> STAGING_SUFFIX (-staging|-staging2)
set -a; . "$STAGING_RESOURCES_FILE"; set +a

# Same CF-credential whitespace scrub as deploy-prod.sh (a trailing space in the account id
# breaks the API URL path — see deploy-prod.sh for the full incident note).
if [ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
  export CLOUDFLARE_ACCOUNT_ID="$(printf '%s' "${CLOUDFLARE_ACCOUNT_ID}" | tr -d '[:space:]')"
fi
if [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
  export CLOUDFLARE_API_TOKEN="$(printf '%s' "${CLOUDFLARE_API_TOKEN}" | tr -d '[:space:]')"
fi
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  echo "::error::CLOUDFLARE_API_TOKEN is not set — cannot deploy staging." >&2
  exit 1
fi

# Fail fast if the staging resources were never bootstrapped (placeholder ids).
for v in STAGING_DUB_CORE_D1_ID STAGING_AUTH_OUTBOX_D1_ID STAGING_TICKETS_D1_ID STAGING_AUTH_KV_ID \
         STAGING_DRIVE_PROXY_KV_ID STAGING_GANTT_KV_ID; do
  case "${!v:-}" in
    ""|REPLACE_ME*)
      echo "::error::${v} is a placeholder. Bootstrap staging once: STAGING_SLOT=${STAGING_SLOT} bash infra/deploy/setup-staging-resources.sh (see docs/runbooks/04-staging-label-gate.md)." >&2
      exit 1;;
  esac
done

# (Re)generate the staging configs from the current .free.toml topology + resource ids.
bash infra/deploy/gen-staging-configs.sh

deploy() {
  local config="$1"; shift
  # Any remaining args are passed straight to `wrangler deploy` (e.g. staging-only
  # --var overrides that must NOT live in the committed prod/free config).
  local extra=("$@")
  if [ ! -f "$config" ]; then echo "::error::missing $config" >&2; exit 1; fi
  echo "::group::deploy ${config} ${extra[*]:-}"
  if ! $WRANGLER deploy --config "$config" "${extra[@]}"; then
    echo "first attempt failed, retrying in 8s..." >&2; sleep 8
    $WRANGLER deploy --config "$config" "${extra[@]}"
  fi
  echo "::endgroup::"
}

check() {
  local name="$1" url="$2" want="$3" code
  echo "healthcheck: ${name} -> ${url} (expect HTTP ${want})"
  code=$(curl -sS -o /dev/null -w '%{http_code}' \
    --retry 6 --retry-delay 4 --retry-all-errors --max-time 25 "$url" || echo "000")
  if [ "$code" != "$want" ]; then
    echo "::error::${name} staging healthcheck FAILED: got HTTP ${code}, expected ${want} (${url})" >&2
    exit 1
  fi
  echo "  ok (HTTP ${code})"
}

# ---- First-deploy bootstrap (idempotent) --------------------------------------------
# Cloudflare rejects a service binding whose target Worker does not yet exist. On the very
# first staging deploy the ENTIRE -staging set is absent and the binding graph has a cycle
# (identity <-> audit) plus forward refs (event->task, notification->chat/mail, ...), so no
# single deploy ORDER can succeed. Ensure every Worker EXISTS first by deploying a
# binding-stripped copy; the real ordered deploy below then resolves all bindings. Idempotent:
# Workers that already exist are skipped (one API list call), so steady-state deploys are
# unaffected.
strip_services() {  # echo $1 with every [[services]] block removed (binding-free config)
  awk '
    /^\[\[services\]\]/ { inservice=1; next }
    inservice {
      if ($0 ~ /^\[/)                                     { inservice=0; print; next }
      if ($0 ~ /^binding = / || $0 ~ /^service = /)       { next }
      if ($0 ~ /^environment = /)                         { next }
      if ($0 ~ /^[[:space:]]*#/ || $0 ~ /^[[:space:]]*$/) { next }
      inservice=0; print; next
    }
    { print }
  ' "$1"
}

existing_script_names() {  # names of Workers already on the account (empty when unknown)
  [ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ] || return 0
  curl -sS "https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/workers/scripts" \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" --max-time 25 2>/dev/null \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);(j.result||[]).forEach(x=>console.log(x.id))}catch{}})'
}

bootstrap_missing_workers() {
  local existing; existing="$(existing_script_names || true)"
  local dir cfg name tmp
  for dir in "${STAGING_WORKER_DIRS[@]}"; do
    cfg="${dir}/wrangler.staging.toml"
    name="$(awk -F'"' '/^name = "/{print $2; exit}' "$cfg")"
    if [ -n "$existing" ] && printf '%s\n' "$existing" | grep -qxF "$name"; then
      continue   # already exists — nothing to bootstrap
    fi
    echo "::group::bootstrap (binding-free) ${name}"
    tmp="${cfg%.toml}.bootstrap.toml"
    strip_services "$cfg" > "$tmp"
    if ! $WRANGLER deploy --config "$tmp"; then
      echo "bootstrap first attempt failed, retrying in 8s..." >&2; sleep 8
      $WRANGLER deploy --config "$tmp"
    fi
    rm -f "$tmp"
    echo "::endgroup::"
  done
}

# Ensure every Worker exists (binding-free) before the real ordered deploy resolves bindings.
bootstrap_missing_workers

# Deploy every Worker in dependency order (identity -> auth -> peripherals -> api-gateway
# -> fe2 -> mo3 -> app-health-monitor). Gateway smoke runs right after the gateway, before
# the public faces — same fail-fast placement as prod.
GW="https://dub-api-gateway${STAGING_SUFFIX}.${STAGING_WORKERS_SUBDOMAIN}.workers.dev"
for dir in "${STAGING_WORKER_DIRS[@]}"; do
  # STAGING ONLY: enable the one-click demo login on the auth-service. This --var is set
  # here (never in a committed wrangler config) so it can NEVER leak into a prod/free
  # deploy — production's auth-service has no DEMO_AUTOLOGIN, so /auth/demo-login 404s.
  extra_args=()
  if [ "${dir}" = "services/auth-service" ]; then extra_args=(--var "DEMO_AUTOLOGIN:1"); fi
  # STAGING ONLY: the AI is ON with the real relay provider, so the Mac mini agent can dial
  # in through the gateway (wss://<staging gateway>/agent/event-digest/ws, T-1023) and the
  # whole path screen -> gateway -> event-service -> Mac mini can be checked on staging.
  # With no agent connected the panel shows 「サーバーが停止しているため使えません」.
  # The agent's DIGEST_AGENT_SECRET is a Worker secret (not here). Production keeps
  # EVENT_AI_DIGEST_ENABLED="0" from the committed config.
  if [ "${dir}" = "services/event-service" ]; then
    extra_args=(--var "EVENT_AI_DIGEST_ENABLED:1" --var "EVENT_AI_DIGEST_PROVIDER:relay")
  fi
  # STAGING ONLY: point LP管理's public links (e.g. /tickets) at the preview LP, not prod.
  if [ "${dir}" = "services/lp-analytics" ] || [ "${dir}" = "services/lp-tickets" ]; then
    extra_args=(--var "LP_BASE_URL:https://lp-conference-next-preview.developershub-site.workers.dev")
  fi
  # STAGING ONLY: SNS投稿 は Meta を呼ばない mock で動かす（Meta の鍵が無い・本物は送らない）。
  # 画像を取りに来る公開 URL の元は staging の gateway。本番の設定（live・鍵なしで止まる）には入れない。
  if [ "${dir}" = "services/sns-service" ]; then
    extra_args=(--var "SNS_META_MODE:mock" --var "SNS_PUBLIC_BASE_URL:${GW}")
  fi
  deploy "${dir}/wrangler.staging.toml" "${extra_args[@]}"
  if [ "${dir}" = "services/api-gateway" ] && [ "${SKIP_HEALTHCHECK:-0}" != "1" ]; then
    check "staging gateway /healthz" "${GW}/healthz" 200
    check "staging gateway /api/v1/me" "${GW}/api/v1/me" 401
  fi
done

echo "staging deploy complete (slot ${STAGING_SLOT})."
echo "  admin (fe2): https://dub-fe2-app-shell${STAGING_SUFFIX}.${STAGING_WORKERS_SUBDOMAIN}.workers.dev"
echo "  gateway:     ${GW}"
