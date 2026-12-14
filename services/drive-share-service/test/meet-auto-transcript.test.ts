import { describe, expect, it, vi } from "vitest";
import { createGoogleCalendarClient } from "../src/google/calendar-client";

const token = { getAccessToken: async () => "t", grantedScopes: async () => null };
const URL_ = "https://meet.google.com/abc-defg-hij";
const T = "config.artifactConfig.transcriptionConfig.autoTranscriptionGeneration";
const N = "config.artifactConfig.smartNotesConfig.autoSmartNotesGeneration";

function setup(space: unknown, patchStatus: (n: number) => number = () => 200) {
  const patches: { mask: string | null; body: unknown }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    if (init?.method === "PATCH") {
      patches.push({ mask: u.searchParams.get("updateMask"), body: JSON.parse(String(init.body)) });
      const st = patchStatus(patches.length);
      return new Response(JSON.stringify(st === 200 ? {} : { error: { code: st, message: "no licence", status: "FAILED_PRECONDITION" } }), { status: st });
    }
    return new Response(JSON.stringify(space), { status: 200 });
  }) as unknown as typeof fetch;
  return { patches, client: createGoogleCalendarClient({ token: token as never, fetchImpl }) };
}

describe("openMeet auto transcript", () => {
  it("opens the room and turns on transcript + smart notes (never recording)", async () => {
    const { client, patches } = setup({ name: "spaces/x", config: { accessType: "TRUSTED" } });
    await expect(client.openMeet(URL_)).resolves.toBe(true);
    expect(patches).toEqual([
      { mask: "config.accessType", body: { config: { accessType: "OPEN" } } },
      {
        mask: `${T},${N}`,
        body: { config: { artifactConfig: { transcriptionConfig: { autoTranscriptionGeneration: "ON" }, smartNotesConfig: { autoSmartNotesGeneration: "ON" } } } },
      },
    ]);
    expect(JSON.stringify(patches)).not.toContain("recording");
  });

  it("does nothing when everything is already set", async () => {
    const { client, patches } = setup({
      name: "spaces/x",
      config: { accessType: "OPEN", artifactConfig: { transcriptionConfig: { autoTranscriptionGeneration: "ON" }, smartNotesConfig: { autoSmartNotesGeneration: "ON" } } },
    });
    await expect(client.openMeet(URL_)).resolves.toBe(true);
    expect(patches).toEqual([]);
  });

  it("an already open room only gets the missing artifact settings", async () => {
    const { client, patches } = setup({ name: "spaces/x", config: { accessType: "OPEN" } });
    await client.openMeet(URL_);
    expect(patches.map((p) => p.mask)).toEqual([`${T},${N}`]);
  });

  it("when Google refuses the artifact settings, falls back to transcript only, then just warns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { client, patches } = setup({ name: "spaces/x", config: { accessType: "TRUSTED" } }, (n) => (n === 1 ? 200 : 400));
    await expect(client.openMeet(URL_)).resolves.toBe(true);
    expect(patches.map((p) => p.mask)).toEqual(["config.accessType", `${T},${N}`, T]);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
