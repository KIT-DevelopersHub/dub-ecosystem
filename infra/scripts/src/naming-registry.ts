// infra #27 — naming registry (the frozen source of truth for physical names).
// Worker names (dub-*), Service Binding names (SVC_*), KV/R2/RateLimiter binding
// names, and resource names. Queue binding names (EVT_*/WH_*/AUDIT_QUEUE) and the
// dub-q- prefix are owned by @dub/events; only the prefix constant is mirrored here.

export const CLOUDFLARE_ACCOUNT_ID = "b8f6ddbf8fa8cf4e421eae870bdb6dac";
export const COMPATIBILITY_DATE = "2026-08-01";

export const WORKER_NAMES = {
  apiGateway: "dub-api-gateway",
  auth: "dub-auth",
  identityRoster: "dub-identity-roster",
  event: "dub-event",
  task: "dub-task",
  gantt: "dub-gantt",
  ganttCalc: "dub-gantt-calc",
  notification: "dub-notification",
  fileMeta: "dub-file-meta",
  auditLog: "dub-audit-log",
  driveProxy: "dub-drive-proxy",
  githubSync: "dub-github-sync",
  webhookIngest: "dub-webhook-ingest",
  deploy: "dub-deploy",
  mailGateway: "dub-mail-gateway",
  mailAutomation: "dub-mail-automation",
  chat: "dub-chat",
  mobileBff: "dub-mobile-bff", // deployable:false until 9-D
} as const;

export type WorkerKey = keyof typeof WORKER_NAMES;
export type WorkerName = (typeof WORKER_NAMES)[WorkerKey];

// Service Binding names: "SVC_" + UPPER_SNAKE of the service key.
export const SERVICE_BINDINGS = [
  "SVC_AUTH",
  "SVC_IDENTITY",
  "SVC_EVENT",
  "SVC_TASK",
  "SVC_GANTT",
  "SVC_GANTT_CALC",
  "SVC_NOTIFICATION",
  "SVC_FILE_META",
  "SVC_AUDIT_LOG",
  "SVC_DRIVE_PROXY",
  "SVC_GITHUB_SYNC",
  "SVC_DEPLOY",
  "SVC_MAIL_GATEWAY",
  "SVC_MAIL_AUTOMATION",
  "SVC_CHAT",
  "SVC_WEBHOOK_INGEST",
  "SVC_MOBILE_BFF",
] as const;

export type ServiceBindingName = (typeof SERVICE_BINDINGS)[number];

// SVC_* binding -> target Worker name.
export const SERVICE_BINDING_TARGET: Record<ServiceBindingName, WorkerName> = {
  SVC_AUTH: WORKER_NAMES.auth,
  SVC_IDENTITY: WORKER_NAMES.identityRoster,
  SVC_EVENT: WORKER_NAMES.event,
  SVC_TASK: WORKER_NAMES.task,
  SVC_GANTT: WORKER_NAMES.gantt,
  SVC_GANTT_CALC: WORKER_NAMES.ganttCalc,
  SVC_NOTIFICATION: WORKER_NAMES.notification,
  SVC_FILE_META: WORKER_NAMES.fileMeta,
  SVC_AUDIT_LOG: WORKER_NAMES.auditLog,
  SVC_DRIVE_PROXY: WORKER_NAMES.driveProxy,
  SVC_GITHUB_SYNC: WORKER_NAMES.githubSync,
  SVC_DEPLOY: WORKER_NAMES.deploy,
  SVC_MAIL_GATEWAY: WORKER_NAMES.mailGateway,
  SVC_MAIL_AUTOMATION: WORKER_NAMES.mailAutomation,
  SVC_CHAT: WORKER_NAMES.chat,
  SVC_WEBHOOK_INGEST: WORKER_NAMES.webhookIngest,
  SVC_MOBILE_BFF: WORKER_NAMES.mobileBff,
};

// gateway does NOT bind these (internal-only wiring).
export const GATEWAY_INTERNAL_ONLY_BINDINGS: readonly ServiceBindingName[] = [
  "SVC_GANTT_CALC",
  "SVC_MAIL_GATEWAY",
  "SVC_MAIL_AUTOMATION",
];

export const BINDING_NAMES = {
  d1: "DB",
  kvSession: "KV_SESSION", // auth-service
  kvCache: "KV_CACHE", // gantt-service DTO cache (TTL60s)
  kvRateLimit: "GATEWAY_RATE_LIMIT", // gateway KV counter fallback
  r2Files: "R2_FILES",
  r2Audit: "R2_AUDIT",
  r2WebhookRaw: "R2_WEBHOOK_RAW",
  rateLimiter: "RATE_LIMITER", // gateway CF-native Rate Limiting (unsafe allowlist)
} as const;

export const RESOURCE_NAMES = {
  d1Core: "dub-core",
  d1CorePreview: "dub-core-preview",
  kvSession: "dub-kv-session",
  kvCache: "dub-kv-cache",
  r2Files: "dub-r2-files",
  r2AuditArchive: "dub-r2-audit",
  r2WebhookRaw: "dub-r2-webhook-raw",
  queuePrefix: "dub-q-", // Queue names owned by @dub/events
} as const;

// Public routes (all other Workers are gateway-only, no route).
export const PUBLIC_ROUTES: Record<string, string> = {
  "dub-api-gateway": "api.developershub.jp",
  "dub-webhook-ingest": "hooks.developershub.jp",
  "dub-mobile-bff": "m-api.developershub.jp", // deployable:false until 9-D
};

export function isServiceBindingName(name: string): name is ServiceBindingName {
  return (SERVICE_BINDINGS as readonly string[]).includes(name);
}

export function isWorkerName(name: string): name is WorkerName {
  return Object.values(WORKER_NAMES).includes(name as WorkerName);
}
