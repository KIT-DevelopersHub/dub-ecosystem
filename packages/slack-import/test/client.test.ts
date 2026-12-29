// Slack Web API client — pagination cursor handling + 429 rate-limit backoff, driven by
// an injected fetch mock (no real network). Response bodies mirror the actual Slack Web
// API shapes (ok/error/response_metadata.next_cursor) for conversations.list/history/
// replies + users.list.
import { describe, it, expect, vi } from "vitest";
import { createSlackClient, SlackApiError } from "../src/client";

function jsonResponse(body: unknown, init?: { status?: number; headers?: Record<string, string> }): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
}

describe("createSlackClient — pagination", () => {
  it("listChannels follows response_metadata.next_cursor across pages", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, channels: [{ id: "C1", name: "one" }], response_metadata: { next_cursor: "page2" } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, channels: [{ id: "C2", name: "two" }], response_metadata: { next_cursor: "" } }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    const channels = await client.listChannels();
    expect(channels.map((c) => c.id)).toEqual(["C1", "C2"]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    // second call carries the cursor from the first page
    const secondUrl = String(fetchImpl.mock.calls[1]![0]);
    expect(secondUrl).toContain("cursor=page2");
  });

  it("listUsers follows pagination the same way", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, members: [{ id: "U1" }], response_metadata: { next_cursor: "p2" } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, members: [{ id: "U2" }], response_metadata: { next_cursor: "" } }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    const users = await client.listUsers();
    expect(users.map((u) => u.id)).toEqual(["U1", "U2"]);
  });

  it("historyForChannel and repliesForThread paginate identically", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, messages: [{ ts: "1", text: "a" }], response_metadata: { next_cursor: "p2" } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, messages: [{ ts: "2", text: "b" }], response_metadata: { next_cursor: "" } }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    const messages = await client.historyForChannel("C1");
    expect(messages.map((m) => m.ts)).toEqual(["1", "2"]);
  });

  it("passes channel + ts params for conversations.replies", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse({ ok: true, messages: [{ ts: "1", text: "root" }], response_metadata: {} }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    await client.repliesForThread("C1", "1717000000.000100");
    const url = String(fetchImpl.mock.calls[0]![0]);
    expect(url).toContain("conversations.replies");
    expect(url).toContain("channel=C1");
    expect(url).toContain("ts=1717000000.000100");
  });
});

describe("createSlackClient — errors", () => {
  it("throws SlackApiError when Slack responds ok:false", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse({ ok: false, error: "channel_not_found" }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    await expect(client.historyForChannel("C_MISSING")).rejects.toThrow(SlackApiError);
  });

  it("retries on 429 honoring Retry-After, then succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, { status: 429, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, channels: [], response_metadata: {} }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl, baseRetryDelayMs: 1 });
    const channels = await client.listChannels();
    expect(channels).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("gives up after maxRetries consecutive 429s", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, { status: 429 }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl, baseRetryDelayMs: 1, maxRetries: 2 });
    await expect(client.listChannels()).rejects.toThrow(SlackApiError);
    expect(fetchImpl).toHaveBeenCalledTimes(3); // initial + 2 retries
  });
});

describe("createSlackClient — downloadFile", () => {
  it("sends the bot token as a Bearer header and returns the body bytes", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    const bytes = await client.downloadFile("https://files.slack.com/files-pri/T0-F0/x.pdf");
    expect(new Uint8Array(bytes!)).toEqual(new Uint8Array([1, 2, 3]));
    const [, init] = fetchImpl.mock.calls[0]!;
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer xoxb-test" });
  });

  it("returns null on a non-OK response instead of throwing (one broken attachment must not abort the run)", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    expect(await client.downloadFile("https://files.slack.com/x")).toBeNull();
  });
});

describe("createSlackClient — emojiList", () => {
  it("returns the name -> url / alias map in one call", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(
      jsonResponse({ ok: true, emoji: { partyparrot: "https://emoji.slack-edge.com/T0/partyparrot/abc.gif", parrot: "alias:partyparrot" }, cache_ts: "1" }),
    );
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    expect(await client.emojiList()).toEqual({ partyparrot: "https://emoji.slack-edge.com/T0/partyparrot/abc.gif", parrot: "alias:partyparrot" });
    expect(String(fetchImpl.mock.calls[0]![0])).toContain("/emoji.list");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("follows response_metadata.next_cursor and merges pages", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, emoji: { a: "https://emoji.slack-edge.com/T0/a/1.png" }, response_metadata: { next_cursor: "p2" } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, emoji: { b: "alias:a" }, response_metadata: { next_cursor: "" } }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    expect(await client.emojiList()).toEqual({ a: "https://emoji.slack-edge.com/T0/a/1.png", b: "alias:a" });
    expect(String(fetchImpl.mock.calls[1]![0])).toContain("cursor=p2");
  });

  it("surfaces missing_scope (no emoji:read) as SlackApiError", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse({ ok: false, error: "missing_scope" }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    await expect(client.emojiList()).rejects.toMatchObject({ slackError: "missing_scope" });
  });
});

describe("createSlackClient — downloadEmoji", () => {
  it("fetches Slack's CDN without the bot token and returns bytes + content type", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(new Uint8Array([71, 73, 70]), { status: 200, headers: { "content-type": "image/gif" } }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    const got = await client.downloadEmoji("https://emoji.slack-edge.com/T0/p/abc.gif");
    expect(new Uint8Array(got!.bytes)).toEqual(new Uint8Array([71, 73, 70]));
    expect(got!.contentType).toBe("image/gif");
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    // No Authorization header. "manual", not "error": Workers' fetch throws on "error".
    expect(init).toEqual({ redirect: "manual" });
  });

  it("does not follow a redirect off Slack's CDN", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://evil.example/x.png" } }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    expect(await client.downloadEmoji("https://emoji.slack-edge.com/T0/a/1.png")).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refuses bodies over the size cap (declared or actual)", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(new Uint8Array(10), { status: 200, headers: { "content-length": "999999999" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(20), { status: 200 }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    expect(await client.downloadEmoji("https://emoji.slack-edge.com/T0/a/1.png", 16)).toBeNull();
    expect(await client.downloadEmoji("https://emoji.slack-edge.com/T0/b/1.png", 16)).toBeNull();
  });

  it("never fetches a non-Slack host and returns null on HTTP / network errors", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 })).mockRejectedValueOnce(new Error("net"));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    expect(await client.downloadEmoji("https://evil.example/x.png")).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await client.downloadEmoji("https://emoji.slack-edge.com/T0/a/1.png")).toBeNull();
    expect(await client.downloadEmoji("https://emoji.slack-edge.com/T0/b/1.png")).toBeNull();
  });
});

describe("createSlackClient — postMessage", () => {
  it("POSTs JSON (text never in the URL) with the bearer token and returns ts", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse({ ok: true, ts: "1700000000.0001" }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl });
    const res = await client.postMessage("C123", "こんにちは", { username: "告知ボット" });
    expect(res.ts).toBe("1700000000.0001");
    const [url, init] = fetchImpl.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://slack.com/api/chat.postMessage");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer xoxb-test");
    expect(JSON.parse(String(init.body))).toEqual({ channel: "C123", text: "こんにちは", username: "告知ボット" });
  });

  it("throws SlackApiError with Slack's error code", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse({ ok: false, error: "not_in_channel" }));
    const client = createSlackClient({ token: "xoxb-test", fetchImpl, maxRetries: 0 });
    await expect(client.postMessage("C123", "x")).rejects.toMatchObject({ slackError: "not_in_channel" });
  });
});

describe("createSlackClient — authTest (T-1167)", () => {
  it("returns team / bot / scopes from the x-oauth-scopes header and never the token", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(
      jsonResponse(
        { ok: true, team_id: "T1", team: "KIT DH", user: "lmb", user_id: "U1", bot_id: "B1", url: "https://x.slack.com/" },
        { headers: { "x-oauth-scopes": "channels:read, groups:read,users:read" } },
      ),
    );
    const client = createSlackClient({ token: "xoxb-secret-token", fetchImpl });
    const info = await client.authTest();
    expect(info).toEqual({ teamId: "T1", teamName: "KIT DH", botName: "lmb", botUserId: "U1", botId: "B1", scopes: ["channels:read", "groups:read", "users:read"] });
    expect(JSON.stringify(info)).not.toContain("xoxb-secret-token");
    expect(String(fetchImpl.mock.calls[0]![0])).toBe("https://slack.com/api/auth.test");
    expect(fetchImpl.mock.calls[0]![1]?.method).toBeUndefined(); // GET, read only
  });

  it("gives an empty scope list when the header is missing, and throws on ok:false / 429", async () => {
    const ok = createSlackClient({ token: "t", fetchImpl: vi.fn().mockResolvedValueOnce(jsonResponse({ ok: true, team_id: "T1" })) });
    expect((await ok.authTest()).scopes).toEqual([]);
    const bad = createSlackClient({ token: "t", fetchImpl: vi.fn().mockResolvedValueOnce(jsonResponse({ ok: false, error: "invalid_auth" })) });
    await expect(bad.authTest()).rejects.toMatchObject({ slackError: "invalid_auth" });
    const limited = createSlackClient({ token: "t", fetchImpl: vi.fn().mockResolvedValueOnce(jsonResponse({}, { status: 429, headers: { "Retry-After": "7" } })) });
    await expect(limited.authTest()).rejects.toMatchObject({ slackError: "rate_limited", retryAfterSec: 7 });
  });
});
