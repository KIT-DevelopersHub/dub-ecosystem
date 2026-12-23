#!/usr/bin/env node
// Mac mini side of the event AI digest (#879) — a STUB until the Mac mini arrives.
//
// Dials OUT to event-service's EventDigestHub DO over a WebSocket (no inbound port at
// home), answers {t:"req", id, op, payload} frames with {t:"res", id, ok, body}, and
// keeps the link alive with "ping" (answered by the DO runtime without waking it).
//
//   DIGEST_HUB_URL=wss://<event-digest host>/agent/event-digest/ws \
//   DIGEST_AGENT_SECRET=... \
//   LOCAL_LLM_URL=http://127.0.0.1:8080/v1/chat/completions \   # optional; absent => echo mode
//   node tools/event-digest-agent/agent.mjs
//
// Node 22+ (global WebSocket). No dependencies on purpose.
const HUB = process.env.DIGEST_HUB_URL;
const SECRET = process.env.DIGEST_AGENT_SECRET;
const LLM = process.env.LOCAL_LLM_URL ?? "";
const MODEL = process.env.LOCAL_LLM_MODEL ?? "inkling-2-mini";
if (!HUB || !SECRET) {
  console.error("DIGEST_HUB_URL and DIGEST_AGENT_SECRET are required");
  process.exit(2);
}

const PING_MS = 30_000;
const MAX_ITEMS = 12;
const MAX_LINES = 8;
let backoff = 1_000;

/** Ask the local model; null when no model is configured (echo mode). */
async function complete(system, user, maxTokens = 0) {
  if (!LLM) return null;
  const res = await fetch(LLM, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, temperature: 0.2, ...(maxTokens ? { max_tokens: maxTokens } : {}), messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
  });
  if (!res.ok) throw new Error(`local llm ${res.status}`);
  const j = await res.json();
  return j.choices?.[0]?.message?.content ?? "";
}

/** gemma wraps JSON in ```json ... ``` fences: strip them (and any text around the array) before parsing. */
export function stripFence(text) {
  const t = String(text ?? "").trim();
  const m = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (m) return m[1].trim();
  if (t.startsWith("{") || t.startsWith("[")) return t;
  // Text around the JSON: cut from the first opening bracket to the last matching closer.
  const a = t.search(/[[{]/);
  if (a < 0) return t;
  const close = t[a] === "{" ? "}" : "]";
  const b = t.lastIndexOf(close);
  return b > a ? t.slice(a, b + 1) : t;
}

// summarize: input = { event, changed[], all[], previous }. Every returned line MUST carry
// a link copied from an input item — event-service drops any line whose link it did not
// produce, so an invented source can never reach the screen.
async function summarize(input) {
  // gemma3:4b writes ~45 tokens/s and the gateway cuts the manual run at 15 s (T-1129: 40 items = 30 s),
  // so feed it at most MAX_ITEMS (changed sources first) and cap the output at MAX_LINES lines.
  const changedKeys = new Set((input?.changed ?? []).flatMap((s) => (s.items ?? []).map((i) => i.link + "\n" + i.text)));
  const all = (input?.all ?? []).flatMap((s) => s.items ?? []);
  const items = [...all.filter((i) => changedKeys.has(i.link + "\n" + i.text)), ...all.filter((i) => !changedKeys.has(i.link + "\n" + i.text))]
    .slice(0, MAX_ITEMS)
    .map((i) => ({ ...i, text: String(i.text ?? "").slice(0, 80) }));
  // The model only picks an item number (i) and writes the sentence; source/link are copied from
  // that item here, so a missing or invented link can never get through (T-1144: gemma dropped link).
  const numbered = items.map((it, i) => ({ i, text: it.text }));
  const text = await complete(
    `あなたはイベント運営のまとめ係です。与えられた項目だけを使い、1行1文で要点を日本語で書きます。行数は多くても${MAX_LINES}行までにします。各行は JSON {"i","text"} で、i は元にした項目の番号をそのまま使います。JSON 配列だけを返します。`,
    JSON.stringify({ event: input?.event?.title, items: numbered }),
    MAX_LINES * 60,
  );
  if (text === null) return { lines: items.slice(0, 20).map((i) => ({ text: i.text, source: i.source, link: i.link })) };
  try {
    const raw = JSON.parse(stripFence(text));
    const lines = (Array.isArray(raw) ? raw : [])
      .filter((r) => r && Number.isInteger(r.i) && items[r.i] && typeof r.text === "string" && r.text.trim() !== "")
      .slice(0, MAX_LINES)
      .map((r) => ({ text: r.text.trim(), source: items[r.i].source, link: items[r.i].link }));
    return { lines };
  } catch {
    return { lines: [] };
  }
}

// ask: { eventId, question, items[] } (T-1144). items are the event's already-filtered, already-redacted
// digest items ({source,text,link}); the model answers from them only. It returns {"answer","i":[...]}
// (i = numbers of the items it used); sources are built here from those items, so a link is never invented.
const MAX_ASK_ITEMS = 20;
const ASK_SYSTEM =
  "あなたは学生団体の運営ツール「Dub」の AI アシスタントです。与えられたイベントの項目だけを根拠に、日本語で短く（2〜3文）答えます。項目に無いことは「分かりません」と答え、作り話をしません。JSON {\"answer\":\"答え\",\"i\":[使った項目の番号]} だけを返します。";
async function ask(payload) {
  const question = String(payload?.question ?? "").slice(0, 500);
  const items = (Array.isArray(payload?.items) ? payload.items : [])
    .filter((it) => it && typeof it.text === "string" && typeof it.link === "string" && it.link !== "")
    .slice(0, MAX_ASK_ITEMS);
  const text = await complete(
    ASK_SYSTEM,
    JSON.stringify({ question, items: items.map((it, i) => ({ i, text: it.text.slice(0, 120) })) }),
    300,
  );
  if (text === null) return { answer: `（AI モデル未設定のため、聞かれた文をそのまま返します）${question.slice(0, 50)}`, sources: [] };
  try {
    const r = JSON.parse(stripFence(text));
    const answer = typeof r?.answer === "string" ? r.answer.trim() : "";
    if (answer === "") throw new Error("empty");
    const used = [...new Set((Array.isArray(r.i) ? r.i : []).filter((n) => Number.isInteger(n) && items[n]))].slice(0, 5);
    if (answer.includes("分かりません")) return { answer, sources: [] }; // "I don't know" cites nothing
    return { answer, sources: used.map((n) => ({ label: items[n].text.slice(0, 30), link: items[n].link })) };
  } catch {
    // The model ignored the JSON shape: its plain text is still an answer, just without sources.
    // Slightly broken JSON (e.g. a stray ";") must not leak as raw text: pull out the answer string if present.
    const m = String(text).match(/"answer"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    let plain = String(text).replace(/```(?:json)?/gi, "").trim();
    if (m) {
      try {
        plain = JSON.parse(`"${m[1]}"`);
      } catch {
        plain = m[1];
      }
    }
    return { answer: plain.replace(/（i:[\d,\s i:]*）/g, "").trim(), sources: [] };
  }
}

// chat: { question, screen } from the header AI panel (T-1020). Only these two strings
// arrive — no app data. A failing local model (crashed, out of memory) throws, which goes
// back as ok:false and the member sees 「サーバーが停止しているため使えません」.
const CHAT_SYSTEM =
  "あなたは学生団体の運営ツール「Dub」の AI アシスタントです。日本語で、短く、やさしく答えます。分からないことは分からないと言い、作り話をしません。";
async function chat(payload) {
  const question = String(payload?.question ?? "").slice(0, 500);
  const screen = String(payload?.screen ?? "").slice(0, 40);
  const user = screen ? `（いま見ている画面: ${screen}）\n${question}` : question;
  const text = await complete(CHAT_SYSTEM, user);
  if (text === null) return { answer: `（AI モデル未設定のため、聞かれた文をそのまま返します）${question.slice(0, 50)}` };
  return { answer: String(text).trim() };
}

function connect() {
  const ws = new WebSocket(HUB, { headers: { Authorization: `Bearer ${SECRET}` } });
  let ping;
  ws.addEventListener("open", () => {
    backoff = 1_000;
    console.log("connected", HUB);
    ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), PING_MS);
  });
  ws.addEventListener("message", async (ev) => {
    if (ev.data === "pong") return;
    let f;
    try {
      f = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (f?.t !== "req" || typeof f.id !== "string") return;
    try {
      const body =
        f.op === "summarize" ? await summarize(f.payload)
        : f.op === "ask" ? await ask(f.payload)
        : f.op === "chat" ? await chat(f.payload)
        : { error: "unknown_op" };
      ws.send(JSON.stringify({ t: "res", id: f.id, ok: true, body }));
    } catch (err) {
      ws.send(JSON.stringify({ t: "res", id: f.id, ok: false, body: { error: String(err?.message ?? err) } }));
    }
  });
  ws.addEventListener("close", () => {
    clearInterval(ping);
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 60_000);
  });
  ws.addEventListener("error", () => ws.close());
}

connect();
