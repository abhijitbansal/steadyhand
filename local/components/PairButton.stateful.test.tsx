import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { PairButton } from "@local/components/PairButton";
import { EXTENSION_ID } from "@local/lib/extension-id";

// The shipped component with its state really running: React's hooks are swapped for the harness's (no DOM in these tests).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});

const BASE = "http://127.0.0.1:4827";
const TOKEN = "synthetic-pair-token-0123456789abcdef";

interface El { type: unknown; props: Record<string, unknown> & { children?: unknown } }
const isEl = (node: unknown): node is El => typeof node === "object" && node !== null && "type" in node && "props" in node;

/** Expands function components (PairButtonView is stateless) down to host elements. */
function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand);
  if (!isEl(node)) return node;
  if (typeof node.type === "function") return expand((node.type as (props: unknown) => unknown)(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props.children) } };
}
function find(node: unknown, test: (el: El) => boolean): El | null {
  if (Array.isArray(node)) {
    for (const child of node) { const hit = find(child, test); if (hit) return hit; }
    return null;
  }
  if (!isEl(node)) return null;
  return test(node) ? node : find(node.props.children, test);
}
const view = (output: unknown) => expand(output);
const button = (output: unknown) => find(view(output), (el) => el.type === "button")!;
const statusText = (output: unknown) => String(find(view(output), (el) => el.props["data-testid"] === "pair-send-status")!.props.children);

afterEach(() => { delete (globalThis as { chrome?: unknown }).chrome; });

describe("PairButton (stateful)", () => {
  it("click sends exactly { type, base, token }, is busy until the answer, then shows the status and frees the button", async () => {
    let answer: ((reply?: unknown) => void) | undefined;
    const sendMessage = vi.fn((_id: string, _message: unknown, callback: (reply?: unknown) => void) => { answer = callback; });
    (globalThis as { chrome?: unknown }).chrome = { runtime: { sendMessage } };
    const mounted = mount(PairButton, { base: BASE, token: TOKEN, extensionId: EXTENSION_ID });

    expect(button(mounted.output).props.disabled).toBe(false);
    expect(statusText(mounted.output)).toBe("");

    const done = (button(mounted.output).props.onClick as () => Promise<void>)();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [id, message] = sendMessage.mock.calls[0];
    expect(id).toBe(EXTENSION_ID);
    expect(message).toEqual({ type: "pair", base: BASE, token: TOKEN });
    expect(Object.keys(message as object).sort()).toEqual(["base", "token", "type"]);
    expect(button(mounted.output).props.disabled).toBe(true); // busy while it waits

    // a second press while busy sends nothing
    await (button(mounted.output).props.onClick as () => Promise<void>)();
    expect(sendMessage).toHaveBeenCalledTimes(1);

    answer!({ ok: true });
    await done;
    expect(statusText(mounted.output)).toBe("Sent. Open the extension panel and confirm the pairing.");
    expect(button(mounted.output).props.disabled).toBe(false); // busy reset
    expect(JSON.stringify(view(mounted.output))).not.toContain(TOKEN); // the token is in the closure only
  });

  it("shows the refusal and the generic failure in words, and frees the button each time", async () => {
    const replies: unknown[] = [{ ok: false, reason: "bad-page" }, { ok: false, reason: "failed" }, undefined];
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { sendMessage: (_id: string, _message: unknown, callback: (reply?: unknown) => void) => callback(replies.shift()) },
    };
    const mounted = mount(PairButton, { base: BASE, token: TOKEN, extensionId: EXTENSION_ID });
    await (button(mounted.output).props.onClick as () => Promise<void>)();
    expect(statusText(mounted.output)).toBe(`The extension refused this page. Open it from the manager's own address (${BASE}/pair).`);
    await (button(mounted.output).props.onClick as () => Promise<void>)();
    expect(statusText(mounted.output)).toBe("The extension could not take the pairing. Try again.");
    await (button(mounted.output).props.onClick as () => Promise<void>)();
    expect(statusText(mounted.output)).toBe("The extension did not answer. Is it installed and enabled?");
    expect(button(mounted.output).props.disabled).toBe(false);
  });

  it("without the chrome API says where to open the page, naming the address", async () => {
    const mounted = mount(PairButton, { base: BASE, token: TOKEN, extensionId: EXTENSION_ID });
    await (button(mounted.output).props.onClick as () => Promise<void>)();
    expect(statusText(mounted.output)).toBe(`Open this page in Chrome with the extension installed at ${BASE}/pair, or paste the values by hand.`);
  });
});
