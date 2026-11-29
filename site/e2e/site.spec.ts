import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { contactLinks, whoFrom } from "../lib/contact";
import { COMPANY_TOKEN, FOCUSED_TOKEN, GENERAL_TOKEN, REVOKED_TOKEN, pdfKey } from "./keys";

const COMPANY = `/c/${COMPANY_TOKEN}`;
const GENERAL = `/c/${GENERAL_TOKEN}`;
const REVOKED = `/c/${REVOKED_TOKEN}`;
const FIXTURE_PDF = readFileSync(new URL("./fixtures/resume.pdf", import.meta.url));
// Whose pages these are, and the copy they carry: the same files the build read (`jf export` writes data/identity.json), so these tests
// hold for any owner and for the template's fictional content alike.
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const WHO = whoFrom(readJson("../data/identity.json"));
const LINKS = contactLinks(WHO);
const STORY = readJson("../content/story.json") as { headline: string };
const SCORE_TOTAL = String((readJson("../content/replay.json").steps as { key: string; total?: number }[]).find((s) => s.key === "score")!.total);
// The owner's city (the fact sheet's Identity line, `Name · City, ST · email`) never shows on a case page; a copy with no fact
// sheet yet checks the fixture's city.
const IDENTITY_CITY = (() => {
  try {
    const sheet = readFileSync(new URL("../../profile/fact-sheet.md", import.meta.url), "utf8");
    const line = sheet.split(/^## Identity\s*$/m)[1]?.trim().split("\n")[0] ?? "";
    return line.split("·")[1]?.split(",")[0]?.trim() || "Springfield";
  } catch {
    return "Springfield";
  }
})();
const BYPASSED = [/^\/c\//, /^\/_next\/static\//, /^\/favicon\.ico$/];
const PRIVACY = (h: Record<string, string>) => [h["x-robots-tag"], h["referrer-policy"], h["cache-control"]];

const DIAGRAM_TITLE = "How the job search system works";

// The timeline and the system sit in closed <details> rows at the end of the page: open one by its summary.
async function openRow(page: Page, row: "how" | "system-row") {
  await page.getByTestId(row).locator("summary").click();
  await expect(page.getByTestId(row)).toHaveAttribute("open", "");
}

async function expectDiagram(page: Page, token: string) {
  const frame = page.getByTestId("diagram");
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute("src", `/c/${token}/diagram`);
  await expect(frame).toHaveAttribute("title", DIAGRAM_TITLE);
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  // The accessible fallback: every stage once, in flow order.
  await expect(page.getByTestId("diagram-steps").locator("li")).toHaveCount(10);
  await expect(page.getByTestId("diagram-steps").locator("li").first()).toContainText("Job boards and alerts:");
}

function opens(event: "open" | "pdf"): number {
  const sql = `SELECT COUNT(*) AS n FROM opens WHERE event = '${event}'`;
  const out = execSync(`npx wrangler d1 execute jf-site --local --json --command "${sql}"`).toString();
  return JSON.parse(out)[0].results[0].n;
}

test("pdfKey matches the Python pdf_key for a known token", () => {
  expect(pdfKey(COMPANY_TOKEN)).toBe("e91d95419ed20927baae92a4424bb991c6d33a466d4272b0253595789f2ef09d");
});

test("company link renders the per-company layout with privacy headers", async ({ page }, info) => {
  const res = await page.goto(`${COMPANY}?preview=1`);
  expect(res?.status()).toBe(200);
  expect(res?.headers()["x-robots-tag"]).toContain("noindex");
  expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(res?.headers()["cache-control"]).toContain("no-store");
  await expect(page.getByTestId("bar")).toContainText("For E2E Co · Oct 2026");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("E2E Co");
  await expect(page.locator(".subtitle")).toHaveText("Director of Platform Engineering");
  await expect(page.getByTestId("intro")).toHaveText("E2E intro: why this matters for your team.");
  await expect(page.getByText("E2E why: the role is the external version of the team being built now.")).toBeVisible();
  await expect(page.getByTestId("highlights").locator("li")).toHaveCount(2);
  await expect(page.getByTestId("fit").locator("li")).toHaveCount(3);
  await expect(page.getByTestId("timeline").locator("li")).toHaveCount(5);
  await expect(page.getByTestId("timeline")).toContainText("2026-10-03");
  await expect(page.getByRole("tab", { name: "Resume" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "Cover letter" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Download resume (PDF)", exact: true })).toHaveAttribute("href", `${COMPANY}/resume.pdf`);
  await expect(page.getByTestId("system-row").locator("summary")).toHaveText("The system behind this application");
  await openRow(page, "system-row");
  await expectDiagram(page, COMPANY_TOKEN);
  await expect(page.getByTestId("system").locator(".numbers li")).toHaveCount(4);
  await expect(page.getByTestId("system").locator(".rules li")).toHaveCount(3);
  expect(LINKS.length).toBeGreaterThan(0);
  for (const link of LINKS) await expect(page.getByTestId("footer")).toContainText(link.label);
  await expect(page.getByText(IDENTITY_CITY)).toHaveCount(0);
  await page.getByRole("tab", { name: "Cover letter" }).click();
  await expect(page.getByText("Dear E2E Co team,")).toBeVisible();
  await expect(page.getByText("Built the team from zero to 27, then the org grew to 175+.")).toBeHidden();
  await page.screenshot({ path: `test-results/case-company-${info.project.name}.png`, fullPage: true });
});

test("general link renders the generic layout", async ({ page }, info) => {
  await page.goto(`${GENERAL}?preview=1`);
  await expect(page.getByTestId("bar")).toContainText("Case study · Oct 2026");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(WHO.displayName);
  await expect(page.locator(".subtitle")).toHaveText(STORY.headline);
  await expect(page.getByText("Looking for")).toHaveCount(0);
  await expect(page.getByTestId("intro")).toHaveCount(0);
  await expect(page.getByTestId("fit")).toHaveCount(0);
  await expect(page.getByTestId("replay").locator("li")).toHaveCount(5);
  await expect(page.getByTestId("replay")).not.toContainText(SCORE_TOTAL);
  await expect(page.getByTestId("replay").locator("li").first()).toContainText("Found on a public job board");
  await expect(page.getByTestId("replay").locator("li").last()).toContainText("Reviewed and submitted by a human");
  await expect(page.getByTestId("replay")).not.toContainText("(s)");
  await expect(page.getByRole("link", { name: "Download resume (PDF)", exact: true })).toHaveAttribute("href", `${GENERAL}/resume.pdf`);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.getByTestId("system-row").locator("summary")).toHaveText("The system");
  await openRow(page, "system-row");
  await expectDiagram(page, GENERAL_TOKEN);
  await page.screenshot({ path: `test-results/case-general-${info.project.name}.png`, fullPage: true });
});

test("case page requests only paths that Access bypasses", async ({ page }) => {
  test.setTimeout(60_000);
  const paths: string[] = [];
  const hosts = new Set<string>();
  page.on("request", (r) => {
    const url = new URL(r.url());
    hosts.add(url.host);
    if (url.host === "localhost:8787") paths.push(url.pathname);
  });
  await page.goto(`${COMPANY}?preview=1`);
  await page.waitForLoadState("load");
  await page.getByRole("tab", { name: "Cover letter" }).click();
  await page.getByRole("tab", { name: "Resume" }).click();
  const outside = paths.filter((p) => !BYPASSED.some((re) => re.test(p)));
  expect(outside).toEqual([]);
  // The diagram iframe sits in a closed row: nothing asks for it until the row is opened.
  expect(paths.filter((p) => p.endsWith("/diagram"))).toEqual([]);
  // next/font self-hosts the faces: no runtime request to Google, from any host.
  expect([...hosts].filter((h) => h.includes("googleapis") || h.includes("gstatic"))).toEqual([]);
});

test("no horizontal scroll at phone width", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "phone project only");
  for (const path of [COMPANY, GENERAL]) {
    await page.goto(`${path}?preview=1`);
    expect(page.viewportSize()!.width).toBe(390);
    await openRow(page, "system-row");
    await expect(page.getByTestId("diagram")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

for (const [name, path, token] of [["company", COMPANY, COMPANY_TOKEN], ["general", GENERAL, GENERAL_TOKEN]] as const) {
  test(`${name} page opens with a contact banner above the title`, async ({ page }) => {
    await page.goto(`${path}?preview=1`);
    const banner = page.getByTestId("contact");
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute("aria-label", `Contact ${WHO.displayName}`);
    expect(LINKS).toHaveLength(3); // the fixture owner sets a website, a LinkedIn address and an email
    for (const link of LINKS) await expect(banner.getByRole("link", { name: link.label, exact: true })).toHaveAttribute("href", link.href);
    const [bannerBox, titleBox] = await Promise.all([banner.boundingBox(), page.getByRole("heading", { level: 1 }).boundingBox()]);
    expect(bannerBox!.y).toBeLessThan(titleBox!.y);
  });

  test(`${name} diagram plays the system story and the example-run replay`, async ({ page }) => {
    await page.goto(`${path}?preview=1`);
    await openRow(page, "system-row");
    const frame = page.frameLocator("[data-testid=diagram]");
    await expect(frame.locator("h1")).toBeVisible();
    await expect(frame.getByRole("button", { name: "The system" })).toBeVisible();
    await expect(frame.getByRole("button", { name: "Example run" })).toBeVisible();
    await frame.getByRole("button", { name: "Example run" }).click();
    await expect(frame.getByText(/Found on a public job board/).first()).toBeVisible();
    await frame.getByRole("button", { name: "Next", exact: true }).click();
    await expect(frame.getByText(/Scored against the rubric: pursue/).first()).toBeVisible();
    await expect(frame.locator("body")).not.toContainText(new RegExp(`\\b${SCORE_TOTAL}\\b`));
    // The framed page is the diagram for this token only.
    expect(await page.getByTestId("diagram").getAttribute("src")).toBe(`/c/${token}/diagram`);
  });
}

test("the diagram route serves only to an active link, with privacy and frame headers", async ({ request }) => {
  const ok = await request.get(`${COMPANY}/diagram`);
  expect(ok.status()).toBe(200);
  expect(ok.headers()["content-type"]).toContain("text/html");
  expect(ok.headers()["content-security-policy"]).toContain("frame-ancestors 'self'");
  expect(ok.headers()["cache-control"]).toContain("no-store");
  expect(ok.headers()["x-robots-tag"]).toContain("noindex");
  for (const path of [`${REVOKED}/diagram`, "/c/unknownTokenunknownTok/diagram", "/c/short/diagram"]) {
    const res = await request.get(path);
    expect(res.status()).toBe(404);
    expect(await res.text()).toBe("Not found");
  }
});

test("a link that hides the system shows only why, fit and documents, and serves no diagram", async ({ page, request }) => {
  const res = await page.goto(`/c/${FOCUSED_TOKEN}?preview=1`);
  expect(res?.status()).toBe(200);
  await expect(page.getByTestId("intro")).toHaveText("A recruiter reached out to me about this role.");
  await expect(page.getByText("Focused why text.")).toBeVisible();
  await expect(page.getByTestId("fit").locator("li")).toHaveCount(1);
  await expect(page.getByTestId("documents")).toBeVisible();
  await expect(page.getByTestId("system")).toHaveCount(0);
  await expect(page.getByTestId("how")).toHaveCount(0);
  await expect(page.getByTestId("system-row")).toHaveCount(0);
  await expect(page.getByTestId("timeline")).toHaveCount(0);
  await expect(page.getByTestId("diagram")).toHaveCount(0);
  expect((await request.get(`/c/${FOCUSED_TOKEN}/diagram`)).status()).toBe(404);
});

test("the documents come before the closed system row, and documents start collapsed", async ({ page }) => {
  await page.goto(`${COMPANY}?preview=1`);
  const system = await page.getByTestId("system-row").boundingBox();
  const docs = await page.getByTestId("documents").boundingBox();
  expect(docs!.y).toBeLessThan(system!.y);
  const panel = page.locator("#panel-resume");
  await expect(panel).toHaveClass(/collapsed/);
  const toggle = page.getByRole("button", { name: "Show full resume" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(panel).not.toHaveClass(/collapsed/);
  await expect(page.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
});

test("theme follows the system, can be switched, and the choice is remembered", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`${COMPANY}?preview=1`);
  const paper = () => page.locator("main.case").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await paper()).toBe("rgb(12, 12, 12)");
  // The change runs inside a view transition, which applies it a frame after the click: poll, do not read once.
  await page.getByRole("radio", { name: "Light" }).click();
  await expect.poll(paper).toBe("rgb(255, 255, 255)");
  await page.reload();
  expect(await paper()).toBe("rgb(255, 255, 255)"); // the pre-paint script, before any React
  await page.getByRole("radio", { name: "Match system" }).click();
  await expect.poll(paper).toBe("rgb(12, 12, 12)");
});

test("the theme choice is applied before first paint: a saved Dark never shows Light first", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => localStorage.setItem("jf-theme", "dark"));
  await page.goto(`${COMPANY}?preview=1`, { waitUntil: "commit" });
  await page.waitForSelector("html[data-theme]");
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
  await expect.poll(() => page.locator("main.case").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(12, 12, 12)");
});

test("favicon.ico is served as an image on a bypassed path, and pages link to it", async ({ request, page }) => {
  const res = await request.get("/favicon.ico");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toMatch(/^image\//);
  await page.goto(`${COMPANY}?preview=1`);
  const hrefs = await page.locator('link[rel~="icon"]').evaluateAll((els) => els.map((el) => new URL((el as HTMLLinkElement).href).pathname));
  expect(hrefs.length).toBeGreaterThan(0);
  for (const href of hrefs) expect(BYPASSED.some((re) => re.test(href))).toBe(true);
  // Public pages link the favicon and nothing else: icon.svg and apple-icon.png live under /mc, behind Access.
  expect(hrefs).toEqual(["/favicon.ico"]);
  await page.goto("/no-such-page");
  const notFound = await page.locator('link[rel~="icon"], link[rel="apple-touch-icon"]').evaluateAll((els) => els.map((el) => new URL((el as HTMLLinkElement).href).pathname));
  expect(notFound).toEqual(["/favicon.ico"]);
});

test("unknown and revoked tokens are indistinguishable 404s; malformed is 404", async ({ request }) => {
  const bodies = [];
  const privacy = [];
  // The framework echoes the requested token in its route payload; mask it so only real differences remain.
  for (const token of ["unknownToken_cccccccccccc", REVOKED_TOKEN]) {
    const res = await request.get(`/c/${token}`);
    expect(res.status()).toBe(404);
    const h = res.headers();
    expect(h["x-robots-tag"]).toContain("noindex");
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["cache-control"]).toContain("no-store");
    privacy.push(PRIVACY(h));
    bodies.push((await res.text()).replaceAll(token, "TOKEN"));
  }
  expect(bodies[0]).toBe(bodies[1]);
  expect(privacy[0]).toEqual(privacy[1]);
  expect((await request.get("/c/short")).status()).toBe(404);
});

test("the PDF downloads byte for byte with the exact headers", async ({ request }) => {
  const res = await request.get(`${COMPANY}/resume.pdf?preview=1`);
  expect(res.status()).toBe(200);
  const h = res.headers();
  expect(h["content-type"]).toBe("application/pdf");
  expect(h["content-disposition"]).toBe(`attachment; filename="${WHO.fileStem}-Resume-E2E-Co-Director-of-Platform-Engineering.pdf"`);
  expect(h["cache-control"]).toBe("private, no-store");
  expect(h["x-robots-tag"]).toContain("noindex");
  expect(h["referrer-policy"]).toBe("no-referrer");
  expect(Buffer.from(await res.body())).toEqual(FIXTURE_PDF);
  const general = await request.get(`${GENERAL}/resume.pdf?preview=1`);
  expect(general.status()).toBe(200);
  expect(general.headers()["content-disposition"]).toBe(`attachment; filename="${WHO.fileStem}-Resume.pdf"`);
  // the seeded company link has no cover letter PDF: its cover route answers the same 404 as any unknown path
  expect((await request.get(`${COMPANY}/cover.pdf?preview=1`)).status()).toBe(404);
});

test("a revoked, unknown or malformed token gets the same PDF 404", async ({ request }) => {
  const seen = [];
  for (const path of [`${REVOKED}/resume.pdf`, "/c/unknownToken_cccccccccccc/resume.pdf", "/c/short/resume.pdf"]) {
    const res = await request.get(path);
    expect(res.status()).toBe(404);
    seen.push([...PRIVACY(res.headers()), await res.text()]);
  }
  expect(seen[0]).toEqual(seen[1]);
  expect(seen[1]).toEqual(seen[2]);
});

test("a visit logs one open, a download logs one pdf event; preview logs nothing", async ({ request }) => {
  const before = { open: opens("open"), pdf: opens("pdf") };
  await request.get(`${COMPANY}?preview=1`);
  await request.get(`${COMPANY}/resume.pdf?preview=1`);
  expect([opens("open"), opens("pdf")]).toEqual([before.open, before.pdf]);
  await request.get(COMPANY);
  await expect.poll(() => opens("open")).toBe(before.open + 1);
  expect(opens("pdf")).toBe(before.pdf);
  await request.get(`${COMPANY}/resume.pdf`);
  await expect.poll(() => opens("pdf")).toBe(before.pdf + 1);
  expect(opens("open")).toBe(before.open + 1);
  // A late write from a preview visit would show up here.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect([opens("open"), opens("pdf")]).toEqual([before.open + 1, before.pdf + 1]);
});

test.describe("dark scheme", () => {
  test.use({ colorScheme: "dark" });
  test("case study renders in dark mode", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "one dark capture is enough");
    await page.goto(`${COMPANY}?preview=1`);
    await expect(page.getByTestId("documents")).toBeVisible();
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector("main.case")!).backgroundColor);
    expect(bg).toBe("rgb(12, 12, 12)");
    // The canvas around the column must match the paper too, not the global dark body colour.
    const outside = await page.evaluate(() => [getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor]);
    expect(outside).toEqual(["rgb(12, 12, 12)", "rgb(12, 12, 12)"]);
    await page.screenshot({ path: "test-results/case-company-dark.png", fullPage: true });
  });
});

test("mission control without an Access JWT is 403", async ({ request }) => {
  expect((await request.get("/mc")).status()).toBe(403);
});

test("a forged email header does not open mission control", async ({ request }) => {
  const res = await request.get("/mc", { headers: { "cf-access-authenticated-user-email": "owner@example.com", "cf-access-jwt-assertion": "forged.jwt.value" } });
  expect(res.status()).toBe(403);
  expect(await res.text()).not.toContain("SENTINEL-OWNER-ONLY-7731");
});

// Review captures of the System section; opt-in so CI does not write outside test-results.
test.describe("diagram review captures", () => {
  test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to capture");
  for (const scheme of ["light", "dark"] as const) {
    test(`capture ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [name, path] of [["company", COMPANY], ["general", GENERAL]]) {
        await page.goto(`${path}?preview=1`);
        await openRow(page, "system-row");
        await page.waitForTimeout(4500);
        await page.getByTestId("system").screenshot({ path: `${process.env.SHOTS_DIR}/${name}-${info.project.name}-${scheme}.png` });
      }
    });
  }
});

// Review captures of the case page's theme toggle for the polish wave (W3); opt-in like the captures above.
test.describe("wave W3 captures", () => {
  test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to capture");
  for (const [name, width, height] of [["1280", 1280, 900], ["390", 390, 844]] as const) {
    test(`case page light and dark at ${name}`, async ({ page }, info) => {
      test.skip(info.project.name !== "desktop", "sizes are set here");
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto(`${COMPANY}?preview=1`);
      await openRow(page, "how");
      await expect(page.getByTestId("timeline")).toBeVisible();
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/case-${name}-light.png` });
      await page.getByRole("radio", { name: "Dark" }).click();
      await expect.poll(() => page.locator("main.case").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(12, 12, 12)");
      await page.waitForTimeout(500); // the reveal is 340 ms: shoot at rest
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/case-${name}-dark.png` });
    });
  }
});
