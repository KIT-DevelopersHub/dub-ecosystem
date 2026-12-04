// Stripe 決済モード. Test is the default; live is used ONLY when all three gates hold:
//   1. 鍵ゲート   live slot (STRIPE_LIVE_SECRET_KEY + STRIPE_LIVE_WEBHOOK_SECRET) present, prefix-valid
//   2. 設定ゲート STRIPE_LIVE_ALLOWED = "true" in the vars AND this deploy is production (LP_STAGE)
//   3. 運用ゲート the D1 flag lp_payment_mode.live_enabled, switched in LP管理 (lp:publish)
// Decided on the server for every request; nothing the client says counts.
//
// Production NEVER falls back to test: with live unavailable, paid checkout is closed ("決済準備中")
// instead, so a public buyer can not get a valid ticket with the 4242 test card. Settlement is a
// separate question from checkout: an order is always settled / refunded with the slot of the mode
// it was created in (cs_live_ / cs_test_), whatever the gates say now (see TicketService).
import { consoleSink } from "@dub/observability";
import {
  REQUIRED_WEBHOOK_EVENTS,
  createStripeClient,
  keyMode,
  type StripeClient,
  type StripeMode,
} from "./stripe";

export type PaymentStage = "production" | "nonproduction";
/** missing = neither value / incomplete = only one / wrong_mode_key = key of the other mode (or not sk_/rk_) / bad_webhook_secret = not whsec_. */
export type SlotIssue = "missing" | "incomplete" | "wrong_mode_key" | "bad_webhook_secret";
/** ok / not_set = STRIPE_LIVE_ALLOWED is not "true" / not_production = set, but this is not the production deploy. */
export type ConfigGate = "ok" | "not_set" | "not_production";

export interface StripeSlot {
  mode: StripeMode;
  client: StripeClient;
  webhookSecret: string;
}

export interface PaymentsConfig {
  stage: PaymentStage;
  config: ConfigGate;
  slots: Record<StripeMode, StripeSlot | null>;
  /** null = the slot is usable. */
  slotIssues: Record<StripeMode, SlotIssue | null>;
}

export interface PaymentEnv {
  LP_STAGE?: string;
  STRIPE_LIVE_ALLOWED?: string;
  STRIPE_TEST_SECRET_KEY?: string;
  STRIPE_TEST_WEBHOOK_SECRET?: string;
  STRIPE_LIVE_SECRET_KEY?: string;
  STRIPE_LIVE_WEBHOOK_SECRET?: string;
  /** Retired single-slot names. Ignored (a warning is logged) so an old secret can never pick the mode. */
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

function warn(message: string, fields: Record<string, unknown>): void {
  consoleSink({ level: "warn", message, service: "lp-analytics", fields });
}

/** Only an explicit non-production value opts out; anything else (incl. unset) is production, the strict side. */
export function stageOf(v: string | undefined): PaymentStage {
  return v === "staging" || v === "development" ? "nonproduction" : "production";
}

export function readSlot(
  mode: StripeMode,
  secretKey: string | undefined,
  webhookSecret: string | undefined,
  fetchFn?: FetchFn,
): { slot: StripeSlot | null; issue: SlotIssue | null } {
  const key = secretKey?.trim() ?? "";
  const whsec = webhookSecret?.trim() ?? "";
  if (!key && !whsec) return { slot: null, issue: "missing" };
  let issue: SlotIssue | null = null;
  if (!key || !whsec) issue = "incomplete";
  else if (keyMode(key) !== mode) issue = "wrong_mode_key";
  else if (!whsec.startsWith("whsec_")) issue = "bad_webhook_secret";
  if (issue) {
    // Never log the values themselves.
    warn("lp stripe slot disabled", { mode, issue });
    return { slot: null, issue };
  }
  return { slot: { mode, client: createStripeClient(key, fetchFn), webhookSecret: whsec }, issue: null };
}

export function paymentsFromEnv(env: PaymentEnv, fetchFn?: FetchFn): PaymentsConfig {
  if (env.STRIPE_SECRET_KEY || env.STRIPE_WEBHOOK_SECRET) {
    warn("lp stripe: STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET are retired and ignored", {
      use: "STRIPE_TEST_* / STRIPE_LIVE_*",
    });
  }
  const stage = stageOf(env.LP_STAGE);
  const test = readSlot("test", env.STRIPE_TEST_SECRET_KEY, env.STRIPE_TEST_WEBHOOK_SECRET, fetchFn);
  const live = readSlot("live", env.STRIPE_LIVE_SECRET_KEY, env.STRIPE_LIVE_WEBHOOK_SECRET, fetchFn);
  const config: ConfigGate = env.STRIPE_LIVE_ALLOWED !== "true" ? "not_set" : stage !== "production" ? "not_production" : "ok";
  return { stage, config, slots: { test: test.slot, live: live.slot }, slotIssues: { test: test.issue, live: live.issue } };
}

/** No Stripe at all (tests / an environment without keys). */
export const NO_PAYMENTS: PaymentsConfig = {
  stage: "nonproduction",
  config: "not_set",
  slots: { test: null, live: null },
  slotIssues: { test: "missing", live: "missing" },
};

/** True only with all three gates: the one place that can say "live". */
export function liveActive(p: PaymentsConfig, liveFlag: boolean): boolean {
  return liveFlag && p.config === "ok" && p.slots.live !== null;
}

/**
 * The slot NEW checkouts use. live = all three gates; otherwise test, but never in production
 * (null = paid checkout closed: 決済準備中).
 */
export function checkoutSlot(p: PaymentsConfig, liveFlag: boolean): StripeSlot | null {
  if (liveActive(p, liveFlag)) return p.slots.live;
  if (p.stage === "production") return null;
  return p.slots.test;
}

export type PreflightCheckId = "live_keys" | "config" | "account" | "webhook";
export interface PreflightCheck {
  id: PreflightCheckId;
  ok: boolean;
  /** What is wrong (or what was confirmed), for the person switching. */
  detail: string;
}
export interface PreflightResult {
  ok: boolean;
  checks: PreflightCheck[];
}

const SLOT_DETAIL: Record<SlotIssue, string> = {
  missing: "STRIPE_LIVE_SECRET_KEY / STRIPE_LIVE_WEBHOOK_SECRET が未設定です",
  incomplete: "ライブ用の鍵が片方しか設定されていません（secret key と webhook secret の両方が必要）",
  wrong_mode_key: "ライブ用スロットにライブ鍵（sk_live_ / rk_live_）以外が入っています",
  bad_webhook_secret: "ライブ用 webhook secret が whsec_ で始まっていません",
};
const CONFIG_DETAIL: Record<ConfigGate, string> = {
  ok: "本番の設定で STRIPE_LIVE_ALLOWED = true",
  not_set: "STRIPE_LIVE_ALLOWED が true ではありません（本番の wrangler 設定を変える PR が必要）",
  not_production: "本番環境ではないため、ライブ決済は使えません",
};

/** Read-only checks before turning live on. Every check runs, so the screen shows everything that is missing at once. */
export async function livePreflight(p: PaymentsConfig, webhookUrl: string): Promise<PreflightResult> {
  const live = p.slots.live;
  const checks: PreflightCheck[] = [
    { id: "live_keys", ok: live !== null, detail: live ? "ライブ用の鍵 2 つが正しく設定されています" : SLOT_DETAIL[p.slotIssues.live ?? "missing"] },
    { id: "config", ok: p.config === "ok", detail: CONFIG_DETAIL[p.config] },
  ];
  if (!live) {
    checks.push({ id: "account", ok: false, detail: "ライブ用の鍵が無いため確認できません" });
    checks.push({ id: "webhook", ok: false, detail: "ライブ用の鍵が無いため確認できません" });
    return { ok: false, checks };
  }
  try {
    const a = await live.client.getAccount();
    const ok = a.chargesEnabled && a.detailsSubmitted;
    checks.push({
      id: "account",
      ok,
      detail: ok
        ? "Stripe アカウントは本番の決済を受け付けられます"
        : `Stripe アカウントが決済を受け付けられません（charges_enabled=${a.chargesEnabled} / details_submitted=${a.detailsSubmitted}）`,
    });
  } catch {
    checks.push({ id: "account", ok: false, detail: "Stripe に接続できませんでした（鍵の権限 / 有効性を確認してください）" });
  }
  try {
    const eps = await live.client.listWebhookEndpoints();
    const mine = eps.filter((e) => e.url === webhookUrl && e.status === "enabled");
    const covered = (ev: string) => mine.some((e) => e.enabledEvents.includes("*") || e.enabledEvents.includes(ev));
    const missing = REQUIRED_WEBHOOK_EVENTS.filter((ev) => !covered(ev));
    checks.push({
      id: "webhook",
      ok: mine.length > 0 && missing.length === 0,
      detail:
        mine.length === 0
          ? `ライブの webhook に ${webhookUrl} が登録されていません（または無効です）`
          : missing.length > 0
            ? `webhook に次のイベントが足りません: ${missing.join(", ")}`
            : `webhook ${webhookUrl} に必要なイベントが全て登録されています`,
    });
  } catch {
    checks.push({ id: "webhook", ok: false, detail: "webhook の登録を確認できませんでした（鍵に webhook 読み取り権限が必要です）" });
  }
  return { ok: checks.every((c) => c.ok), checks };
}

/** Typed by hand to turn live on (compared after trimming). */
export const LIVE_CONFIRM_PHRASE = "本番決済を開始する";
