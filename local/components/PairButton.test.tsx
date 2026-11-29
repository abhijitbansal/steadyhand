import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PairButtonView, sendPairMessage, type PairChrome } from "@local/components/PairButton";
import { PairCardView } from "@local/components/PairCard";
import { EXTENSION_ID } from "@local/lib/extension-id";

const BASE = "http://127.0.0.1:4827";
const TOKEN = "synthetic-pair-token-0123456789abcdef";
const noop = () => undefined;

type Reply = { ok: boolean } | undefined;
const fakeChrome = (reply: Reply, lastError?: { message: string }) => {
  const sendMessage = vi.fn((_id: string, _message: unknown, callback: (reply?: unknown) => void) => callback(reply));
  const chrome: PairChrome = { runtime: { sendMessage, lastError } };
  return { chrome, sendMessage };
};

describe("sendPairMessage", () => {
  it("says sent when the extension answers ok", async () => {
    const { chrome } = fakeChrome({ ok: true });
    expect(await sendPairMessage(chrome, EXTENSION_ID, BASE, TOKEN)).toBe("sent");
  });
  it("says refused only for the extension's bad-origin and bad-page replies", async () => {
    for (const reason of ["bad-origin", "bad-page"]) {
      expect(await sendPairMessage(fakeChrome({ ok: false, reason } as unknown as Reply).chrome, EXTENSION_ID, BASE, TOKEN), reason).toBe("refused");
    }
  });
  it("says failed for any other ok: false reply (bad token, bad server, failed, no reason)", async () => {
    for (const reply of [{ ok: false, reason: "bad-token" }, { ok: false, reason: "bad-server" }, { ok: false, reason: "failed" }, { ok: false }]) {
      expect(await sendPairMessage(fakeChrome(reply as unknown as Reply).chrome, EXTENSION_ID, BASE, TOKEN), JSON.stringify(reply)).toBe("failed");
    }
  });
  it("says sent for too-fast: this page's earlier request is still waiting in the panel", async () => {
    expect(await sendPairMessage(fakeChrome({ ok: false, reason: "too-fast" } as unknown as Reply).chrome, EXTENSION_ID, BASE, TOKEN)).toBe("sent");
  });
  it("says no-answer when the extension stays silent, answers oddly or is not installed", async () => {
    expect(await sendPairMessage(fakeChrome({} as unknown as Reply).chrome, EXTENSION_ID, BASE, TOKEN)).toBe("no-answer");
    expect(await sendPairMessage(fakeChrome(undefined).chrome, EXTENSION_ID, BASE, TOKEN)).toBe("no-answer");
    expect(await sendPairMessage(fakeChrome(undefined, { message: "Could not establish connection." }).chrome, EXTENSION_ID, BASE, TOKEN)).toBe("no-answer");
    const throwing: PairChrome = { runtime: { sendMessage: () => { throw new Error("invalid id"); } } };
    expect(await sendPairMessage(throwing, EXTENSION_ID, BASE, TOKEN)).toBe("no-answer");
  });
  it("says no-chrome without the chrome messaging API", async () => {
    expect(await sendPairMessage(undefined, EXTENSION_ID, BASE, TOKEN)).toBe("no-chrome");
    expect(await sendPairMessage({} as PairChrome, EXTENSION_ID, BASE, TOKEN)).toBe("no-chrome");
    expect(await sendPairMessage({ runtime: {} } as PairChrome, EXTENSION_ID, BASE, TOKEN)).toBe("no-chrome");
  });
  it("the message carries base and token and nothing else", async () => {
    const { chrome, sendMessage } = fakeChrome({ ok: true });
    await sendPairMessage(chrome, EXTENSION_ID, BASE, TOKEN);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [id, message] = sendMessage.mock.calls[0];
    expect(id).toBe(EXTENSION_ID);
    expect(message).toEqual({ type: "pair", base: BASE, token: TOKEN });
    expect(Object.keys(message as object).sort()).toEqual(["base", "token", "type"]);
  });
});

describe("pair button", () => {
  it("shows the button and each outcome in words", () => {
    const html = (status: Parameters<typeof PairButtonView>[0]["status"]) => renderToStaticMarkup(<PairButtonView status={status} base={BASE} busy={false} onPair={noop} />);
    expect(html("refused")).toContain("The extension refused this page. Open it from the manager&#x27;s own address (http://127.0.0.1:4827/pair).");
    expect(html("failed")).toContain("The extension could not take the pairing. Try again.");
    expect(html("idle")).toContain("Pair the extension");
    expect(html("sent")).toContain("Sent. Open the extension panel and confirm the pairing.");
    expect(html("no-answer")).toContain("The extension did not answer. Is it installed and enabled?");
    expect(html("no-chrome")).toContain("Open this page in Chrome with the extension installed at http://127.0.0.1:4827/pair, or paste the values by hand.");
  });
  it("the rendered button never contains the token", () => {
    const card = renderToStaticMarkup(
      <PairCardView server={BASE} token={TOKEN} extensionId={EXTENSION_ID} revealed={false} copyStatus="idle" onToggle={noop} onCopy={noop} />,
    );
    expect(card).toContain("Pair the extension</button>");
    expect(card).not.toContain(TOKEN);
    const button = card.match(/<button[^>]*data-testid="pair-button"[^>]*>[^<]*<\/button>/)?.[0] ?? "";
    expect(button).not.toBe("");
    expect(button).not.toContain(TOKEN);
  });
  it("renders no button when there is no token yet", () => {
    const card = renderToStaticMarkup(
      <PairCardView server={BASE} token={null} extensionId={EXTENSION_ID} revealed={false} copyStatus="idle" onToggle={noop} onCopy={noop} />,
    );
    expect(card).not.toContain("pair-button");
  });
});
