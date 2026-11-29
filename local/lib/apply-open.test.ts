import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXTENSION_TIMEOUT_MS, openApplication, type ChromeLike } from "./apply-open";
import { EXTENSION_ID } from "./extension-id";

const JOB = "2026-10-13-acme-principal";
const URL_TO_OPEN = "https://jobs.example.test/acme/1/apply";

type Reply = unknown;
/** A chrome whose runtime.sendMessage answers (or does not) like the real one. */
function chromeAnswering(reply: Reply, lastError?: { message: string }) {
  const sendMessage = vi.fn((_id: string, _message: unknown, callback: (r: Reply) => void) => {
    queueMicrotask(() => {
      runtime.lastError = lastError;
      callback(lastError ? undefined : reply);
    });
  });
  const runtime: NonNullable<ChromeLike["runtime"]> = { sendMessage, lastError: undefined };
  return { runtime, sendMessage } as const;
}

type OpenWindow = (url: string, target: string, features: string) => unknown;
let openWindow: ReturnType<typeof vi.fn<OpenWindow>>;
beforeEach(() => {
  openWindow = vi.fn<OpenWindow>();
});
afterEach(() => {
  vi.useRealTimers();
});

const run = (chrome: ChromeLike | undefined, timeoutMs = EXTENSION_TIMEOUT_MS) =>
  openApplication({ jobId: JOB, url: URL_TO_OPEN, chrome, openWindow, timeoutMs });

describe("the extension answers ok", () => {
  it("sends the pinned extension only the job id, opens no window of its own and says to click the icon", async () => {
    const { runtime, sendMessage } = chromeAnswering({ ok: true, opened: false });
    const result = await run({ runtime });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0]).toBe(EXTENSION_ID);
    expect(sendMessage.mock.calls[0][1]).toEqual({ type: "jf-open-job", jobId: JOB });
    expect(JSON.stringify(sendMessage.mock.calls[0])).not.toContain(URL_TO_OPEN);
    expect(openWindow).not.toHaveBeenCalled();
    expect(result).toEqual({ how: "extension", message: "Opened in a new tab. Click the Job Finder icon to fill." });
  });
  it("says the panel is open when the extension managed to open it", async () => {
    const { runtime } = chromeAnswering({ ok: true, opened: true });
    const result = await run({ runtime });
    expect(result.how).toBe("extension");
    expect(result.message).toMatch(/^Opened in a new tab\. The Job Finder panel is open/);
    expect(openWindow).not.toHaveBeenCalled();
  });
});

describe("the extension answers not ok", () => {
  it.each([
    ["not-paired", /not paired/],
    ["bad-origin", /different server address/],
    ["server-unreachable", /could not reach/],
    ["server-error", /could not reach/],
    ["unknown-job", /does not know this job/],
    ["linkedin-only", /only a LinkedIn link/],
    ["no-url", /no application link/],
    ["tab-failed", /could not open a tab/],
  ])("%s falls back to a plain new tab and says why", async (reason, why) => {
    const { runtime } = chromeAnswering({ ok: false, reason });
    const result = await run({ runtime });
    expect(openWindow).toHaveBeenCalledWith(URL_TO_OPEN, "_blank", "noopener,noreferrer");
    expect(result.how).toBe("tab");
    expect(result.message).toMatch(/^Opened in a new tab without the extension/);
    expect(result.message).toMatch(why);
  });
  it.each([["constructor"], ["__proto__"], ["toString"], [""]])("treats the object-prototype word %j as unknown", async (reason) => {
    const { runtime } = chromeAnswering({ ok: false, reason });
    expect((await run({ runtime })).message).toBe("Opened in a new tab without the extension (the extension did not open it).");
  });
  it("shows a fixed sentence for a reason it does not know, never the reason itself", async () => {
    const { runtime } = chromeAnswering({ ok: false, reason: "<img src=x onerror=alert(1)>" });
    const result = await run({ runtime });
    expect(result.how).toBe("tab");
    expect(result.message).not.toContain("img");
    expect(result.message).toMatch(/did not open it/);
  });
});

describe("no usable extension", () => {
  it("no chrome global at all", async () => {
    const result = await run(undefined);
    expect(openWindow).toHaveBeenCalledWith(URL_TO_OPEN, "_blank", "noopener,noreferrer");
    expect(result.message).toMatch(/extension not detected/);
  });
  it("a chrome with no runtime, or a runtime without sendMessage", async () => {
    expect((await run({})).message).toMatch(/extension not detected/);
    expect((await run({ runtime: {} })).message).toMatch(/extension not detected/);
    expect(openWindow).toHaveBeenCalledTimes(2);
  });
  it("runtime.lastError set (extension missing, disabled or not allowing this page)", async () => {
    const { runtime } = chromeAnswering(undefined, { message: "Could not establish connection. Receiving end does not exist." });
    const result = await run({ runtime });
    expect(result.message).toMatch(/extension not detected/);
    expect(result.message).not.toContain("Receiving end");
    expect(openWindow).toHaveBeenCalledTimes(1);
  });
  it("sendMessage throwing", async () => {
    const runtime = { sendMessage: () => { throw new Error("boom"); } };
    expect((await run({ runtime })).message).toMatch(/extension not detected/);
    expect(openWindow).toHaveBeenCalledTimes(1);
  });
  it.each([[undefined], [null], ["ok"], [42], [{}]])("a reply that is not an answer (%j)", async (reply) => {
    const { runtime } = chromeAnswering(reply);
    const result = await run({ runtime });
    expect(result.how).toBe("tab");
    expect(openWindow).toHaveBeenCalledTimes(1);
  });
  it("an extension that never answers falls back after the timeout, and a late answer changes nothing", async () => {
    vi.useFakeTimers();
    let late: ((r: Reply) => void) | undefined;
    const runtime = { sendMessage: (_id: string, _m: unknown, cb: (r: Reply) => void) => { late = cb; } };
    const pending = run({ runtime }, 1500);
    await vi.advanceTimersByTimeAsync(1499);
    expect(openWindow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    const result = await pending;
    expect(result.message).toMatch(/extension not detected/);
    expect(openWindow).toHaveBeenCalledTimes(1);
    late?.({ ok: true, opened: true });
    expect(openWindow).toHaveBeenCalledTimes(1);
  });
  it("uses a timeout of about a second and a half", () => {
    expect(EXTENSION_TIMEOUT_MS).toBe(1500);
  });
});
