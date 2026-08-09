// Fixed seed fixtures (frozen at P0b). Prefix-ULID form; SEED marker keeps ids
// stable + recognizable. minimal / conference-demo use these as the base.
import { identity } from "@dub/types";
type PermissionKey = identity.PermissionKey;
const PERMISSION_CATALOG = identity.PERMISSION_CATALOG;

export const SEED = {
  orgs: {
    primary: { id: "org_01SEED0000000000000000DUB0", slug: "devhub", name: "DevelopersHub" },
    outsider: { id: "org_01SEED00000000000000OTHER", slug: "other-org", name: "Other Org" },
  },
  roleKeys: ["admin", "organizer", "member"] as const,
  users: {
    admin: { id: "user_01SEED000000000000000ADMIN", email: "demo-admin@dev.developershub.jp", googleSub: "dev:demo-admin@dev.developershub.jp", displayName: "Demo Admin", org: "primary", role: "admin" },
    organizer: { id: "user_01SEED00000000000000ORGNZ", email: "demo-organizer@dev.developershub.jp", googleSub: "dev:demo-organizer@dev.developershub.jp", displayName: "Demo Organizer", org: "primary", role: "organizer" },
    member: { id: "user_01SEED00000000000000MEMBER", email: "demo-member@dev.developershub.jp", googleSub: "dev:demo-member@dev.developershub.jp", displayName: "Demo Member", org: "primary", role: "member" },
    outsider: { id: "user_01SEED0000000000000OUTSDR", email: "demo-outsider@dev.developershub.jp", googleSub: "dev:demo-outsider@dev.developershub.jp", displayName: "Demo Outsider", org: "outsider", role: "member" },
  },
  event: { id: "event_01SEED000000000000000CONF0", title: "Hokuriku IT Conference 2026" },
  actions: {
    venue: { id: "action_01SEED00000000000000VENUE", kind: "venue" },
    sponsor: { id: "action_01SEED0000000000000SPNSR", kind: "sponsor" },
  },
  tasks: {
    root: { id: "task_01SEED0000000000000000ROOT", title: "Book the venue" },
    blocked: { id: "task_01SEED00000000000000BLOCK", title: "Confirm sponsors" },
  },
  roleIds: {
    admin: "role_01SEED0000000000000000ADMN",
    organizer: "role_01SEED00000000000000ORGNR",
    member: "role_01SEED00000000000000MEMBR",
  },
} as const;

const ALL_KEYS = PERMISSION_CATALOG.map((e) => e.key) as PermissionKey[];

// system role -> permission set (used by seed; identity service treats these as reference data).
export const SYSTEM_ROLE_PERMISSIONS: Record<"admin" | "organizer" | "member", PermissionKey[]> = {
  admin: ALL_KEYS,
  organizer: [
    "identity:read",
    "event:read", "event:write", "event:admin",
    "task:read", "task:write", "task:delete",
    "file:read", "file:write",
    "notif:send", "chat:create", "infra:read", "audit:read",
  ],
  member: ["identity:read", "event:read", "task:read", "task:write", "file:read", "chat:create"],
};
