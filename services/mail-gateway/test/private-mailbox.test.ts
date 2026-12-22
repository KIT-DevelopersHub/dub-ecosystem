// T-914 本人だけが読める受信箱 (0030 mail_private_mailbox). While the switch is on, the owner's
// mail is hidden from every OTHER account — mail:read_all oversight, role sharing / cross-role
// visibility, 班・チームの閲覧 (#942) and the archive@ copy of their sends — and the owner still
// sees all of it. Only the owner can flip the switch; turning it off restores the old view.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fetcher } from "@cloudflare/workers-types";
import type { mail } from "@dub/types";
import handler from "../src/index";
import { MockMailProvider, type OutboundMail } from "../src/provider";
import { getPrivateMailbox, setPrivateMailbox } from "../src/private-mailbox";
import { getInboundDetail, getSentDetail, listInbound, listSent, listThread } from "../src/repo";
import { countFolders, listInboundFolder } from "../src/folders";
import { fakeIdentityFetcher, makeEnv, makeHarness } from "./helpers";

const OWNER = "usr_owner";
const ROSTER = {
  usr_owner: { email: "owner@developershub.jp" },
  usr_admin: { email: "admin@developershub.jp" },
  usr_peer: { email: "peer@developershub.jp" },
  usr_lead: { email: "lead@developershub.jp" },
};

type Raw = ReturnType<typeof makeHarness>["raw"];

/** One inbound message + its delivery rows (0018). `owners` = recipients with a delivery. */
function seedInbound(raw: Raw, id: string, owners: (string | null)[], from = "sender@bank.example", envelope = "x@developershub.jp") {
  raw
    .prepare(
      `INSERT INTO mail_inbound
         (id, message_id, thread_id, mailbox, from_json, to_json, subject, snippet,
          auto_submitted, loop_marker, received_at, created_at, body_text, html_body, read_at, owner_user_id)
       VALUES (?, ?, ?, 'info', ?, ?, 'Hi', 'snip', NULL, NULL, ?, ?, 'body', NULL, NULL, ?)`,
    )
    .run(id, `<${id}@x>`, `thr_${id}`, JSON.stringify({ email: from }), JSON.stringify([{ email: envelope }]),
      "2026-12-20T00:00:00.000Z", "2026-12-20T00:00:00.000Z", owners[0] ?? null);
  for (const [i, o] of owners.entries()) {
    raw
      .prepare(`INSERT INTO mail_inbound_delivery (id, inbound_id, owner_user_id, envelope_to, read_at, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)`)
      .run(`dlv_${id}_${i}`, id, o, o ? `${o}@developershub.jp` : "archive@developershub.jp", "2026-12-20T00:00:00.000Z", "2026-12-20T00:00:00.000Z");
  }
}

function seedSent(raw: Raw, id: string, owner: string) {
  raw
    .prepare(
      `INSERT INTO mail_send_log (id, idempotency_key, req_hash, requester, status, to_json, subject, created_at, updated_at, owner_user_id, from_address)
       VALUES (?, ?, 'h', 'test', 'sent', ?, 'S', ?, ?, ?, ?)`,
    )
    .run(id, `idem_${id}`, JSON.stringify([{ email: "x@partner.example" }]), "2026-12-20T00:00:00.000Z", "2026-12-20T00:00:00.000Z", owner, `${owner}@developershub.jp`);
}

function seedAll(raw: Raw) {
  seedInbound(raw, "mailin_owner", [OWNER]); // the owner's personal mail (bank)
  seedInbound(raw, "mailin_peer", ["usr_peer"]); // someone else's mail
  seedInbound(raw, "mailin_both", [OWNER, "usr_peer"]); // To owner + Cc peer
  // archive@ copy of a send BY the owner (no owner delivery; From = the owner's address)
  seedInbound(raw, "mailin_archive_owner", [null], "owner@developershub.jp", "archive@developershub.jp");
  seedInbound(raw, "mailin_archive_peer", [null], "peer@developershub.jp", "archive@developershub.jp");
  seedSent(raw, "maillog_owner", OWNER);
  seedSent(raw, "maillog_peer", "usr_peer");
}

/** The same counts computed on a copy of the data that never had the owner's mail. */
async function countFoldersWithout(_raw: Raw) {
  const h = makeHarness();
  seedInbound(h.raw, "mailin_peer", ["usr_peer"]);
  seedInbound(h.raw, "mailin_archive_peer", [null], "peer@developershub.jp", "archive@developershub.jp");
  return countFolders(h.db, oversight, "usr_admin");
}

const ids = (items: { id: string }[]) => items.map((m) => m.id).sort();
const oversight = { readAll: true as const, viewer: "usr_admin" };

describe("repo scoping with a private mailbox", () => {
  it("off (default): read_all oversight sees everything, as before", async () => {
    const h = makeHarness();
    seedAll(h.raw);
    expect(ids((await listInbound(h.db, { ownerUserId: oversight, viewer: "usr_admin", limit: 50 })).items)).toEqual(
      ["mailin_archive_owner", "mailin_archive_peer", "mailin_both", "mailin_owner", "mailin_peer"],
    );
    expect(ids((await listSent(h.db, { ownerUserId: oversight, viewer: "usr_admin", limit: 50 })).items)).toEqual(["maillog_owner", "maillog_peer"]);
  });

  it("on: read_all oversight loses the owner's received, sent and archive@ copies — nothing else", async () => {
    const h = makeHarness();
    seedAll(h.raw);
    await setPrivateMailbox(h.db, OWNER, "Owner@developershub.jp", true);

    expect(ids((await listInbound(h.db, { ownerUserId: oversight, viewer: "usr_admin", limit: 50 })).items)).toEqual(["mailin_archive_peer", "mailin_peer"]);
    expect(await getInboundDetail(h.db, "mailin_owner", oversight, "usr_admin")).toBeNull();
    expect(await getInboundDetail(h.db, "mailin_archive_owner", oversight, "usr_admin")).toBeNull();
    expect(await listThread(h.db, "thr_mailin_owner", oversight, "usr_admin")).toEqual([]);
    expect(ids((await listSent(h.db, { ownerUserId: oversight, viewer: "usr_admin", limit: 50 })).items)).toEqual(["maillog_peer"]);
    expect(await getSentDetail(h.db, "maillog_owner", oversight, "usr_admin")).toBeNull();

    const folder = await listInboundFolder(h.db, { scope: oversight, viewer: "usr_admin", folder: "inbox", limit: 50 });
    expect(ids(folder.items)).toEqual(["mailin_archive_peer", "mailin_peer"]);
    expect(JSON.stringify(await countFolders(h.db, oversight, "usr_admin"))).toEqual(
      JSON.stringify(await countFoldersWithout(h.raw)),
    );
  });

  it("on: the owner still sees all of their own mail (also through their own read_all)", async () => {
    const h = makeHarness();
    seedAll(h.raw);
    await setPrivateMailbox(h.db, OWNER, "owner@developershub.jp", true);
    expect(ids((await listInbound(h.db, { ownerUserId: OWNER, viewer: OWNER, limit: 50 })).items)).toEqual(["mailin_both", "mailin_owner"]);
    expect(ids((await listSent(h.db, { ownerUserId: OWNER, viewer: OWNER, limit: 50 })).items)).toEqual(["maillog_owner"]);
    const ownOversight = { readAll: true as const, viewer: OWNER };
    expect(ids((await listInbound(h.db, { ownerUserId: ownOversight, viewer: OWNER, limit: 50 })).items)).toContain("mailin_owner");
    expect(await getSentDetail(h.db, "maillog_owner", ownOversight, OWNER)).not.toBeNull();
  });

  it("on: a Cc'd colleague still sees their own copy", async () => {
    const h = makeHarness();
    seedAll(h.raw);
    await setPrivateMailbox(h.db, OWNER, "owner@developershub.jp", true);
    expect(ids((await listInbound(h.db, { ownerUserId: "usr_peer", viewer: "usr_peer", limit: 50 })).items)).toEqual(["mailin_both", "mailin_peer"]);
  });

  it("on: role sharing / cross-role visibility never reaches the private owner", async () => {
    const h = makeHarness();
    seedAll(h.raw);
    await setPrivateMailbox(h.db, OWNER, "owner@developershub.jp", true);
    const shared = { userIds: ["usr_peer", OWNER], viewer: "usr_peer" };
    expect(ids((await listInbound(h.db, { ownerUserId: shared, viewer: "usr_peer", limit: 50 })).items)).toEqual(["mailin_both", "mailin_peer"]);
    expect(await getInboundDetail(h.db, "mailin_owner", shared, "usr_peer")).toBeNull();
  });

  it("off again: visibility returns exactly, and the row is kept (no physical delete)", async () => {
    const h = makeHarness();
    seedAll(h.raw);
    await setPrivateMailbox(h.db, OWNER, "owner@developershub.jp", true);
    expect((await setPrivateMailbox(h.db, OWNER, null, false)).enabled).toBe(false);
    expect(ids((await listInbound(h.db, { ownerUserId: oversight, viewer: "usr_admin", limit: 50 })).items)).toHaveLength(5);
    const row = h.raw.prepare(`SELECT disabled_at FROM mail_private_mailbox WHERE owner_user_id = ?`).get(OWNER) as { disabled_at: string | null };
    expect(row.disabled_at).not.toBeNull();
    // on again keeps working
    expect((await setPrivateMailbox(h.db, OWNER, "owner@developershub.jp", true)).enabled).toBe(true);
    expect(await getInboundDetail(h.db, "mailin_owner", oversight, "usr_admin")).toBeNull();
  });

  it("refuses to turn on without a company address", async () => {
    const h = makeHarness();
    await expect(setPrivateMailbox(h.db, OWNER, null, true)).rejects.toMatchObject({ status: 400 });
    expect((await getPrivateMailbox(h.db, OWNER)).enabled).toBe(false);
  });
});

// ---- through the HTTP surface ----
beforeEach(() => {
  vi.spyOn(MockMailProvider.prototype, "send").mockImplementation(async (m: OutboundMail) => ({ providerMessageId: `mock-${m.messageId}` }));
});
afterEach(() => vi.restoreAllMocks());

function memberFetcher(): Fetcher {
  return {
    fetch: async (req: Request) => {
      const url = new URL(req.url);
      const viewer = url.searchParams.get("userId");
      const items: mail.MailManagedMailbox[] =
        viewer === "usr_lead"
          ? [
              { userId: OWNER, name: "owner", relation: "team" },
              { userId: "usr_peer", name: "peer", relation: "team" },
            ]
          : [];
      return Response.json({ items });
    },
  } as unknown as Fetcher;
}

const BASE = ["app:mail:view", "app:mail:edit", "mail:read", "mail:send"];
const OVERSIGHT = [...BASE, "mail:read_all", "mail:read_managed"];

function setup(grants: readonly string[] = OVERSIGHT, rolePeers?: Record<string, string[]>) {
  const made = makeEnv({ SVC_IDENTITY: fakeIdentityFetcher(true, ROSTER, grants, rolePeers), SVC_MEMBER: memberFetcher() });
  const call = (path: string, user: string, init: RequestInit = {}) =>
    handler.fetch(
      new Request(`https://svc${path}`, { ...init, headers: { "content-type": "application/json", "x-dub-request-id": "req_private", "x-dub-user-id": user } }),
      made.env,
      {} as never,
    );
  seedAll(made.raw);
  return { ...made, call };
}

const put = (enabled: unknown) => ({ method: "PUT", body: JSON.stringify({ enabled }) });
const listIds = async (res: Response) => ids(((await res.json()) as mail.MailMessagePage).items);

describe("GET / PUT /mail/private-mailbox", () => {
  it("the owner turns it on; another read_all account then cannot see the owner's mail", async () => {
    const { call } = setup(); // everyone holds mail:read_all (oversight)
    expect(await listIds(await call("/mail/messages?limit=50", "usr_admin"))).toContain("mailin_owner");

    const on = await call("/mail/private-mailbox", OWNER, put(true));
    expect(on.status).toBe(200);
    expect(((await on.json()) as mail.MailPrivateMailboxSetting).enabled).toBe(true);

    const seen = await listIds(await call("/mail/messages?limit=50", "usr_admin"));
    expect(seen).not.toContain("mailin_owner");
    expect(seen).not.toContain("mailin_both");
    expect(seen).not.toContain("mailin_archive_owner");
    expect(seen).toContain("mailin_peer");
    expect((await call("/mail/messages/mailin_owner", "usr_admin")).status).toBe(404);
    expect((await call("/mail/sent/maillog_owner", "usr_admin")).status).toBe(404);

    expect(await listIds(await call("/mail/messages?limit=50", OWNER))).toContain("mailin_owner");
  });

  it("each account's switch is its own: another user's GET/PUT never touches the owner's", async () => {
    const { call } = setup();
    await call("/mail/private-mailbox", OWNER, put(true));
    const adminView = (await (await call("/mail/private-mailbox", "usr_admin")).json()) as mail.MailPrivateMailboxSetting;
    expect(adminView.enabled).toBe(false);
    await call("/mail/private-mailbox", "usr_admin", put(false)); // only switches admin's own (already off)
    expect((await call("/mail/messages/mailin_owner", "usr_admin")).status).toBe(404);
  });

  it("rejects a non-boolean body", async () => {
    const { call } = setup();
    expect((await call("/mail/private-mailbox", OWNER, put("yes"))).status).toBe(400);
  });

  it("role sharing: a peer of the same role does not see the private owner's mail", async () => {
    const { call } = setup([...BASE, "mail:read_role_shared"], { usr_peer: [OWNER] });
    expect(await listIds(await call("/mail/messages?limit=50", "usr_peer"))).toContain("mailin_owner");
    await call("/mail/private-mailbox", OWNER, put(true));
    const seen = await listIds(await call("/mail/messages?limit=50", "usr_peer"));
    expect(seen).not.toContain("mailin_owner");
    expect(seen).toContain("mailin_both"); // the peer's own Cc copy
  });

  it("班・チームの閲覧: a private mailbox is neither listed nor openable (403)", async () => {
    const { call } = setup();
    expect((await call(`/mail/managed/${OWNER}/messages`, "usr_lead")).status).toBe(200);
    await call("/mail/private-mailbox", OWNER, put(true));
    const list = (await (await call("/mail/managed-mailboxes", "usr_lead")).json()) as mail.MailManagedMailboxList;
    expect(list.items.map((i) => i.userId)).toEqual(["usr_peer"]);
    expect((await call(`/mail/managed/${OWNER}/messages`, "usr_lead")).status).toBe(403);
    expect((await call(`/mail/managed/${OWNER}/sent`, "usr_lead")).status).toBe(403);
    expect((await call(`/mail/managed/usr_peer/messages`, "usr_lead")).status).toBe(200);
  });
});
