import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PairCardView } from "@local/components/PairCard";
import { copyText } from "@local/lib/pair-card";

const SERVER = "http://127.0.0.1:4827";
const TOKEN = "synthetic-pair-token-0123456789abcdef";
const noop = () => undefined;
const render = (over: Partial<Parameters<typeof PairCardView>[0]> = {}) =>
  renderToStaticMarkup(<PairCardView server={SERVER} token={TOKEN} revealed={false} copyStatus="idle" onToggle={noop} onCopy={noop} {...over} />);

describe("pair card", () => {
  it("shows the server URL and keeps the token masked by default", () => {
    const html = render();
    expect(html).toContain(SERVER);
    expect(html).not.toContain(TOKEN);
    expect(html).toContain("Show");
    expect(html).toContain("Copy");
  });
  it("reveals the token only once Show was pressed", () => {
    const html = render({ revealed: true });
    expect(html).toContain(TOKEN);
    expect(html).toContain("Hide");
  });
  it("says to run uv run jf local when no token is configured, with no buttons and no empty value", () => {
    const html = render({ token: null });
    expect(html).toContain("uv run jf local");
    expect(html).not.toContain("Show");
    expect(html).not.toContain("Copy");
    expect(html).not.toContain("pair-token-value");
  });
  it("reports the copy outcome", () => {
    expect(render({ copyStatus: "copied" })).toContain("Copied");
    expect(render({ copyStatus: "failed" })).toContain("Copy failed");
  });
});

describe("copyText", () => {
  it("writes the text to the clipboard", async () => {
    const writeText = vi.fn(async () => undefined);
    expect(await copyText({ writeText }, TOKEN)).toBe("copied");
    expect(writeText).toHaveBeenCalledWith(TOKEN);
  });
  it("fails without throwing when the clipboard is missing or refuses", async () => {
    expect(await copyText(undefined, TOKEN)).toBe("failed");
    expect(await copyText({ writeText: async () => { throw new Error("denied"); } }, TOKEN)).toBe("failed");
  });
});
