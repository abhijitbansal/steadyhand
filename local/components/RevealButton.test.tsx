import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RevealView, revealFile as revealRequest } from "@local/components/RevealButton";
import { findOne } from "@local/components/tree-support";
import type { Post } from "@local/lib/find-client";

describe("RevealView", () => {
  it("renders a Show in Finder button", () => {
    const html = renderToStaticMarkup(<RevealView busy={false} error={null} onReveal={() => undefined} />);
    expect(html).toContain("Show in Finder");
    expect(html).not.toContain("disabled");
  });
  it("shows the server's error as an alert", () => {
    const html = renderToStaticMarkup(<RevealView busy={false} error="Show in Finder works on macOS only." onReveal={() => undefined} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Show in Finder works on macOS only.");
  });
  it("disables the button while a request is going", () => {
    expect(renderToStaticMarkup(<RevealView busy error={null} onReveal={() => undefined} />)).toContain("disabled");
  });
  it("the button calls onReveal", () => {
    const onReveal = vi.fn();
    const button = findOne(RevealView({ busy: false, error: null, onReveal }), (el) => el.type === "button");
    (button.props.onClick as () => void)();
    expect(onReveal).toHaveBeenCalledTimes(1);
  });
});

describe("revealFile request", () => {
  it("posts the job and name to /api/reveal with the csrf value, and returns null on success", async () => {
    const post = vi.fn<Post>(async () => ({ status: 200, body: { ok: true } }));
    expect(await revealRequest(post, "tok", "2026-10-12-acme", "Jordan-Example-Resume-Acme.pdf")).toBeNull();
    expect(post).toHaveBeenCalledWith("/api/reveal", "tok", { job: "2026-10-12-acme", name: "Jordan-Example-Resume-Acme.pdf" });
  });
  it("returns the server's error text on a failure", async () => {
    const post: Post = async () => ({ status: 501, body: { ok: false, error: "Show in Finder works on macOS only." } });
    expect(await revealRequest(post, "tok", "j", "n")).toBe("Show in Finder works on macOS only.");
  });
  it("says it did not go through when the request throws or the body has no error", async () => {
    expect(await revealRequest(async () => { throw new Error("x"); }, "tok", "j", "n")).toBe("That did not go through.");
    expect(await revealRequest(async () => ({ status: 500, body: {} }), "tok", "j", "n")).toBe("That did not go through.");
  });
});
