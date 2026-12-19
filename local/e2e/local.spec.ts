import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, request as playwrightRequest, test, type Page } from "@playwright/test";
import { EMPTY_ORIGIN, EXAMPLE_SALARY, bareOrigin, emptyBareOrigin, EXT_ID, EXT_ORIGIN, JOBS, ORIGIN, REPO, RESUME_PDF, SCRATCH, UI_TOKEN, emptyWorkspace, pairTokenFile, workspace } from "./env";

const csrf = createHmac("sha256", UI_TOKEN).update("jf-csrf-v1").digest("hex");
const fileUrl = (job: string, name: string, base = "/api/file") => `${base}?job=${encodeURIComponent(job)}&name=${encodeURIComponent(name)}`;
const shot = (name: string) => path.join(SCRATCH, `local-${name}.png`);

/** The rarely used forms live in a collapsed More section (and the raw status form in a collapsed Advanced inside it). */
async function openMore(page: Page, advanced = false): Promise<void> {
  await page.locator('[data-testid="more-actions"] > summary').click();
  if (advanced) await page.locator('[data-testid="advanced-status"] > summary').click();
}

/** The Application link form sits behind "Change link" unless the job has no usable link; open it only when it is closed. */
async function openLinkForm(page: Page): Promise<void> {
  const details = page.locator("details.lm-change").filter({ hasText: "Change link" }); // the stage menu is a details.lm-change too
  if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
}

/** The one stage pill that carries aria-current (its text also holds the visually hidden "(current stage)"). */
const currentStage = (page: Page) => page.getByTestId("stage-control").locator('li[aria-current="step"]');

function jfValidate(): string {
  return execFileSync("uv", ["run", "jf", "--root", workspace(), "validate"], { cwd: REPO }).toString().trim(); // throws on a non-zero exit
}

test("dashboard lists applied cards first", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Mission control" })).toBeVisible();
  const cards = page.getByTestId("applied-cards");
  await expect(cards).toContainText("Brightline");
  await expect(cards).not.toContainText("Acme AI"); // tailored, not applied
  // The page reads top to bottom: what needs doing now, what is moving, what is waiting, then the long lists.
  const headings = await page.locator("main h2").allTextContents();
  const names = headings.map((h) => h.replace(/\d+$/, ""));
  expect(names.filter((n) => n !== "Past")).toEqual(["Needs action now", "In progress", "Applied", "Pipeline", "Dismissed and snoozed", "All jobs", "Status and data"]);
  await expect(page.getByTestId("kpis")).toBeVisible();
  await page.screenshot({ path: shot("home"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: shot("home-mobile"), fullPage: true });
});

test("one vocabulary on the dashboard: Pipeline and All jobs word a status the same way (stage, then status)", async ({ page }) => {
  await page.goto("/");
  const pipeline = page.getByTestId("pipeline");
  const chips = await pipeline.locator('.row .chip[data-tone="status"]').allTextContents(); // the found-via chip sits beside it
  expect(chips.length).toBeGreaterThan(0);
  for (const chip of chips) expect(chip, "a raw status such as 'scored' alone").toMatch(/^(Found|Pursuing|Applied|Interviewing|Closed)( · |$)/);
  expect(chips).toContain("Found · scored");
  const allJobs = page.getByTestId("all-jobs");
  await allJobs.locator("summary").first().click(); // the fold's own summary comes first; the rows' summaries follow
  const northwind = allJobs.locator("li", { hasText: "Northwind" }).locator(".chip").first();
  await expect(northwind).toHaveText("Found · scored");
});

test("the focus ring of a dashboard row sits inside the row, and the sticky header never covers a jump target", async ({ page }) => {
  await page.goto("/");
  const list = page.getByTestId("pipeline").locator("ul.rows");
  expect(await list.evaluate((ul) => getComputedStyle(ul).overflow)).toBe("visible"); // nothing clips the ring
  const link = list.locator("a.stretch").first();
  await link.focus();
  await page.keyboard.press("Tab"); // forwards once and back, so :focus-visible is the keyboard's
  await page.keyboard.press("Shift+Tab");
  const ring = await link.evaluate((a) => {
    const style = getComputedStyle(a, "::after");
    return { style: style.outlineStyle, offset: parseFloat(style.outlineOffset) };
  });
  expect(ring.style).toBe("solid");
  expect(ring.offset).toBeLessThan(0); // inset: drawn inside the row's own box
  // The header is sticky, so the page keeps scroll padding at least as tall as the header at both widths.
  for (const width of [1100, 390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const { padding, header } = await page.evaluate(() => ({
      padding: parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop),
      header: document.querySelector(".lm-nav")!.getBoundingClientRect().height,
    }));
    expect(padding, `scroll-padding-top at ${width}px`).toBeGreaterThanOrEqual(header);
  }
});

test("job page shows the record, messages and files, and screenshots", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.applied}`);
  await expect(page.getByRole("heading", { level: 1, name: "Brightline" })).toBeVisible();
  await expect(page.getByRole("link", { name: RESUME_PDF })).toBeVisible();
  await expect(page.getByText("Application submitted").first()).toBeVisible();
  await page.screenshot({ path: shot("job"), fullPage: true });
});

// Runs before the tests that change statuses: it needs the tailored example job to still be tailored.
test("headless runs: the routes need the UI gate, and an unavailable runner is explained, never started", async ({ page, request }) => {
  const body = { kind: "tailor", job: JOBS.scored };
  expect((await request.post("/api/run", { data: body, headers: { origin: ORIGIN } })).status()).toBe(403); // cookie alone is not enough
  expect((await request.post("/api/run", { data: body, headers: { origin: "https://evil.example", "x-jf-csrf": csrf } })).status()).toBe(403);
  const refused = await request.post("/api/run", { data: body, headers: { origin: ORIGIN, "x-jf-csrf": csrf } });
  expect(refused.status()).toBe(422); // nothing started: the example job has no jd.md, so the no-posting-text check refuses it first (it would also be refused later, since the example workspace has no git checkout)
  const status = (await (await request.get("/api/run/status")).json()) as { status: { state: string }; availability: { tailor: { available: boolean; reason: string } } };
  expect(status.status.state).toBe("idle");
  expect(status.availability.tailor.available).toBe(false);
  expect((await request.post("/api/link-check", { data: { job: JOBS.tailored }, headers: { origin: ORIGIN, "x-jf-csrf": csrf } })).status()).toBe(200);

  await page.goto(`/jobs/${JOBS.tailored}`);
  await expect(page.getByTestId("docs-section")).toBeVisible();
  await expect(page.getByTestId("docs-generate")).toHaveCount(0); // only a pursue job can be generated
  await page.screenshot({ path: shot("job-documents") });
});

test("Check email: the Messages section offers it with the confirmation text; an unavailable runner is explained and nothing starts", async ({ page, request }) => {
  const body = { kind: "check-email", job: JOBS.applied };
  expect((await request.post("/api/run", { data: body, headers: { origin: ORIGIN } })).status()).toBe(403); // cookie alone is not enough
  const refused = await request.post("/api/run", { data: body, headers: { origin: ORIGIN, "x-jf-csrf": csrf } });
  expect(refused.status()).toBe(422); // the example workspace is not a git checkout on a branch: nothing started
  expect((await (await request.get("/api/run/status")).json()).status.state).toBe("idle");

  await page.goto(`/jobs/${JOBS.applied}`);
  const section = page.getByTestId("check-email-section");
  await expect(section).toBeVisible();
  await expect(section.getByTestId("check-email-run")).toBeDisabled();
  await expect(section).toContainText("Claude reads your Gmail for messages about this company and files them here. It never sends anything. Uses your Claude usage.");
  await expect(section.getByTestId("check-email-unavailable")).toBeVisible();
  await expect(page.locator("h2", { hasText: "Messages" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await openMore(page);
  await expect(page.getByRole("form", { name: "Add a message by hand" })).toContainText("use Check email under Messages");
  await page.screenshot({ path: shot("job-check-email"), fullPage: true });
});

test("Move to Pursuing changes a scored job in one press and keeps jf validate green", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.scored}`);
  await expect(page.getByTestId("stage-status")).toContainText("scored");
  await expect(currentStage(page)).toHaveText(/^Found\b/);
  await expect(page.getByTestId("stage-note")).toHaveAttribute("maxlength", "300");
  await page.getByTestId("stage-note").fill("worth a tailored draft");
  await page.getByTestId("stage-next").click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved.");
  await expect(page.getByTestId("validate-warning")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".lm-facts div", { hasText: "Status" }).first()).toContainText("pursue");
  // The move is on the job's history, in the manager's words, with the comment.
  const moved = page.getByTestId("history").locator("li", { hasText: "worth a tailored draft" });
  await expect(moved).toHaveCount(1);
  await expect(moved).toContainText("Moved from");
  await expect(moved).toContainText("via manager");
  await expect(currentStage(page)).toHaveText(/^Pursuing\b/);
  const next = page.getByTestId("stage-next"); // pursuing: recorded from the panel after the applicant submits
  await expect(next).toBeDisabled();
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await expect(next).not.toHaveAttribute("disabled", /.*/); // focusable, so a keyboard user reaches the reason
  await expect(page.getByTestId("stage-reason")).toContainText("Record the application from the panel");
  const reasonId = await page.getByTestId("stage-reason").getAttribute("id");
  await expect(next).toHaveAttribute("aria-describedby", reasonId ?? "missing");
  await expect(page.getByTestId("stage-control").locator("li", { hasText: "Found" }).locator(".lm-sr")).toHaveText("(done)");
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("the raw status form is under More > Advanced, collapsed, and a refused move shows the error", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.scored}`);
  const before = (await page.locator(".lm-facts div", { hasText: "Status" }).first().innerText()).replace(/\s+/g, " "); // whatever the earlier tests left
  const advanced = page.getByRole("form", { name: "Set status by hand" });
  await expect(advanced).toBeHidden();
  await openMore(page, true);
  await expect(advanced).toBeVisible();
  await advanced.getByLabel("Status").selectOption("found"); // no status moves back to found
  await advanced.getByRole("button", { name: "Set status" }).click();
  await expect(page.getByTestId("action-outcome").getByRole("alert")).toBeVisible();
  await page.reload();
  await expect(page.locator(".lm-facts div", { hasText: "Status" }).first()).toContainText(before.replace(/^Status\s*/, ""));
});

test("a pursuing job's quiet Change stage menu offers only withdrawn, and the by-hand route says the application record is skipped", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.tailored}`);
  await page.getByTestId("stage-change").locator("summary").click();
  const options = page.getByRole("form", { name: "Change stage" }).locator("option");
  expect(await options.evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))).toEqual(["", "withdrawn"]); // not applied, not screen
  await openMore(page, true);
  const form = page.getByRole("form", { name: "Set status by hand" });
  await form.getByLabel("Status").selectOption("applied"); // allowed by the model, so Advanced still reaches it; nothing is submitted
  await expect(page.getByTestId("bypass-note")).toContainText("the application record is skipped");
  await expect(form.getByLabel("Status")).toHaveAttribute("aria-describedby", /.+/);
});

test("the mission-control list keeps the raw status and apply method behind a collapsed Advanced line", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("all-jobs").locator(":scope > summary").click();
  const job = page.getByTestId("all-jobs").locator("li", { hasText: "Acme" }).first();
  await job.locator("details.lm-row > summary").click();
  const advanced = job.locator('[data-testid="advanced-status"]');
  await expect(advanced).toBeVisible();
  await expect(job.getByRole("form", { name: "Set status by hand" })).toBeHidden();
  await advanced.locator("summary").click();
  const form = job.getByRole("form", { name: "Set status by hand" });
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Apply method")).toBeVisible();
  await expect(form.getByLabel("Status")).toBeVisible();
});

/** Today on this machine's calendar: the date the manager and `jf` stamp with. */
const todayIso = (offsetDays = 0): string => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Puts the job's reminder in the past through `jf`, as the tracker would hold an overdue follow-up. */
function makeOverdue(job: string): void {
  execFileSync("uv", ["run", "jf", "--root", workspace(), "update", job, "--next-action", "follow up by email", "--due", todayIso(-3)], { cwd: REPO });
}

test("Mark followed up moves the reminder a week and writes a history row", async ({ page }) => {
  makeOverdue(JOBS.applied);
  await page.goto(`/jobs/${JOBS.applied}`);
  await openMore(page);
  const form = page.getByRole("form", { name: "Follow-up reminder" });
  const rows = page.getByTestId("history").locator("li");
  const before = await rows.count();

  // A blank next date sends nothing and says why.
  await form.getByLabel("Next reminder after following up").fill("");
  await form.getByRole("button", { name: "Mark followed up" }).click();
  await expect(page.getByTestId("reminder-hint")).toContainText("Pick the date for the next reminder");
  await page.reload();
  await expect(rows).toHaveCount(before);
  await expect(page.locator(".lm-facts div", { hasText: "Reminder due" }).first()).toContainText(todayIso(-3));

  // The reminder text and Due are ignored by Mark followed up, so blank ones do not block it.
  await openMore(page);
  await form.getByLabel("Reminder", { exact: true }).fill("");
  await form.getByLabel("Due", { exact: true }).fill("");
  await form.getByLabel("How did you follow up?").fill("emailed the recruiter");
  await form.getByRole("button", { name: "Mark followed up" }).click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved.");
  await page.reload();
  await expect(page.locator(".lm-facts div", { hasText: "Reminder due" }).first()).toContainText(todayIso(7)); // today + 7 days
  const followed = page.getByTestId("history").locator("li", { hasText: "emailed the recruiter" });
  await expect(followed).toHaveCount(1);
  await expect(followed).toContainText("Followed up; next");
  await expect(rows).toHaveCount(before + 1);
  // The timeline's Follow-up step names that change.
  await expect(page.locator("body")).toContainText("last change: Followed up; next");
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("Dismiss on Needs action asks for a reason, clears the row and lists it under Dismissed and snoozed; Undo restores it", async ({ page }) => {
  makeOverdue(JOBS.applied);
  await page.goto("/");
  const needs = page.getByTestId("needs-action");
  const row = needs.locator("li", { hasText: "Brightline" });
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Dismiss", exact: true }).click();
  const form = row.getByRole("form", { name: "Dismiss this reminder" });
  // The reason is required: Save with it empty keeps the form open and the row in place.
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeVisible();
  await expect(row).toHaveCount(1);
  await form.getByLabel("Reason").fill("they asked me to wait");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(needs.locator("li", { hasText: "Brightline" })).toHaveCount(0);

  const fold = page.getByTestId("dismissed-list");
  await fold.locator("summary").click();
  const entry = fold.locator("li", { hasText: "Brightline" });
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText("dismissed");
  await expect(entry).toContainText("they asked me to wait");
  await entry.getByRole("button", { name: /^Undo dismissal of Brightline/ }).click();
  await expect(needs.locator("li", { hasText: "Brightline" })).toHaveCount(1);
  await expect(fold.locator("li", { hasText: "Brightline" })).toContainText("undone");
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("a snooze from Needs action with a quick pick moves the reminder and can be undone from the job page", async ({ page }) => {
  makeOverdue(JOBS.applied);
  await page.goto("/");
  const needs = page.getByTestId("needs-action");
  const row = needs.locator("li", { hasText: "Brightline" });
  await row.getByRole("button", { name: "Dismiss", exact: true }).click();
  const form = row.getByRole("form", { name: "Dismiss this reminder" });
  await form.getByLabel("Reason").fill("waiting for the panel");
  await form.getByRole("button", { name: "+1 week" }).click();
  await expect(form.getByLabel("Snooze until")).toHaveValue(todayIso(7));
  await form.getByRole("button", { name: "Save" }).click();
  await expect(needs.locator("li", { hasText: "Brightline" })).toHaveCount(0);
  await page.goto(`/jobs/${JOBS.applied}`);
  const snoozed = page.getByTestId("history").locator("li[data-kind='snoozed']").first();
  await expect(snoozed).toContainText("Snoozed to");
  await expect(snoozed).toContainText("waiting for the panel");
  await snoozed.getByRole("button", { name: /^Undo snooze/ }).click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved.");
  await page.reload();
  await expect(page.getByTestId("history").locator("li[data-kind='snoozed']").first()).toContainText("(undone)");
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("adding a message by hand shows it and long text does not overflow the page", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.tailored}`);
  await openMore(page);
  const form = page.getByRole("form", { name: "Add a message by hand" });
  const longWord = "x".repeat(280);
  await form.getByLabel("With").fill("Sam Recruiter");
  await form.getByLabel("Subject").fill(longWord);
  await form.getByLabel("Message").fill(`${"y".repeat(4000)}\nsecond line`);
  await form.getByRole("button", { name: "Add message" }).click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved.");
  await page.reload();
  await expect(page.getByText("second line")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("file route serves the resume PDF and 404s for traversal", async ({ request }) => {
  const ok = await request.get(fileUrl(JOBS.applied, RESUME_PDF));
  expect(ok.status()).toBe(200);
  expect(ok.headers()["content-type"]).toBe("application/pdf");
  expect(ok.headers()["content-disposition"]).toMatch(/^inline/);
  expect(ok.headers()["x-content-type-options"]).toBe("nosniff");
  expect((await ok.body()).subarray(0, 4).toString()).toBe("%PDF");

  const html = await request.get(fileUrl(JOBS.applied, "resume.html"));
  expect(html.status()).toBe(200);
  expect(html.headers()["content-type"]).toMatch(/^text\/plain/);

  const bad = [
    fileUrl(JOBS.applied, "../job.md"),
    fileUrl(JOBS.applied, "../../jobs/" + JOBS.tailored + "/job.md"),
    fileUrl(JOBS.applied, "job.md"), // exists on disk but is not a listed material
    fileUrl("..", "job.md"),
    fileUrl("../../../etc", "passwd"),
    `/api/file?job=${JOBS.applied}&name=..%2F..%2Fjob.md`,
    `/api/file?job=${JOBS.applied}`,
    "/api/file",
  ];
  for (const url of bad) expect((await request.get(url)).status(), url).toBe(404);
});

test("api without token is 403", async () => {
  const bare = await playwrightRequest.newContext({ baseURL: ORIGIN, storageState: { cookies: [], origins: [] } });
  try {
    expect((await bare.get(fileUrl(JOBS.applied, RESUME_PDF))).status()).toBe(403);
    expect((await bare.get("/")).status()).toBe(403);
    expect((await bare.get(`/jobs/${JOBS.applied}`)).status()).toBe(403);
    const post = await bare.post("/api/action", { data: { action: "set-status", job: JOBS.scored, status: "skip" }, headers: { origin: ORIGIN } });
    expect(post.status()).toBe(403);
    expect((await bare.get("/?t=wrong-token-wrong-token-wrong")).status()).toBe(403);
  } finally {
    await bare.dispose();
  }
});

test("csrf: cookie alone, a wrong value or a foreign origin cannot write; the derived value can", async ({ request }) => {
  const body = { action: "no-such-action", job: JOBS.scored };
  const post = (headers: Record<string, string>) => request.post("/api/action", { data: body, headers });
  expect((await post({ origin: ORIGIN })).status()).toBe(403); // cookie only
  expect((await post({ origin: ORIGIN, "x-jf-csrf": "0".repeat(64) })).status()).toBe(403);
  expect((await post({ origin: ORIGIN, "x-jf-csrf": UI_TOKEN })).status()).toBe(403); // the raw token is not the csrf value
  expect((await post({ origin: "https://evil.example", "x-jf-csrf": csrf })).status()).toBe(403);
  expect((await post({ "x-jf-csrf": csrf })).status()).toBe(403); // no Origin
  const authorized = await post({ origin: ORIGIN, "x-jf-csrf": csrf });
  expect(authorized.status()).toBe(400); // past auth, rejected as an unknown action: nothing was written
  expect(await authorized.json()).toEqual({ ok: false, error: "unknown action" });
  const wrongJob = await request.post("/api/action", { data: { action: "set-status", job: "2026-10-08-brightline", status: "pursue" }, headers: { origin: ORIGIN, "x-jf-csrf": csrf } });
  expect(wrongJob.status()).toBe(400); // a prefix of a real job id must not resolve to it
});

test("framing and hardening headers are on pages, errors and files", async ({ request }) => {
  const bare = await playwrightRequest.newContext({ baseURL: ORIGIN, storageState: { cookies: [], origins: [] } });
  try {
    const responses = [
      await request.get("/"), await request.get("/bank"), await request.get(`/jobs/${JOBS.applied}`),
      await request.get("/jobs/2026-01-01-does-not-exist"), await request.get(fileUrl(JOBS.applied, RESUME_PDF)),
      await request.get("/api/health"), await bare.get("/"), await bare.get("/api/file"),
    ];
    for (const res of responses) {
      const h = res.headers();
      expect(h["x-frame-options"], res.url()).toBe("DENY");
      expect(h["content-security-policy"], res.url()).toContain("frame-ancestors 'none'");
      expect(h["x-content-type-options"], res.url()).toBe("nosniff");
      expect(h["referrer-policy"], res.url()).toBe("no-referrer");
    }
  } finally {
    await bare.dispose();
  }
});

test("the raw ui token never appears in page HTML, and no page shows an answer-bank value", async ({ request }) => {
  const pages = ["/", `/jobs/${JOBS.applied}`, `/jobs/${JOBS.tailored}`, `/jobs/${JOBS.scored}`, "/queue", "/contacts", "/bank"];
  for (const url of pages) {
    const res = await request.get(url);
    expect(res.status(), url).toBe(200);
    const html = await res.text();
    expect(html, url).not.toContain(UI_TOKEN);
    expect(html, url).not.toContain(encodeURIComponent(UI_TOKEN));
    expect(html, url).not.toContain(EXAMPLE_SALARY);
    expect(html, url).not.toContain("salary-expectation-value");
  }
  // The csrf value is the one thing a writing page carries.
  expect(await (await request.get(`/jobs/${JOBS.scored}`)).text()).toContain(csrf);
});

const pairingToken = () => readFileSync(pairTokenFile(), "utf8").trim();

test("the pairing token appears on the /pair page only, never in another page, the health route or local-data", async ({ request }) => {
  const token = pairingToken();
  const others = ["/", `/jobs/${JOBS.applied}`, `/jobs/${JOBS.tailored}`, `/jobs/${JOBS.scored}`, "/queue", "/contacts", "/bank", "/jobs/2026-01-01-does-not-exist", "/api/health"];
  for (const url of others) {
    const res = await request.get(url);
    const body = await res.text();
    expect(body, url).not.toContain(token);
    expect(body, url).not.toContain(encodeURIComponent(token));
  }
  const localData = execFileSync("uv", ["run", "jf", "--root", workspace(), "local-data"], { cwd: REPO }).toString();
  expect(localData).not.toContain(token);
  const pair = await request.get("/pair");
  expect(pair.status()).toBe(200);
  expect(pair.headers()["cache-control"]).toContain("no-store");
  expect(await pair.text()).not.toContain(UI_TOKEN); // the card carries the pairing token, never the ui token
});

test("pair card shows the server URL, masks the token until Show, and copies it", async ({ page, context }) => {
  const token = pairingToken();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
  await page.goto("/");
  await page.getByRole("navigation", { name: "Local manager" }).getByRole("link", { name: "Pair" }).click();
  await expect(page.getByTestId("pair-server")).toHaveText(ORIGIN);
  const value = page.getByTestId("pair-token-value");
  await expect(value).not.toHaveText(token);
  expect(await page.locator("body").innerText()).not.toContain(token);
  await page.getByRole("button", { name: "Show" }).click();
  await expect(value).toHaveText(token);
  await page.getByRole("button", { name: "Hide" }).click();
  await expect(value).not.toHaveText(token);
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByTestId("pair-copy-status")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);
  await page.screenshot({ path: shot("pair"), fullPage: true });
});

test("the Pair the extension button says where to open the page when Chrome has no extension channel, and the token stays out of the page", async ({ page }) => {
  const token = pairingToken();
  const dir = path.join(SCRATCH, "wave-screens");
  mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/pair");
  const pairButton = page.getByTestId("pair-button");
  await expect(pairButton).toHaveText("Pair the extension");
  await pairButton.click(); // the test browser has no chrome.runtime to reach an extension through
  await expect(page.getByTestId("pair-send-status")).toHaveText(`Open this page in Chrome with the extension installed at ${ORIGIN}/pair, or paste the values by hand.`);
  // the page payload carries the token by design (the same session can press Show); what is shown and the button's markup never do
  expect(await page.locator("body").innerText()).not.toContain(token);
  expect(await page.locator(".lm-pair-send").evaluate((el) => el.outerHTML)).not.toContain(token);
  await page.screenshot({ path: path.join(dir, "pair-light.png"), fullPage: true });
});

test("pair page needs the ui session", async () => {
  const bare = await playwrightRequest.newContext({ baseURL: ORIGIN, storageState: { cookies: [], origins: [] } });
  try {
    expect((await bare.get("/pair")).status()).toBe(403);
  } finally {
    await bare.dispose();
  }
});

test("bank page lists key, question, policy and comp badge, and no value until Show", async ({ page }) => {
  await page.goto("/bank");
  const row = page.getByRole("row", { name: /salary-expectation/ });
  await expect(row).toContainText("Salary expectations");
  await expect(row).toContainText("always-ask");
  await expect(row.locator(".badge")).toHaveText("comp");
  await expect(page.getByRole("columnheader")).toHaveText(["Key", "Question", "Policy", "Comp", "Value stored", "Actions"]);
  await expect(page.locator("body")).not.toContainText(EXAMPLE_SALARY);
  await expect(page.locator("body")).not.toContainText(EXAMPLE_NAME);
});

/** The example bank's fictional name answer: a non-comp entry the tests may Show. */
const EXAMPLE_NAME = "Jordan Example";
const SEARCH = "Search keys, questions and labels";

test("bank page shows one value on Show and edits it", async ({ page }) => {
  const bankFile = path.join(workspace(), "profile", "answer-bank.yaml");
  const before = readFileSync(bankFile, "utf8");
  await page.goto("/bank");
  const search = page.getByLabel(SEARCH);
  // Search is client-side over key, question and labels.
  await search.fill("mobile"); // a label of the phone entry
  await expect(page.getByRole("row", { name: /phone/ })).toHaveCount(1);
  await expect(page.getByRole("row", { name: /full-name/ })).toHaveCount(0);
  await search.fill("zzz-no-such");
  await expect(page.getByText("No entry matches that search.")).toBeVisible();
  await search.fill("");

  // Show: one value, in an output, until Hide; nothing in the URL or browser storage.
  const nameRow = page.getByRole("row", { name: /full-name/ });
  await nameRow.getByRole("button", { name: "Show full-name" }).click();
  await expect(nameRow.locator("output")).toHaveText(EXAMPLE_NAME);
  expect(page.url()).not.toContain("Jordan");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("Jordan");
  await nameRow.getByRole("button", { name: "Hide full-name" }).click();
  await expect(nameRow.locator("output")).toHaveText(""); // the status region stays, empty
  await expect(page.locator("body")).not.toContainText(EXAMPLE_NAME);

  // Add an entry of our own (the shared example bank stays as it was), edit its value after Show, then remove it.
  await page.getByRole("button", { name: "Add an answer" }).click();
  const add = page.getByRole("form", { name: "Add an answer" });
  await add.getByLabel("Key").fill("e2e-pronouns");
  await add.getByLabel("Question").fill("Pronouns (e2e)");
  await add.getByLabel("Value (optional)").fill("they/them (e2e)");
  await add.getByLabel("Policy").selectOption("fill");
  await add.getByLabel("Label texts, one per line").fill("Pronouns e2e\nPreferred pronouns e2e");
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved.");
  const row = page.getByRole("row", { name: /e2e-pronouns/ });
  await expect(row).toHaveCount(1);

  await row.getByRole("button", { name: "Edit e2e-pronouns" }).click();
  const edit = page.getByRole("form", { name: "Edit e2e-pronouns" });
  await expect(edit.getByLabel("Value")).toBeDisabled();
  await expect(edit.getByLabel("Value")).toHaveValue("");
  await row.getByRole("button", { name: "Show e2e-pronouns" }).click();
  await expect(edit.getByLabel("Value")).toBeEnabled();
  await expect(edit.getByLabel("Value")).toHaveValue("they/them (e2e)");
  await edit.getByLabel("Value").fill("she/her (e2e)");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved.");
  await expect(edit).toHaveCount(0);
  await expect(row.locator("output")).toHaveText(""); // a save hides every shown value
  await row.getByRole("button", { name: "Show e2e-pronouns" }).click();
  await expect(row.locator("output")).toHaveText("she/her (e2e)");
  expect(readFileSync(bankFile, "utf8")).toContain("she/her (e2e)");

  await row.getByRole("button", { name: "Remove e2e-pronouns" }).click();
  await expect(page.getByText("Remove e2e-pronouns from the answer bank? The rendered answers file is updated too.")).toBeVisible();
  await page.getByRole("button", { name: "Confirm remove" }).click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved.");
  await expect(page.getByRole("row", { name: /e2e-pronouns/ })).toHaveCount(0);
  expect(readFileSync(bankFile, "utf8")).toBe(before); // add then remove leaves the file as it was
  execFileSync("uv", ["run", "jf", "--root", workspace(), "bank", "check"], { cwd: REPO }); // the rendered answers file agrees
  jfValidate();
});

test("the comp entry has no Show button and the value route answers 403", async ({ page, request }) => {
  await page.goto("/bank");
  const row = page.getByRole("row", { name: /salary-expectation/ });
  await expect(row.getByRole("button")).toHaveCount(0); // no Show, Edit or Remove
  await expect(row).toContainText("profile/answer-bank.yaml");
  const clean = async () => expect(await page.content()).not.toContain(EXAMPLE_SALARY);
  await clean();
  // Click through everything else on the page; the figure is in the HTML after every step.
  await page.getByLabel(SEARCH).fill("salary");
  await clean();
  await page.getByLabel(SEARCH).fill("");
  await page.getByRole("row", { name: /full-name/ }).getByRole("button", { name: "Show full-name" }).click();
  await expect(page.getByRole("row", { name: /full-name/ }).locator("output")).toHaveText(EXAMPLE_NAME);
  await clean();
  await page.getByRole("row", { name: /full-name/ }).getByRole("button", { name: "Edit full-name" }).click();
  await clean();
  await page.getByRole("button", { name: "Add an answer" }).click();
  await clean();

  const headers = { origin: ORIGIN, "x-jf-csrf": csrf };
  const shown = await request.post("/api/bank/value", { data: { key: "salary-expectation" }, headers });
  expect(shown.status()).toBe(403);
  expect(shown.headers()["cache-control"]).toContain("no-store");
  expect(await shown.text()).not.toContain(EXAMPLE_SALARY);
  for (const data of [{ action: "set", key: "salary-expectation", value: "1" }, { action: "remove", key: "salary-expectation" }]) {
    const res = await request.post("/api/bank/action", { data, headers });
    expect(res.status()).toBe(403);
    expect(await res.text()).not.toContain(EXAMPLE_SALARY);
  }
  expect((await request.get("/api/bank/value")).status()).not.toBe(200); // POST only
});

const ACME_APPLY_URL = "https://jobs.example.com/acme/1/apply";

/** Binds the Acme job's application link through the job page's form (the same validated action a person uses). */
async function bindAcmeLink(page: Page): Promise<void> {
  await page.goto(`/jobs/${JOBS.tailored}`);
  await openLinkForm(page);
  const link = page.getByRole("form", { name: "Application link" });
  await link.getByLabel("Application link").fill(ACME_APPLY_URL);
  await link.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved.");
}

test("queue links to the application: the company-site posting until a link is bound, then the bound link", async ({ page }) => {
  await page.goto("/queue");
  const acme = page.locator("li", { hasText: "Acme AI" });
  // The example job's posting is on the company's own site, so it is the link until one is saved ("Needs an application link" is for LinkedIn-only jobs).
  await expect(acme.getByRole("link", { name: "Open application" })).toHaveAttribute("href", "https://jobs.example.com/acme/1");
  await expect(acme).not.toContainText("Needs an application link");
  await bindAcmeLink(page);
  await page.goto("/queue");
  await expect(acme.getByRole("link", { name: "Open application" })).toHaveAttribute("href", ACME_APPLY_URL);
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("a queue card is one big click target: a click anywhere on it opens the job, the keyboard works, and Open application stays its own link", async ({ page, context }) => {
  await page.goto("/queue");
  const cards = page.getByTestId("queue-card");
  await bindAcmeLink(page); // setup: Open application only exists once a link is bound, so bind it here instead of hoping an earlier test did
  await page.goto("/queue");
  expect(await cards.count()).toBeGreaterThan(0);
  for (const card of await cards.all()) expect(await card.locator("a.stretch").count()).toBe(1); // one stretched link per card
  // A click on empty space inside the card (top right, nowhere near the company name) follows the card's link.
  const acme = cards.filter({ hasText: "Acme AI" });
  const box = (await acme.boundingBox())!;
  await acme.click({ position: { x: box.width - 12, y: 10 } });
  await expect(page).toHaveURL(new RegExp(`/jobs/${JOBS.tailored}$`));
  // Keyboard: Tab reaches the stretched link, it shows a focus ring on the card, and Enter opens the job.
  await page.goto("/queue");
  const link = cards.filter({ hasText: "Acme AI" }).locator("a.stretch");
  await link.focus();
  await page.keyboard.press("Tab"); // forwards once and back, so :focus-visible is the keyboard's
  await page.keyboard.press("Shift+Tab");
  expect(await link.evaluate((a) => getComputedStyle(a, "::after").outlineStyle)).toBe("solid");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/jobs/${JOBS.tailored}$`));
  // The inner link is its own target: it opens the application in a new tab and leaves the queue where it is.
  await page.goto("/queue");
  const open = cards.filter({ hasText: "Acme AI" }).getByRole("link", { name: "Open application" });
  await expect(open).toHaveCount(1);
  await expect(open).toHaveAttribute("href", ACME_APPLY_URL);
  await expect(open).toHaveAttribute("target", "_blank");
  const popup = context.waitForEvent("page");
  await open.click();
  await (await popup).close(); // the external site is not reachable from the test; a new tab opening is the point
  await expect(page).toHaveURL(/\/queue$/);
});

test("the header has one simple nav with a Pair link, marks the current page, and never carries the pairing token", async ({ page }) => {
  const token = pairingToken();
  for (const url of ["/", "/queue", "/contacts", "/bank", "/pair", `/jobs/${JOBS.applied}`]) {
    await page.goto(url);
    const nav = page.getByRole("navigation", { name: "Local manager" });
    await expect(nav.getByRole("link")).toHaveText(["Dashboard", "Queue", "Find jobs", "Contacts", "Answer bank", "Doctor", "Pair"]);
    await expect(nav.getByRole("link", { name: "Pair" })).toHaveAttribute("href", "/pair");
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    expect(await page.locator("header.lm-nav").innerHTML()).not.toContain(token);
    expect(await page.locator("header.lm-nav").innerText()).not.toMatch(/token/i);
    await expect(page.getByTestId("pair-card")).toHaveCount(url === "/pair" ? 1 : 0);
  }
});

test("All jobs and Past start closed; opening All jobs shows the rows and a filter that narrows them", async ({ page }) => {
  await page.goto("/");
  const all = page.getByTestId("all-jobs");
  await expect(all).not.toHaveAttribute("open", "");
  await expect(all.locator(":scope > summary")).toContainText("All jobs");
  await expect(all.locator(":scope > summary .hint")).toBeVisible();
  await expect(all.locator(".rows")).toBeHidden();
  await all.locator(":scope > summary").click();
  await expect(all.locator(".rows li").first()).toBeVisible();
  const total = await all.locator(".rows > li").count();
  expect(total).toBeGreaterThan(1);
  await all.getByRole("searchbox", { name: "Filter all jobs" }).fill("acme");
  await expect(all.locator(".rows > li")).toHaveCount(1);
  await expect(all.getByRole("status")).toHaveText("Showing all 1.");
  await all.getByRole("searchbox", { name: "Filter all jobs" }).fill("no such company");
  await expect(all.locator(".rows > li")).toHaveCount(0);
  await expect(all.getByRole("status")).toHaveText("No jobs match.");
});

test("the timeline on a real applied job shows the steps, counts and dates, and no answer value", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.applied}`);
  const timeline = page.getByTestId("timeline");
  await expect(timeline).toBeVisible();
  const order = await timeline.locator("li h3").allTextContents();
  expect(order.map((t) => t.replace(/\s+(Done|Current|Not yet|Skipped)$/, ""))).toEqual(["Reviewed", "Documents generated", "Form filled", "Submitted", "Responses", "Follow-up"]);
  await expect(timeline.locator('[data-step="reviewed"]')).toHaveAttribute("data-state", "done");
  await expect(timeline.locator('[data-step="documents"]')).toHaveAttribute("data-state", "done");
  await expect(timeline.locator('[data-step="documents"]')).toContainText("(approx.)");
  await expect(timeline.locator('[data-step="form"]')).toContainText("answers recorded");
  await expect(timeline.locator('[data-step="submitted"]')).toContainText("Applied by");
  await expect(timeline.locator('li[aria-current="step"]')).toHaveCount(1);
  await expect(currentStage(page)).toHaveText(/^Applied\b/);
  await expect(page.getByTestId("stage-next")).toHaveText("Move to Interviewing");
  await expect(page.getByTestId("stage-next")).toBeEnabled();
  const text = await timeline.innerText();
  for (const secret of [...FIELD_VALUES, EXAMPLE_SALARY, "Full name", "Salary"]) expect(text, secret).not.toContain(secret);
  await page.screenshot({ path: shot("job-timeline"), fullPage: true });
});

test("the Documents buttons live inside the timeline's Documents step", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.tailored}`);
  const documents = page.locator('[data-testid="timeline"] [data-step="documents"]');
  await expect(documents.getByTestId("docs-section")).toBeVisible();
  await expect(page.getByTestId("docs-section")).toHaveCount(1);
  await expect(documents).toHaveAttribute("data-state", "done");
  await expect(currentStage(page)).toHaveText(/^Pursuing\b/);
  await expect(page.getByTestId("stage-next")).toBeDisabled();
});

test("the Change stage menu is collapsed and the job list shows the stage, not just the status", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.applied}`);
  await expect(page.getByTestId("stage-change")).not.toHaveAttribute("open", "");
  await page.getByTestId("stage-change").locator("summary").click();
  await expect(page.getByRole("form", { name: "Change stage" }).locator("optgroup")).not.toHaveCount(0);
  await page.goto("/");
  await page.getByTestId("all-jobs").locator(":scope > summary").click();
  await expect(page.getByTestId("all-jobs")).toContainText("Pursuing · tailored");
  await page.goto("/queue");
  await expect(page.locator(".lm-queue")).toContainText("Pursuing");
});

test("an unknown job is a 404 page, not an error", async ({ page }) => {
  const res = await page.goto("/jobs/2026-01-01-does-not-exist");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
});

test("empty tracker renders Nothing applied yet", async ({ browser }) => {
  // The empty workspace has its own server; the cookie handoff gives this context its session.
  const context = await browser.newContext({ storageState: undefined });
  const page = await context.newPage();
  await page.goto(`${EMPTY_ORIGIN}/?t=${encodeURIComponent(UI_TOKEN)}`);
  await expect(page.getByText("Nothing applied yet.")).toBeVisible();
  await expect(page.getByText("No jobs in the tracker yet.")).toBeVisible();
  await page.screenshot({ path: shot("empty"), fullPage: true });
  for (const [url, text] of [["/queue", "Nothing is waiting"], ["/contacts", "No contacts."], ["/bank", "answer bank"]] as const) {
    await page.goto(`${EMPTY_ORIGIN}${url}`);
    await expect(page.locator("main")).toContainText(new RegExp(text, "i"));
  }
  await context.close();
});

// Sentinels from the example workspace: owner text and form answers that only the page for that job may show.
const ACME_BODY = "Can we talk on Thursday?";
const BRIGHTLINE_BODY = "Requisition: 7";
const FIELD_VALUES = ["jordan@example.com", "555-0100"];

test("fields.yaml is not a servable file and its salary value is in no response", async ({ request }) => {
  const raw = await request.get(fileUrl(JOBS.tailored, "fields.yaml"));
  expect(raw.status()).toBe(404);
  expect((await request.get(fileUrl(JOBS.applied, "fields.yaml"))).status()).toBe(404);
  // Every page, and every file the job page links, is free of the value.
  const page = await (await request.get(`/jobs/${JOBS.tailored}`)).text();
  const names = [...page.matchAll(/\/api\/file\?job=[^"&]+&amp;name=([^"]+)"/g)].map((m) => decodeURIComponent(m[1]));
  expect(names.length).toBeGreaterThan(0);
  expect(names).not.toContain("fields.yaml");
  for (const name of names) expect(await (await request.get(fileUrl(JOBS.tailored, name))).text(), name).not.toContain(EXAMPLE_SALARY);
  expect(page).not.toContain(EXAMPLE_SALARY);
  expect(page).toContain("[withheld]"); // the row is listed, value masked
});

test("the page payload carries only that page's job data (no message bodies or field values in client props)", async ({ request }) => {
  const home = await (await request.get("/")).text();
  for (const secret of [ACME_BODY, BRIGHTLINE_BODY, ...FIELD_VALUES]) expect(home, `/ leaks ${secret}`).not.toContain(secret);
  const brightline = await (await request.get(`/jobs/${JOBS.applied}`)).text();
  expect(brightline).toContain(BRIGHTLINE_BODY); // its own data is rendered
  expect(brightline).not.toContain(ACME_BODY); // another job's is not
  const acme = await (await request.get(`/jobs/${JOBS.tailored}`)).text();
  expect(acme).not.toContain(BRIGHTLINE_BODY);
});

test("action forms have visible headings, and the old confusing names are gone", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.scored}`);
  // The Application section's one form is named by its section and its field label, not by a repeated inner heading.
  await expect(page.getByRole("heading", { level: 2, name: "Application", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Application link" })).toHaveCount(0);
  await openLinkForm(page);
  await expect(page.getByRole("form", { name: "Application link" })).toBeVisible();
  // The More forms sit under their own h2, not under "Messages".
  await expect(page.getByRole("heading", { level: 2, name: "Other actions" })).toBeVisible();
  const levels = await page.locator("main h2, main h3").evaluateAll((all) => all.map((h) => `${h.tagName}:${(h.textContent ?? "").trim()}`));
  expect(levels.indexOf("H2:Other actions")).toBeGreaterThan(levels.indexOf("H2:Messages"));
  await openMore(page, true);
  const after = await page.locator("main h2, main h3").evaluateAll((all) => all.map((h) => `${h.tagName}:${(h.textContent ?? "").trim()}`));
  const other = after.indexOf("H2:Other actions");
  expect(after.slice(other + 1, other + 5)).toEqual(["H3:Follow-up reminder", "H3:Set status by hand", "H3:Add a message by hand", expect.stringMatching(/^H2:/)]);
  for (const name of ["Follow-up reminder", "Set status by hand", "Add a message by hand"]) {
    await expect(page.getByRole("heading", { level: 3, name })).toBeVisible();
    await expect(page.getByRole("form", { name })).toBeVisible();
  }
  const main = page.locator("main");
  for (const old of ["Log a response", "Next action"]) await expect(main).not.toContainText(old);
  await expect(page.getByTestId("more-actions")).toContainText("A note and date to remind you to follow up. Set automatically 7 days after you apply.");
});

test("a tracker problem shows a visible validate warning after a save", async ({ page }) => {
  const bad = path.join(workspace(), "tracker", "jobs", JOBS.scored, "messages", "broken.md");
  mkdirSync(path.dirname(bad), { recursive: true });
  writeFileSync(bad, "no front matter here\n"); // jf validate reports an unreadable message; local-data skips it
  try {
    await page.goto(`/jobs/${JOBS.scored}`);
    await openMore(page);
    const next = page.getByRole("form", { name: "Follow-up reminder" });
    await next.getByLabel("Reminder", { exact: true }).fill("decide this week");
    await next.getByLabel("Due").fill("2031-02-03");
    await next.getByRole("button", { name: "Save reminder" }).click();
    const warning = page.getByTestId("validate-warning");
    await expect(warning).toBeVisible();
    await expect(warning).toContainText(/validate reported problems \(exit 1\)/);
    await expect(page.getByTestId("action-outcome")).not.toContainText("Saved.");
  } finally {
    rmSync(bad, { force: true });
    rmSync(path.dirname(bad), { recursive: true, force: true });
  }
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

// ---- extension API over real HTTP (pair token + extension origin, no cookie) ----

async function extContext(headers: Record<string, string> = {}) {
  const token = readFileSync(pairTokenFile(), "utf8").trim();
  return playwrightRequest.newContext({
    baseURL: ORIGIN,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { origin: EXT_ORIGIN, "x-jf-pair-token": token, ...headers },
  });
}

test("ext ping needs the pair token and the extension origin; preflight answers the extension only", async () => {
  const ext = await extContext();
  const web = await extContext({ origin: "https://evil.example" });
  const noToken = await extContext({ "x-jf-pair-token": "wrong-wrong-wrong-wrong-wrong" });
  try {
    const ok = await ext.get("/api/ext/ping");
    expect(ok.status()).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, version: 1 });
    expect(ok.headers()["access-control-allow-origin"]).toBe(EXT_ORIGIN);
    expect((await web.get("/api/ext/ping")).status()).toBe(403);
    expect((await web.get("/api/ext/ping")).headers()["access-control-allow-origin"]).toBeUndefined();
    expect((await noToken.get("/api/ext/ping")).status()).toBe(403);
    expect((await ext.fetch("/api/ext/fillplan", { method: "OPTIONS" })).status()).toBe(204);
    expect((await web.fetch("/api/ext/fillplan", { method: "OPTIONS" })).status()).toBe(403);
    // The UI token and cookie are not the pair token: an ext route refuses the UI credentials.
    const ui = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: { origin: EXT_ORIGIN, "x-jf-ui-token": UI_TOKEN } });
    try {
      expect((await ui.get("/api/ext/ping")).status()).toBe(403);
    } finally {
      await ui.dispose();
    }
  } finally {
    await Promise.all([ext.dispose(), web.dispose(), noToken.dispose()]);
  }
});

test("the image optimiser route is not served (it would sit outside the page gate)", async ({ request }) => {
  for (const url of ["/_next/image?url=%2Ffavicon.ico&w=64&q=75", "/_next/image?url=http%3A%2F%2F127.0.0.1%3A1%2Fx&w=64&q=75"]) {
    const res = await request.get(url);
    expect(res.status(), url).toBe(404);
  }
});

test("ext ping, jobs and file answer a POST (what the panel sends) with the same gates; a GET without Origin stays 403", async () => {
  const ext = await extContext();
  const web = await extContext({ origin: "https://evil.example" });
  const bare = await playwrightRequest.newContext({ baseURL: ORIGIN, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { "x-jf-pair-token": readFileSync(pairTokenFile(), "utf8").trim() } });
  try {
    const ping = await ext.post("/api/ext/ping");
    expect(ping.status()).toBe(200);
    expect(await ping.json()).toEqual({ ok: true, version: 1 });
    expect((await ext.post("/api/ext/jobs")).status()).toBe(200);
    expect((await ext.post(fileUrl(JOBS.applied, RESUME_PDF, "/api/ext/file"))).status()).toBe(200);
    for (const route of ["/api/ext/ping", "/api/ext/jobs"]) {
      expect((await web.post(route)).status()).toBe(403);
      expect((await bare.post(route)).status()).toBe(403); // a POST with no Origin at all
      expect((await bare.get(route)).status()).toBe(403); // a GET with no Origin: the gate is deliberate
    }
  } finally {
    await Promise.all([ext.dispose(), web.dispose(), bare.dispose()]);
  }
});

// The panel's four run routes (Generate, its status, Cancel, Approve), against the real server: the gates and the refusals, which start
// nothing. (A run itself needs a fake `claude` the e2e rig does not provide; ext-run*.test.ts covers those with one.)
test("the panel's run routes: POST only, pair token and extension origin, confirm required, and a refusal starts nothing", async () => {
  const ext = await extContext();
  const web = await extContext({ origin: "https://evil.example" });
  const bare = await playwrightRequest.newContext({ baseURL: ORIGIN, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { "x-jf-pair-token": readFileSync(pairTokenFile(), "utf8").trim() } });
  const routes = ["/api/ext/run", "/api/ext/run-status", "/api/ext/run-cancel", "/api/ext/approve"];
  try {
    for (const route of routes) {
      expect((await web.post(route, { data: { job: JOBS.applied, confirm: true } })).status(), route).toBe(403); // a foreign origin
      expect((await bare.post(route, { data: {} })).status(), route).toBe(403); // no Origin at all
      expect((await ext.get(route)).status(), route).toBe(405); // never a GET
      expect((await ext.fetch(route, { method: "OPTIONS" })).status(), route).toBe(204);
      expect((await web.fetch(route, { method: "OPTIONS" })).status(), route).toBe(403);
    }
    for (const route of ["/api/ext/run", "/api/ext/approve"]) {
      const none = await ext.post(route, { data: { job: JOBS.applied } });
      expect(none.status(), route).toBe(400);
      expect(((await none.json()) as { code: string }).code).toBe("confirm-required");
      expect((await ext.post(route, { data: { job: JOBS.applied, confirm: true, extra: 1 } })).status(), route).toBe(400);
    }
    const run = await ext.post("/api/ext/run", { data: { job: JOBS.applied, confirm: true } });
    expect(run.status()).toBe(422); // applied, not pursue: refused before anything starts, whatever the runner is
    expect(JSON.stringify(await run.json())).not.toContain(workspace());
    const approve = await ext.post("/api/ext/approve", { data: { job: JOBS.applied, confirm: true } });
    expect(approve.status()).toBe(422);
    expect(((await approve.json()) as { code: string }).code).toBe("not-pursue");
    const status = await ext.post("/api/ext/run-status", { data: {} });
    expect(status.status()).toBe(200);
    expect(Object.keys(((await status.json()) as { status: object }).status).sort()).toEqual(["cost_usd", "error", "job", "kind", "mode", "outcome", "started_at", "state", "via"]);
    expect((await ext.post("/api/ext/run-cancel", { data: { job: JOBS.applied } })).status()).toBe(200); // nothing to cancel is not an error
  } finally {
    await Promise.all([ext.dispose(), web.dispose(), bare.dispose()]);
  }
});

test("ext jobs lists the matching fields only, and fillplan plus value never leak withheld answers", async () => {
  const ext = await extContext();
  try {
    const jobs = await ext.get("/api/ext/jobs");
    const text = await jobs.text();
    expect(jobs.status()).toBe(200);
    expect(text).not.toContain(EXAMPLE_SALARY);
    const parsed = JSON.parse(text) as { jobs: object[]; run: Record<string, unknown> };
    expect(Object.keys(parsed.jobs[0]).sort()).toEqual(["apply_url", "ats", "company", "id", "link_live", "link_live_reason", "materials", "record_missing", "record_missing_no_cover", "status", "title", "urls"]);
    expect(Object.keys(parsed.run).sort()).toEqual(["available", "job", "kind", "mode", "state", "unavailable_reason", "via"]); // read-only state, no trigger
    expect(parsed.run.state).toBe("idle");

    const fields = [
      { id: "n", label: "Full name", widget: "text", options: null },
      { id: "s", label: "Salary expectations", widget: "text", options: null },
      { id: "p", label: "Do you acknowledge the privacy notice?", widget: "checkbox", options: null },
      { id: "x", label: "Favourite colour", widget: "text", options: null },
      { id: "m", label: "Full\n\tname ", widget: "text", options: null },
      { id: "e", label: "", widget: "text", options: null },
      { id: "b", label: "Em\u202eail", widget: "text", options: null },
    ];
    const plan = await ext.post("/api/ext/fillplan", { data: { job: JOBS.tailored, ats: "greenhouse", fields } });
    const planText = await plan.text();
    expect(plan.status()).toBe(200);
    expect(planText).not.toContain(EXAMPLE_SALARY);
    const items = JSON.parse(planText) as { id: string; action: string; value: unknown }[];
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(byId.n).toMatchObject({ action: "fill", value: "Jordan Example" });
    expect(byId.s).toMatchObject({ action: "copy", value: null });
    expect(byId.p).toMatchObject({ action: "copy", value: null });
    expect(byId.x).toMatchObject({ action: "manual", value: null });
    expect(byId.e).toMatchObject({ label: "", action: "manual", value: null }); // an unlabelled field does not sink the form
    expect(byId.b).toMatchObject({ label: "Email", action: "fill", value: "jordan@example.com" }); // bidi stripped, echoed back
    expect(byId.m).toMatchObject({ label: "Full name", action: "fill", value: "Jordan Example" }); // whitespace collapsed, echoed back

    const value = await ext.post("/api/ext/value", { data: { key: "full-name" } });
    expect(await value.json()).toEqual({ value: "Jordan Example" });
    expect(value.headers()["cache-control"]).toContain("no-store");
    expect((await ext.post("/api/ext/value", { data: { key: "no-such-key" } })).status()).toBe(404);
    expect((await ext.post("/api/ext/value", { data: { key: "../../etc/passwd" } })).status()).toBe(400);
    expect((await ext.post("/api/ext/value", { data: { key: "Full-Name" } })).status()).toBe(400);
  } finally {
    await ext.dispose();
  }
});

test("ext file route serves a listed material and 404s traversal", async () => {
  const ext = await extContext();
  try {
    const pdf = await ext.get(fileUrl(JOBS.applied, RESUME_PDF, "/api/ext/file"));
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    for (const name of ["../job.md", "job.md", "fields.yaml", "/etc/passwd"]) expect((await ext.get(fileUrl(JOBS.applied, name, "/api/ext/file"))).status()).toBe(404);
  } finally {
    await ext.dispose();
  }
});

test("ext file route with purpose=upload serves only the owner's resume and cover letter names, and refuses an unknown purpose", async () => {
  const ext = await extContext();
  try {
    // The example workspace's files are not named Jordan-Example-*, so nothing in it is an uploadable file: the same listed
    // material that downloads fine (above) is a 404 for an upload, and the upload route never reaches the readiness gates.
    expect((await ext.post(`${fileUrl(JOBS.applied, RESUME_PDF, "/api/ext/file")}&purpose=upload`)).status()).toBe(404);
    for (const name of ["job.md", "fields.yaml", "cover.md", "resume.html"]) {
      expect((await ext.post(`${fileUrl(JOBS.applied, name, "/api/ext/file")}&purpose=upload`)).status(), name).toBe(404);
    }
    expect((await ext.post(`${fileUrl(JOBS.applied, RESUME_PDF, "/api/ext/file")}&purpose=download`)).status()).toBe(400);
    // A resume or cover name needs an explicit purpose (upload or view); leaving it out is a 400, before any lookup.
    const owner = fileUrl(JOBS.applied, "Jordan-Example-Resume-Example.pdf", "/api/ext/file");
    expect((await ext.post(owner)).status()).toBe(400);
    expect((await ext.post(`${owner}&purpose=view`)).status()).toBe(404);
    const check = await ext.post("/api/ext/link-check", { data: { job: JOBS.applied } });
    expect(check.status()).toBe(200);
    expect(Object.keys(await check.json()).sort()).toEqual(["live", "reason"]);
  } finally {
    await ext.dispose();
  }
});

test("ext record refuses an untailored job with the missing list and writes nothing", async () => {
  const ext = await extContext();
  try {
    const listing = () => execFileSync("find", [path.join(workspace(), "tracker"), "-type", "f"]).toString().split("\n").sort().join("\n");
    const before = listing();
    const res = await ext.post("/api/ext/record", {
      data: {
        job: JOBS.scored, method: "ats", ats: "greenhouse", form_url: "https://jobs.example.com/northwind/1/apply", cover_letter: "file",
        fields: [{ label: "Full name", type: "text", value: "Jordan Example", source: "bank", read_back: true }],
      },
    });
    expect(res.status()).toBe(409);
    const body = (await res.json()) as { missing: string[] };
    expect(body.missing.length).toBeGreaterThan(0);
    // Without a cover letter the cover .txt drops out of the list; the other missing files still block.
    const noCover = await ext.post("/api/ext/record", {
      data: {
        job: JOBS.scored, method: "ats", ats: "greenhouse", form_url: "https://jobs.example.com/northwind/1/apply", cover_letter: "none",
        fields: [{ label: "Full name", type: "text", value: "Jordan Example", source: "bank", read_back: true }],
      },
    });
    expect(noCover.status()).toBe(409);
    const shorter = ((await noCover.json()) as { missing: string[] }).missing;
    expect(shorter.length).toBeGreaterThan(0);
    expect(shorter.length).toBeLessThan(body.missing.length);
    expect(shorter.some((line) => /Cover-Letter/.test(line))).toBe(false);
    expect(existsSync(path.join(workspace(), "tracker", "jobs", JOBS.scored, "fields.yaml"))).toBe(false);
    expect(listing()).toBe(before);
    expect(jfValidate()).toMatch(/^0 problem\(s\)/);
  } finally {
    await ext.dispose();
  }
});

test("ext record rejects hostile form_url and requisition_id text before anything is written", async () => {
  const ext = await extContext();
  try {
    const listing = () => execFileSync("find", [path.join(workspace(), "tracker"), "-type", "f"]).toString().split("\n").sort().join("\n");
    const before = listing();
    const base = {
      job: JOBS.tailored, method: "ats", ats: "greenhouse", form_url: "https://jobs.example.com/acme/1/apply", cover_letter: "file",
      fields: [{ label: "Full name", type: "text", value: "Jordan Example", source: "bank", read_back: true }],
    };
    for (const bad of [
      { form_url: "https://user:pw@jobs.example.com/a" }, { form_url: "https://" }, { form_url: "https://jobs.example.com/\u202ea" },
      { requisition_id: "1\n| Injected | text | x | bank | yes |" }, { ats: "myspace" },
    ]) {
      expect((await ext.post("/api/ext/record", { data: { ...base, ...bad } })).status()).toBe(400);
    }
    expect(listing()).toBe(before);
  } finally {
    await ext.dispose();
  }
});

test("ext record writes the tailored job, applies it, and jf validate stays green", async () => {
  const ext = await extContext();
  try {
    const rows = [
      { label: "Full name", type: "text", value: "Jordan Example", source: "bank", read_back: true, canonical_key: "full-name" },
      { label: "Email", type: "text", value: "jordan@example.com", source: "bank", read_back: true, canonical_key: "email" },
      { label: "Veteran status\n\t(self-ID)", type: "select", value: "Prefer not to say \u2028 \u00e9", source: "user", read_back: false },
    ];
    const res = await ext.post("/api/ext/record", {
      data: {
        job: JOBS.tailored, method: "ats", ats: "greenhouse", form_url: "https://jobs.example.com/acme/1/apply", cover_letter: "file",
        requisition_id: "1", fields: rows,
      },
    });
    const body = (await res.json()) as { ok: boolean; validate: number; lines: string[] };
    expect(res.status(), JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ ok: true, validate: 0 });
    expect(body.lines.join("\n")).toContain("applied:");
    const saved = readFileSync(path.join(workspace(), "tracker", "jobs", JOBS.tailored, "fields.yaml"), "utf8");
    expect(saved).toContain("Prefer not to say");
    expect(jfValidate()).toMatch(/^0 problem\(s\)/);
    const local = JSON.parse(execFileSync("uv", ["run", "jf", "--root", workspace(), "local-data"], { cwd: REPO }).toString()) as { jobs: { id: string; status: string; fields: { label: string; value: unknown }[] }[] };
    const job = local.jobs.find((j) => j.id === JOBS.tailored);
    expect(job?.status).toBe("applied");
    expect(job?.fields?.map((f) => f.label)).toContain("Veteran status (self-ID)");
  } finally {
    await ext.dispose();
  }
});

const CARD_TOKEN = "e2eCardLinkToken_abcdef";
const CARD_HREF = `https://cases.example.com/c/${CARD_TOKEN}?preview=1`;

test("an applied card and its job page link to the company case-study page, and only by href", async ({ page, request }) => {
  // The example workspace has no company links (a real one needs a case.yaml and a PDF), so the entry is written
  // directly and removed in finally: jf validate and the other tests never see it.
  const file = path.join(workspace(), "tracker", "links.yaml");
  const entry = `links:\n- token: ${CARD_TOKEN}\n  kind: company\n  job: ${JOBS.applied}\n  alias: Brightline\n  intro: x\n  created: 2026-10-21\n  revoked: null\n`;
  writeFileSync(file, entry);
  try {
    await page.goto("/");
    const anchor = page.getByTestId("applied-cards").getByRole("link", { name: /Case-study page for Brightline/ });
    await expect(anchor).toHaveAttribute("href", CARD_HREF);
    await expect(anchor).toHaveAttribute("target", "_blank");
    await expect(anchor).toHaveAttribute("rel", "noopener noreferrer");
    await page.screenshot({ path: shot("home-card-link"), fullPage: true });

    await page.goto(`/jobs/${JOBS.applied}`);
    await expect(page.getByRole("link", { name: /Case-study page for Brightline/ })).toHaveAttribute("href", CARD_HREF);
    await page.screenshot({ path: shot("job-card-link"), fullPage: true });

    // The token may appear only inside that href, in the markup and in the page's own data; never on its own.
    for (const url of ["/", `/jobs/${JOBS.applied}`]) {
      const html = await (await request.get(url)).text();
      expect(html).toContain(CARD_HREF);
      expect(html.split(CARD_HREF).join("")).not.toContain(CARD_TOKEN);
    }
  } finally {
    rmSync(file, { force: true });
  }
  await page.goto("/");
  await expect(page.getByTestId("applied-cards")).toContainText("Brightline");
  await expect(page.getByRole("link", { name: /Case-study page/ })).toHaveCount(0);
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

// ---- the Apply button ----

const applyButton = (page: Page) => page.getByTestId("apply-button");

test("Apply is on jobs not yet applied, absent once applied, and opens a plain tab when no extension answers", async ({ page, context }) => {
  await context.route("https://jobs.example.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>posting</title>" }));
  await page.goto(`/jobs/${JOBS.applied}`);
  await expect(applyButton(page)).toHaveCount(0);
  await page.goto(`/jobs/${JOBS.scored}`);
  await expect(applyButton(page)).toBeEnabled();
  await expect(page.getByTestId("apply-missing")).toContainText("Tailor first"); // an untailored job: Apply stays, the notice lists the files
  await page.screenshot({ path: shot("job-apply"), fullPage: true });
  const popup = context.waitForEvent("page");
  await applyButton(page).click();
  expect((await popup).url()).toBe("https://jobs.example.com/northwind/3"); // the posting URL: the job has no apply_url yet
  await expect(page.getByTestId("apply-result")).toContainText("Opened in a new tab without the extension (extension not detected)");
  await expect(page.getByTestId("apply-result")).toHaveAttribute("data-how", "tab");
});

test("Apply sends the pinned extension only the job id, and opens no tab itself when it answers ok", async ({ page, context }) => {
  await page.addInitScript(() => {
    (window as unknown as { chrome: unknown }).chrome = {
      runtime: {
        lastError: undefined,
        sendMessage: (id: string, message: unknown, callback: (reply: unknown) => void) => {
          (window as unknown as { __sent: unknown }).__sent = [id, message];
          callback({ ok: true, opened: false });
        },
      },
    };
  });
  let opened = 0;
  context.on("page", () => { opened += 1; });
  await page.goto(`/jobs/${JOBS.scored}`);
  const before = opened;
  await applyButton(page).click();
  await expect(page.getByTestId("apply-result")).toContainText("Opened in a new tab. Click the Job Finder icon to fill.");
  await expect(page.getByTestId("apply-result")).toHaveAttribute("data-how", "extension");
  expect(await page.evaluate(() => (window as unknown as { __sent: unknown }).__sent)).toEqual([EXT_ID, { type: "jf-open-job", jobId: JOBS.scored }]);
  expect(opened).toBe(before);
});

test("a job with no usable URL shows Apply disabled and an open Application link field that saves through jf", async ({ page, context }) => {
  const posting = JSON.stringify({
    company: "Linkedin Only Co", title: "Head of Platform", url: "https://www.linkedin.com/jobs/view/1234567890",
    source: "linkedin-browse", source_id: "li:1234567890", location: "Remote - US",
  });
  const added = execFileSync("uv", ["run", "jf", "--root", emptyWorkspace(), "upsert", "--json", "-"], { cwd: REPO, input: posting }).toString();
  const id = (JSON.parse(added) as { id: string }[])[0].id;
  const jobUrl = `${EMPTY_ORIGIN}/jobs/${id}`;
  await context.route("https://careers.example.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>apply</title>" }));
  await page.goto(jobUrl);
  await expect(applyButton(page)).toBeDisabled();
  // One field for the one URL, open because the only link is LinkedIn's; Apply itself carries no field.
  const field = page.getByRole("form", { name: "Application link" });
  await expect(field.getByLabel("Application link")).toBeVisible();
  await expect(page.getByTestId("application-link")).toContainText("This job was found through LinkedIn only. Paste the company's application link.");
  await expect(page.getByTestId("application-link-open")).toHaveCount(0);
  await expect(page.locator('input[name="url"]')).toHaveCount(1);
  await field.getByLabel("Application link").fill("https://careers.example.com/apply?utm_source=linkedin&gh_jid=7");
  await field.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved."); // the scope's one result line
  await expect(page.getByTestId("action-outcome")).toHaveCount(1);
  await expect(applyButton(page)).toBeEnabled(); // the page refreshed: the URL is now on file
  await expect(page.getByTestId("application-link-open")).toContainText("https://careers.example.com/apply?gh_jid=7");
  await expect(page.getByTestId("application-link-origin")).toHaveText("set by you");
  await expect(page.locator('input[name="url"]')).toHaveCount(1); // the form is now behind Change link
  const job = readFileSync(path.join(emptyWorkspace(), "tracker", "jobs", id, "job.md"), "utf8");
  expect(job).toContain("apply_url: https://careers.example.com/apply?gh_jid=7"); // tracking parameters dropped by jf
  expect(execFileSync("uv", ["run", "jf", "--root", emptyWorkspace(), "validate"], { cwd: REPO }).toString()).toMatch(/^0 problem\(s\)/);
  const popup = context.waitForEvent("page");
  await applyButton(page).click();
  expect((await popup).url()).toBe("https://careers.example.com/apply?gh_jid=7");
});

// Last, and in the empty workspace: it adds a job there, which the "empty tracker" test above must not see.
test("the Advanced form sets a status and an apply method, warns what a by-hand move skips, and jf validate stays green", async ({ page }) => {
  const posting = JSON.stringify({ company: "Advanced Form Co", title: "Head of Platform", url: "https://advanced.example.com/jobs/1", source: "manual", source_id: "adv:1", location: "Remote - US" });
  const added = execFileSync("uv", ["run", "jf", "--root", emptyWorkspace(), "upsert", "--json", "-"], { cwd: REPO, input: posting }).toString();
  const id = (JSON.parse(added) as { id: string }[])[0].id;
  await page.goto(`${EMPTY_ORIGIN}/jobs/${id}`);
  await expect(page.getByTestId("stage-status")).toContainText("found");
  // From Found the quiet menu offers only skip: marking the job scored is left to scoring.
  await page.getByTestId("stage-change").locator("summary").click();
  expect(await page.getByRole("form", { name: "Change stage" }).locator("option").evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))).toEqual(["", "skip"]);
  await openMore(page, true);
  const form = page.getByRole("form", { name: "Set status by hand" });
  await expect(page.getByTestId("bypass-note")).toHaveCount(0);
  await form.getByLabel("Status").selectOption("scored");
  await expect(page.getByTestId("bypass-note")).toContainText("scoring is skipped");
  await form.getByLabel("Apply method").selectOption("referral");
  await form.getByRole("button", { name: "Set status" }).click();
  await expect(page.getByTestId("action-outcome")).toContainText("Saved.");
  await page.reload();
  await expect(page.locator(".lm-facts div", { hasText: "Status" }).first()).toContainText("scored");
  await expect(page.locator(".lm-facts div", { hasText: "Apply method" }).first()).toContainText("referral");
  await expect(currentStage(page)).toHaveText(/^Found\b/);
  const job = readFileSync(path.join(emptyWorkspace(), "tracker", "jobs", id, "job.md"), "utf8");
  expect(job).toContain("apply_method: referral");
  expect(execFileSync("uv", ["run", "jf", "--root", emptyWorkspace(), "validate"], { cwd: REPO }).toString()).toMatch(/^0 problem\(s\)/);
});

test("the Dismiss form's radios sit inline with their labels, and a failed dismiss shows its result under the row, not stuck to the viewport", async ({ page }) => {
  const dir = path.join(SCRATCH, "wave-screens", "W1");
  mkdirSync(dir, { recursive: true });
  makeOverdue(JOBS.applied);
  for (const [name, width, height] of [["1280", 1280, 900], ["390", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const row = page.getByTestId("needs-action").locator("li", { hasText: "Brightline" });
    await row.getByRole("button", { name: "Dismiss", exact: true }).click();
    const form = row.getByRole("form", { name: "Dismiss this reminder" });
    // Each radio is a small control on the same line as its label text.
    for (const label of ["Dismiss for good", "Snooze to"]) {
      const choice = form.locator("label.lm-radio", { hasText: label });
      const radio = (await choice.locator('input[type="radio"]').boundingBox())!;
      const text = await choice.evaluate((el, wanted) => {
        const node = Array.from(el.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").includes(wanted))!;
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        return { y: box.y, height: box.height };
      }, label);
      expect(radio.width, `${label} radio width`).toBeLessThanOrEqual(24);
      expect(radio.height, `${label} radio height`).toBeLessThanOrEqual(24);
      expect(Math.abs(radio.y + radio.height / 2 - (text.y + text.height / 2)), `${label}: radio and label on one line`).toBeLessThan(12);
    }
    // Make the save fail: the reminder is dismissed behind the page's back, so the second dismiss has nothing to dismiss.
    execFileSync("uv", ["run", "jf", "--root", workspace(), "dismiss", JOBS.applied, "--reason", "dismissed from the command line"], { cwd: REPO });
    await form.getByLabel("Reason").fill("this one fails");
    await form.getByRole("button", { name: "Save" }).click();
    const result = row.getByTestId("action-outcome");
    await expect(result.locator('[data-tone="error"]')).toBeVisible();
    // The result is part of the row: not sticky, and below the form inside the row's own box.
    expect(await result.evaluate((el) => getComputedStyle(el).position)).toBe("static");
    const box = (await result.boundingBox())!;
    const rowBox = (await row.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(rowBox.y);
    expect(box.y + box.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 1);
    await page.screenshot({ path: path.join(dir, `home-error-${name}.png`), fullPage: true });
    makeOverdue(JOBS.applied);
  }
});

test("the job page has a History section heading, like its other sections", async ({ page }) => {
  await page.goto(`/jobs/${JOBS.applied}`);
  const heading = page.getByRole("heading", { level: 2, name: "History" });
  await expect(heading).toBeVisible();
  await expect(page.locator('[data-section="history"]').getByTestId("history")).toBeVisible();
  const headings = await page.locator("main h2").allTextContents();
  expect(headings.indexOf("History")).toBeGreaterThan(headings.indexOf("Stage"));
  expect(headings.indexOf("History")).toBeLessThan(headings.indexOf("Application"));
});

test("an undone row keeps its company name plain and strikes only the reminder text", async ({ page }) => {
  makeOverdue(JOBS.applied);
  await page.goto("/");
  const needs = page.getByTestId("needs-action");
  const row = needs.locator("li", { hasText: "Brightline" });
  await row.getByRole("button", { name: "Dismiss", exact: true }).click();
  await row.getByLabel("Reason").fill("undo me");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(needs.locator("li", { hasText: "Brightline" })).toHaveCount(0);
  const fold = page.getByTestId("dismissed-list");
  await fold.locator("summary").click();
  const entry = fold.locator("li", { hasText: "undo me" });
  await entry.getByRole("button", { name: /^Undo dismissal of Brightline/ }).click();
  const undone = fold.locator('li[data-undone="true"]', { hasText: "undo me" });
  await expect(undone).toHaveCount(1);
  const decoration = (selector: string) => undone.locator(selector).first().evaluate((el) => getComputedStyle(el).textDecorationLine);
  expect(await decoration(".dismissed-company")).not.toContain("line-through");
  expect(await decoration(".dismissed-meta > span")).toContain("line-through");
  await expect(undone.locator(".dismissed-undone")).toHaveText("undone");
});

// Looked at by a person at the end of the polish wave's first stage (the folder is gitignored).
test("wave W1 screens: Needs action with Dismiss open, the Dismissed and snoozed fold, and a job page with history and the stage comment box", async ({ page }) => {
  const dir = path.join(SCRATCH, "wave-screens", "W1");
  mkdirSync(dir, { recursive: true });
  makeOverdue(JOBS.applied);
  for (const [name, width, height] of [["1280", 1280, 900], ["390", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const row = page.getByTestId("needs-action").locator("li", { hasText: "Brightline" });
    await row.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(row.getByRole("form", { name: "Dismiss this reminder" })).toBeVisible();
    const fold = page.getByTestId("dismissed-list");
    await fold.locator("summary").click();
    await expect(fold.locator("li").first()).toBeVisible();
    await page.mouse.move(0, 0); // no hover colour on the fold title
    await page.waitForTimeout(400); // the chevron's turn is a transition: shoot it at rest
    await page.screenshot({ path: path.join(dir, `home-${name}.png`), fullPage: true });
    await page.goto(`/jobs/${JOBS.applied}`);
    await expect(page.getByTestId("history")).toBeVisible();
    const note = page.getByTestId("stage-note");
    if (await note.count()) await note.fill("a comment that rides on the next stage move");
    await page.screenshot({ path: path.join(dir, `job-${name}.png`), fullPage: true });
  }
});

/** `git` run by the test itself, to look at what the manager did. The manager never runs git: it calls `jf git`. */
const gitIn = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" }).toString().trim();

test("Commit and push page lists changed tracker files, commits the ticked ones to origin on a feature branch, and shows names only", async ({ page }) => {
  const ws = workspace();
  const bare = bareOrigin();
  const mainBefore = gitIn(bare, "rev-parse", "main");
  mkdirSync(path.join(ws, "research"), { recursive: true });
  writeFileSync(path.join(ws, "research", "learnings.md"), "# Learnings\n\n- 2026-10-25: a note from the e2e run.\n");
  const fields = path.join(ws, "tracker", "jobs", JOBS.tailored, "fields.yaml");
  writeFileSync(fields, `${readFileSync(fields, "utf8")}# touched by the e2e run\n`); // the application record, with the salary answer in it
  writeFileSync(path.join(ws, "outside-the-allowlist.txt"), "not committed from here\n");

  await page.goto("/commit");
  const chip = page.getByTestId("git-chip");
  await expect(chip).toContainText(/\d+ changed · \d+ to push · \d+ behind/);
  await expect(chip).toHaveAttribute("data-tone", "alert");
  await expect(page.getByTestId("commit-branch")).toContainText("jobs/e2e-local");
  const files = page.getByTestId("commit-files");
  await expect(files).toContainText("research/learnings.md");
  await expect(files).toContainText(`tracker/jobs/${JOBS.tailored}/fields.yaml`);
  const outside = files.locator("li", { hasText: "outside-the-allowlist.txt" });
  await expect(outside).toContainText("not committed from here");
  await expect(outside.getByRole("checkbox")).toBeDisabled();
  await expect(page.getByTestId("commit-message")).toHaveValue(/^chore: tracker changes from the local manager \(\d{4}-\d{2}-\d{2}\)$/);
  await expect(page.locator("main")).not.toContainText(EXAMPLE_SALARY); // names only, never file content
  await page.screenshot({ path: shot("commit-page"), fullPage: true });

  // Tick exactly two files: the notes and the application record.
  const rows = files.locator("li");
  for (let i = 0; i < (await rows.count()); i += 1) {
    const row = rows.nth(i);
    const keep = /research\/learnings\.md|fields\.yaml/.test(await row.innerText());
    const box = row.getByRole("checkbox");
    if ((await box.isEnabled()) && (await box.isChecked()) !== keep) await box.setChecked(keep);
  }
  await page.getByTestId("commit-message").fill("chore: e2e commit of two files");
  const answer = page.waitForResponse((res) => res.url().endsWith("/api/git/commit"));
  await page.getByTestId("commit-submit").click();
  const response = await answer;
  expect(response.status()).toBe(200);
  const body = (await response.json()) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(["lines", "ok", "pushed", "sha"]); // no diff, no content
  expect(JSON.stringify(body)).not.toContain(EXAMPLE_SALARY);
  await expect(page.getByTestId("commit-result")).toContainText("Committed");
  await expect(page.getByTestId("commit-result")).toContainText("pushed");
  await expect(page.locator("main")).not.toContainText(EXAMPLE_SALARY);
  await expect(files).not.toContainText("research/learnings.md");
  await expect(files).toContainText("outside-the-allowlist.txt"); // still there, still not committed
  await page.screenshot({ path: shot("commit-page-done"), fullPage: true });

  expect(gitIn(bare, "log", "-1", "--format=%s", "jobs/e2e-local")).toBe("chore: e2e commit of two files");
  expect(gitIn(bare, "show", "--name-only", "--format=", "jobs/e2e-local").split("\n").sort()).toEqual(["research/learnings.md", `tracker/jobs/${JOBS.tailored}/fields.yaml`]);
  expect(gitIn(bare, "rev-parse", "main")).toBe(mainBefore); // trunk untouched
  expect(gitIn(ws, "status", "--porcelain", "--", "outside-the-allowlist.txt")).toContain("??");
});

test("the chip reads counts only, and Push sends commits made elsewhere when nothing is ticked", async ({ page, request }) => {
  const ws = workspace();
  const bare = bareOrigin();
  const counts = await request.get("/api/git/counts");
  expect(counts.status()).toBe(200);
  const text = await counts.text();
  expect(Object.keys(JSON.parse(text).counts).sort()).toEqual(["ahead", "behind", "branch", "changed"]);
  expect(text).not.toMatch(/tracker\/|\.md|\.yaml|outside-the-allowlist/); // no file name in what the header reads

  gitIn(ws, "commit", "--allow-empty", "-m", "e2e: a commit made by hand");
  const handHead = gitIn(ws, "rev-parse", "HEAD");
  await page.goto("/commit");
  await expect(page.getByTestId("git-chip")).toContainText("1 to push");
  const files = page.getByTestId("commit-files");
  await expect(page.getByTestId("commit-push-only")).toHaveCount(0); // files are ticked: Commit is the button
  for (const box of await files.getByRole("checkbox").all()) if ((await box.isEnabled()) && (await box.isChecked())) await box.uncheck();
  const push = page.getByTestId("commit-push-only");
  await expect(push).toBeVisible();
  const answer = page.waitForResponse((res) => res.url().endsWith("/api/git/commit"));
  await push.click();
  const body = (await (await answer).json()) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(["lines", "ok", "pushed", "sha"]);
  expect(body).toMatchObject({ ok: true, sha: null, pushed: true });
  await expect(page.getByTestId("commit-result")).toContainText("pushed");
  expect(gitIn(bare, "rev-parse", "jobs/e2e-local")).toBe(handHead);
  await expect(page.getByTestId("git-chip")).not.toContainText("1 to push");
  await page.screenshot({ path: shot("commit-page-push"), fullPage: true });
});

test("Commit and push refuses on main: the page says so, the route answers 422, and nothing is committed or pushed", async ({ browser }) => {
  const ws = emptyWorkspace();
  const bare = emptyBareOrigin();
  const headBefore = gitIn(ws, "rev-parse", "HEAD");
  const mainBefore = gitIn(bare, "rev-parse", "main");
  mkdirSync(path.join(ws, "research"), { recursive: true });
  writeFileSync(path.join(ws, "research", "learnings.md"), "# Learnings\n");
  const context = await browser.newContext({ storageState: undefined });
  const page = await context.newPage();
  await page.goto(`${EMPTY_ORIGIN}/?t=${encodeURIComponent(UI_TOKEN)}`);
  await page.goto(`${EMPTY_ORIGIN}/commit`);
  await expect(page.getByTestId("commit-refusal")).toContainText("Commit will not run on main: branch first: restart `jf local` without --no-branch.");
  await expect(page.getByTestId("commit-submit")).toBeDisabled();
  for (const box of await page.getByTestId("commit-file").all()) await expect(box).toBeDisabled(); // a trunk locks every tick
  await page.screenshot({ path: shot("commit-page-main"), fullPage: true });
  const direct = await context.request.post(`${EMPTY_ORIGIN}/api/git/commit`, {
    data: { paths: ["research/learnings.md"], message: "chore: should not happen", push: true },
    headers: { origin: EMPTY_ORIGIN, "x-jf-csrf": csrf },
  });
  expect(direct.status()).toBe(422);
  expect(((await direct.json()) as { error: string }).error).toContain("will not run on main");
  expect(gitIn(ws, "rev-parse", "HEAD")).toBe(headBefore);
  expect(gitIn(bare, "rev-parse", "main")).toBe(mainBefore);
  await context.close();
});

// Very last: it adds 13 more jobs to the empty workspace, so All jobs and Pipeline hold 14 and need more than one page.
test("long lists show ten rows at a time: Show more adds a page, and the filter counts matches", async ({ browser }) => {
  const postings = Array.from({ length: 13 }, (_, i) => ({ company: `Paging Co ${String(i + 1).padStart(2, "0")}`, title: i % 2 === 0 ? "VP Engineering" : "Head of Platform", url: `https://paging.example.com/jobs/${i}`, source: "manual", source_id: `page:${i}`, location: "Remote - US" }));
  execFileSync("uv", ["run", "jf", "--root", emptyWorkspace(), "upsert", "--json", "-"], { cwd: REPO, input: JSON.stringify(postings) });
  const context = await browser.newContext({ storageState: undefined });
  const page = await context.newPage();
  await page.goto(`${EMPTY_ORIGIN}/?t=${encodeURIComponent(UI_TOKEN)}`);
  const all = page.getByTestId("all-jobs");
  await all.locator(":scope > summary").click();
  await expect(all.locator(".rows > li")).toHaveCount(10);
  const counted = (await all.getByRole("status").innerText()).match(/^Showing 10 of (\d+)\.$/);
  expect(counted).not.toBeNull();
  const total = Number(counted![1]); // the 13 added here, plus what the empty workspace already holds
  expect(total).toBeGreaterThanOrEqual(14);
  expect(total).toBeLessThanOrEqual(20);
  await all.getByRole("button", { name: `Show ${total - 10} more` }).click();
  await expect(all.locator(".rows > li")).toHaveCount(total);
  await expect(all.getByRole("button", { name: /Show/ })).toHaveCount(0);
  await all.getByRole("searchbox", { name: "Filter all jobs" }).fill("paging co 07");
  await expect(all.getByRole("status")).toHaveText("Showing all 1.");
  const pipeline = page.getByTestId("pipeline");
  await expect(pipeline.locator(".rows > li")).toHaveCount(10);
  await pipeline.getByRole("button", { name: /^Show \d+ more$/ }).click();
  await expect(pipeline.getByRole("status")).toHaveText(/^Showing all \d+\.$/);
  await page.screenshot({ path: shot("home-long-list"), fullPage: true });
  await context.close();
});

test("the theme switch flips data-theme and survives a reload", async ({ page }) => {
  const dir = path.join(SCRATCH, "wave-screens");
  mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" }); // instant: no view transition to wait out
  await page.goto("/");
  const html = page.locator("html");
  const body = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const switcher = page.getByTestId("theme-switch");
  await expect(switcher).toHaveAccessibleName("Theme: System. Click for Light");
  await expect(html).not.toHaveAttribute("data-theme", /.+/);
  expect(await body()).toBe("rgb(250, 248, 243)");
  await switcher.click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(switcher).toHaveAccessibleName("Theme: Light. Click for Dark");
  await page.screenshot({ path: path.join(dir, "theme-light.png") });
  await switcher.click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect.poll(body).toBe("rgb(21, 20, 18)");
  await page.screenshot({ path: path.join(dir, "theme-dark.png") });
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");
  expect(await body()).toBe("rgb(21, 20, 18)");
  await expect(page.getByTestId("theme-switch")).toHaveAccessibleName("Theme: Dark. Click for System");
  await page.getByTestId("theme-switch").click();
  await expect(html).not.toHaveAttribute("data-theme", /.+/);
  expect(await page.evaluate(() => localStorage.getItem("jf-theme"))).toBeNull();
  expect(await body()).toBe("rgb(250, 248, 243)"); // System follows the (emulated light) OS again
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(body).toBe("rgb(21, 20, 18)");
});

// Looked at by a person at the end of the polish wave's third stage (the folder is gitignored).
test("wave W3 screens: the home page in Light and Dark at desktop and phone width, and the reveal part-way", async ({ page }) => {
  const dir = path.join(SCRATCH, "wave-screens", "W3");
  mkdirSync(dir, { recursive: true });
  for (const [name, width, height] of [["1280", 1280, 900], ["390", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    await page.goto("/");
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(dir, `home-${name}-light.png`) });
    await page.getByTestId("theme-switch").click(); // System -> Light (the same look), then Dark
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.waitForTimeout(500);
    await page.getByTestId("theme-switch").click();
    await page.waitForTimeout(120); // part-way through the 340 ms reveal
    await page.screenshot({ path: path.join(dir, `home-${name}-mid-transition.png`) });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.waitForTimeout(500);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(dir, `home-${name}-dark.png`) });
    // The hosted /mc puts the switch top right of the page header (`themeSwitch`); the manager has it in the nav, so show that slot with a copy.
    await page.evaluate(() => {
      const copy = document.querySelector('[data-testid="theme-switch"]')!.cloneNode(true) as HTMLElement;
      copy.removeAttribute("data-testid");
      const slot = document.createElement("div");
      slot.className = "theme-slot";
      slot.append(copy);
      document.querySelector(".page-head")!.prepend(slot);
    });
    await page.screenshot({ path: path.join(dir, `home-${name}-page-head-slot.png`), clip: { x: 0, y: 0, width, height: 420 } });
    await page.evaluate(() => document.querySelector(".theme-slot")!.remove());
    await page.getByTestId("theme-switch").click(); // back to System for the next size
    await page.evaluate(() => localStorage.removeItem("jf-theme"));
  }
});

// Looked at by a person at the end of the polish wave's fourth stage (the folder is gitignored). Synthetic example bank only.
test("wave W4 screens: the answer bank with search, a shown value, the edit form and the add form", async ({ page }) => {
  const dir = path.join(SCRATCH, "wave-screens", "W4");
  mkdirSync(dir, { recursive: true });
  for (const [name, width, height] of [["1280", 1280, 900], ["390", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/bank");
    await expect(page.getByRole("row", { name: /full-name/ })).toBeVisible();
    await page.screenshot({ path: path.join(dir, `bank-list-${name}.png`), fullPage: true });
    await page.getByLabel(SEARCH).fill("name");
    await expect(page.getByRole("row", { name: /phone/ })).toHaveCount(0);
    await page.screenshot({ path: path.join(dir, `bank-search-${name}.png`), fullPage: true });
    const row = page.getByRole("row", { name: /full-name/ });
    await row.getByRole("button", { name: "Show full-name" }).click();
    await expect(row.locator("output")).toHaveText(EXAMPLE_NAME);
    await page.screenshot({ path: path.join(dir, `bank-shown-${name}.png`), fullPage: true });
    await row.getByRole("button", { name: "Edit full-name" }).click();
    await expect(page.getByRole("form", { name: "Edit full-name" })).toBeVisible();
    await page.screenshot({ path: path.join(dir, `bank-edit-${name}.png`), fullPage: true });
    await page.getByRole("button", { name: "Add an answer" }).click();
    await page.screenshot({ path: path.join(dir, `bank-add-${name}.png`), fullPage: true });
  }
});

// ---- the Find jobs review flow. The runs and ignore entries come from fixtures/candidates.json (global-setup seeds them through jf, before the
// baseline commit). Synthetic companies only; nothing here starts a run, so no `claude` is needed. The screens are looked at by a person
// at the end of the polish wave's fifth stage (the folder is gitignored).

const W5_DIR = path.join(SCRATCH, "wave-screens", "W5");
const trackerDir = () => path.join(workspace(), "tracker");
const jobFolder = (slug: string) => readdirSync(path.join(trackerDir(), "jobs")).find((name) => name.includes(slug));
const jobStatus = (id: string) => /^status: (\S+)$/m.exec(readFileSync(path.join(trackerDir(), "jobs", id, "job.md"), "utf8"))?.[1];
const candidateRuns = () => readdirSync(path.join(trackerDir(), "candidates")).filter((name) => /-find-[0-9a-f]{8}$/.test(name));
const jf = (...args: string[]) => execFileSync("uv", ["run", "jf", "--root", workspace(), ...args], { cwd: REPO }).toString().trim();

/** The same state at desktop and phone width; the viewport goes back to desktop. */
async function shootBoth(page: Page, name: string): Promise<void> {
  mkdirSync(W5_DIR, { recursive: true });
  for (const [label, width, height] of [["1280", 1280, 900], ["390", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: path.join(W5_DIR, `${name}-${label}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

const candRow = (page: Page, company: string) => page.getByTestId("cand-row").filter({ hasText: company });
const ignoredRow = (page: Page, company: string) => page.getByTestId("ignored-row").filter({ hasText: company });

test("Find jobs page lists seeded candidates; Add tracks one as scored; Ignore posting and Ignore company list under Ignored; Undo removes each", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/find");
  await expect(page.getByRole("heading", { name: "Find jobs", level: 1 })).toBeVisible();
  await expect(page.getByTestId("cand-run")).toHaveCount(3);
  await expect(page.getByTestId("cand-row")).toHaveCount(7); // 5 open and the 2 the title filter dropped (inside their fold)
  await expect(page.getByTestId("ignored-row")).toHaveCount(2);
  await expect(page.getByTestId("cand-unreadable")).toHaveCount(0);
  await expect(page.getByTestId("ignored-unreadable")).toHaveCount(0);
  await expect(page.getByTestId("cand-score").first()).toBeVisible(); // some results have no score yet (never pressed here: it would start a billed run)
  await expect(page.locator("details.lm-cand-filtered")).toHaveCount(1);
  await expect(page.locator("details.lm-cand-filtered")).toContainText("Filtered by title (2)");
  await shootBoth(page, "find-list");
  await page.locator("details.lm-cand-filtered > summary").click();
  await shootBoth(page, "find-filtered");

  // Add: the candidate becomes a scored job and leaves the list.
  expect(jobFolder("zeta")).toBeUndefined();
  await candRow(page, "Zeta Labs").getByTestId("cand-add").click();
  await expect(page.getByTestId("cand-outcome")).toContainText("Added to your tracker.");
  await expect(candRow(page, "Zeta Labs")).toHaveCount(0);
  await expect(page.getByTestId("cand-row")).toHaveCount(6);
  const zeta = jobFolder("zeta");
  expect(zeta, "the accepted candidate has a job folder").toBeDefined();
  expect(jobStatus(zeta!)).toBe("scored");
  const stored = candidateRuns().flatMap((run) => (JSON.parse(readFileSync(path.join(trackerDir(), "candidates", run, "candidates.json"), "utf8")) as { items: { company: string; status: string; job: string | null }[] }).items);
  expect(stored.find((item) => item.company === "Zeta Labs")).toMatchObject({ status: "accepted", job: zeta });
  await page.reload();
  await expect(candRow(page, "Zeta Labs")).toHaveCount(0); // gone after a reload, not only on the page
  await shootBoth(page, "find-after-add");
  await page.goto(`/jobs/${zeta}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Zeta Labs");
  await page.goto("/");
  await page.getByTestId("all-jobs").locator(":scope > summary").click();
  await expect(page.getByTestId("all-jobs").locator(".rows > li", { hasText: "Zeta Labs" })).toHaveCount(1);

  // Ignore posting with a reason, then Undo.
  await page.goto("/find");
  const quill = candRow(page, "Quill Systems");
  await quill.getByTestId("cand-reason-input").fill("Too narrow a remit");
  await quill.getByTestId("cand-ignore-posting").click();
  await expect(page.getByTestId("cand-outcome")).toContainText("Ignored.");
  await expect(candRow(page, "Quill Systems")).toHaveCount(0);
  await expect(page.getByTestId("ignored-row")).toHaveCount(3);
  const quillEntry = ignoredRow(page, "Quill Systems");
  await expect(quillEntry.locator(".chip")).toHaveText("Posting"); // the scope badge, not any "Posting" in the row
  await expect(quillEntry.getByTestId("ignored-what")).toHaveText("Head of Platform Engineering");
  await expect(quillEntry).toContainText("Too narrow a remit");
  expect(readFileSync(path.join(trackerDir(), "ignored.yaml"), "utf8")).toContain("Quill Systems");
  await shootBoth(page, "find-after-ignore-posting");
  await quillEntry.getByTestId("ignored-undo").click();
  await expect(page.getByTestId("ignored-outcome")).toContainText("Back on your radar");
  await expect(ignoredRow(page, "Quill Systems")).toHaveCount(0);
  await expect(page.getByTestId("ignored-row")).toHaveCount(2);
  expect(readFileSync(path.join(trackerDir(), "ignored.yaml"), "utf8")).not.toContain("Quill Systems");

  // Ignore company, then Undo.
  const orbit = candRow(page, "Orbit Works");
  await orbit.getByTestId("cand-reason-input").fill("Too small");
  await orbit.getByTestId("cand-ignore-company").click();
  await expect(page.getByTestId("cand-outcome")).toContainText("Ignored.");
  await expect(candRow(page, "Orbit Works")).toHaveCount(0);
  const orbitEntry = ignoredRow(page, "Orbit Works");
  await expect(orbitEntry.locator(".chip")).toHaveText("Company"); // the scope badge, not any "Company" in the row
  await expect(orbitEntry.getByTestId("ignored-what")).toHaveText("All postings"); // a company entry carries no title
  await expect(orbitEntry).not.toContainText("Head of Engineering");
  await expect(orbitEntry).toContainText("Too small");
  expect(readFileSync(path.join(trackerDir(), "ignored.yaml"), "utf8")).not.toContain("Head of Engineering");
  await shootBoth(page, "find-after-ignore-company");
  await orbitEntry.getByTestId("ignored-undo").click();
  await expect(page.getByTestId("ignored-outcome")).toContainText("Back on your radar");
  await expect(ignoredRow(page, "Orbit Works")).toHaveCount(0);
  await expect(page.getByTestId("ignored-row")).toHaveCount(2);
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("a candidate that carries the example comp figure is masked on the page, and Add is refused with the fixed message", async ({ page, request }) => {
  await page.goto("/find");
  const plant = candRow(page, "Plant Co");
  await expect(plant).toHaveCount(1);
  const planted = candidateRuns().map((name) => readFileSync(path.join(trackerDir(), "candidates", name, "candidates.json"), "utf8")).filter((text) => text.includes("Plant Co"));
  expect(planted.join("")).toContain(`id=${EXAMPLE_SALARY}`); // the figure is in the stored file, so the masking below is the page's doing
  await expect(plant.getByTestId("cand-pay")).not.toContainText(EXAMPLE_SALARY);
  await expect(plant.getByTestId("cand-pay")).toContainText("[withheld]");
  await expect(plant).toContainText("Link withheld"); // the link held the figure
  await expect(plant.getByTestId("cand-reason")).not.toContainText("180,000");
  await expect(plant.getByRole("link", { name: "Open posting" })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(EXAMPLE_SALARY);
  expect(await page.content()).not.toContain(EXAMPLE_SALARY); // not in the page payload either
  const data = execFileSync("uv", ["run", "jf", "--root", workspace(), "local-data"], { cwd: REPO }).toString(); // masks, and never aborts
  expect(data).not.toContain(EXAMPLE_SALARY);
  expect(data).not.toContain("180,000");

  const jobsBefore = readdirSync(path.join(trackerDir(), "jobs")).length;
  await plant.getByTestId("cand-add").click();
  const outcome = page.getByTestId("cand-outcome");
  await expect(outcome).toContainText("url holds text the exports refuse; ignore this candidate instead");
  await expect(outcome.getByRole("alert")).toHaveAttribute("data-tone", "error");
  await expect(outcome).not.toContainText("Added to your tracker.");
  await expect(outcome).not.toContainText(EXAMPLE_SALARY);
  await expect(candRow(page, "Plant Co")).toHaveCount(1); // still waiting
  expect(readdirSync(path.join(trackerDir(), "jobs")).length).toBe(jobsBefore); // nothing was written
  expect(jobFolder("plant")).toBeUndefined();
  await shootBoth(page, "find-add-refused");

  // The route answers the same words, with a 4xx and no candidate text.
  const run = candidateRuns().find((name) => readFileSync(path.join(trackerDir(), "candidates", name, "candidates.json"), "utf8").includes("Plant Co"))!;
  const refused = await request.post("/api/candidates/decide", { data: { run, item: "c1", decision: "accept" }, headers: { origin: ORIGIN, "x-jf-csrf": csrf } });
  expect(refused.status()).toBe(422);
  const body = await refused.text();
  expect(body).toContain("exports refuse");
  expect(body).not.toContain(EXAMPLE_SALARY);

  // Ignore is the way out, with a reason.
  await plant.getByTestId("cand-reason-input").fill("Link is not usable");
  await plant.getByTestId("cand-ignore-company").click();
  await expect(outcome).toContainText("Ignored.");
  await expect(candRow(page, "Plant Co")).toHaveCount(0);
  await ignoredRow(page, "Plant Co").getByTestId("ignored-undo").click();
  await expect(page.getByTestId("ignored-outcome")).toContainText("Back on your radar");
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("an unreadable run and an unreadable ignore list each show a hint, and the readable rest stays", async ({ page }) => {
  const bad = path.join(trackerDir(), "candidates", "2026-10-26-find-deadbeef");
  const ignoredFile = path.join(trackerDir(), "ignored.yaml");
  const keep = readFileSync(ignoredFile, "utf8");
  mkdirSync(bad, { recursive: true });
  writeFileSync(path.join(bad, "candidates.json"), "{ this is not json");
  try {
    await page.goto("/find");
    await expect(page.getByTestId("cand-unreadable")).toContainText("Some results could not be read; run jf validate");
    await expect(page.getByTestId("cand-unreadable")).toHaveAttribute("data-tone", "warn");
    await expect(candRow(page, "Marlow Health")).toHaveCount(1); // the other runs are still there
    await expect(page.getByTestId("ignored-unreadable")).toHaveCount(0);
    await shootBoth(page, "find-unreadable-run");

    writeFileSync(ignoredFile, "entries: [this is: not valid\n");
    await page.goto("/find");
    await expect(page.getByTestId("ignored-unreadable")).toContainText("The ignore list could not be read; run jf validate");
    await expect(page.getByTestId("ignored-row")).toHaveCount(0);
    await expect(page.getByTestId("cand-unreadable")).toBeVisible();
    await shootBoth(page, "find-unreadable-both");
  } finally {
    writeFileSync(ignoredFile, keep);
    rmSync(bad, { recursive: true, force: true });
  }
  await page.goto("/find");
  await expect(page.getByTestId("cand-unreadable")).toHaveCount(0);
  await expect(page.getByTestId("ignored-unreadable")).toHaveCount(0);
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("the queue shows Needs an application link on a LinkedIn-only job that came from a candidate", async ({ page }) => {
  await page.goto("/find");
  await candRow(page, "Marlow Health").getByTestId("cand-add").click();
  await expect(page.getByTestId("cand-outcome")).toContainText("Added to your tracker.");
  const marlow = jobFolder("marlow");
  expect(marlow).toBeDefined();
  jf("set-status", marlow!, "scored"); // found jobs cannot go straight to pursue
  jf("set-status", marlow!, "pursue"); // the queue holds pursuing and tailored jobs
  try {
    expect(jfValidate()).toMatch(/no usable application link[\s\S]*0 problem\(s\), 1 warning/); // the very gap the queue card names
    await page.goto("/queue");
    const card = page.getByTestId("queue-card").filter({ hasText: "Marlow Health" });
    await expect(card).toContainText("Needs an application link");
    await expect(card.getByRole("link", { name: "Open application" })).toHaveCount(0);
    await expect(card.getByTestId("find-link")).toBeVisible(); // the LinkedIn-only card offers the link search (not pressed: it would start a billed run)
    await shootBoth(page, "queue-linkedin-only");
  } finally {
    jf("set-status", marlow!, "skip"); // leave the shared workspace without a warning for the tests that read validate output
  }
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("the Commit page lists the decided candidates file and the ignore list, and leaves a run's scratch files unticked", async ({ page }) => {
  const run = candidateRuns().find((name) => readFileSync(path.join(trackerDir(), "candidates", name, "candidates.json"), "utf8").includes("Zeta Labs"))!;
  const scratch = ["posting-1.json", "mail-1.txt", "link.txt"].map((name) => path.join(trackerDir(), "candidates", run, name));
  scratch.forEach((file) => writeFileSync(file, "scratch text a run wrote\n"));
  try {
    await page.goto("/commit");
    const files = page.getByTestId("commit-files");
    const decided = files.locator("li", { hasText: `tracker/candidates/${run}/candidates.json` });
    await expect(decided).toHaveCount(1);
    await expect(decided.getByRole("checkbox")).toBeChecked(); // the decisions are the owner's record
    for (const name of ["posting-1.json", "mail-1.txt", "link.txt"]) {
      const row = files.locator("li", { hasText: `tracker/candidates/${run}/${name}` });
      await expect(row).toHaveCount(1); // listed, so the owner can see it
      await expect(row.getByRole("checkbox")).not.toBeChecked(); // but not ticked to begin with
    }
    await expect(files.locator("li", { hasText: "tracker/ignored.yaml" })).toHaveCount(1);
    await expect(page.locator("main")).not.toContainText("scratch text a run wrote"); // names only
    await shootBoth(page, "commit-with-candidates");
  } finally {
    scratch.forEach((file) => rmSync(file, { force: true }));
  }
  expect(jfValidate()).toMatch(/^0 problem\(s\)/);
});

test("ext Find jobs: a page becomes one candidate through jf, no list carries its text, and the panel can ignore it", async () => {
  const ext = await extContext();
  const PAGE_TEXT = "PAGE-TEXT-E2E: we are hiring a VP of Platform in a hybrid team.";
  const ADDRESS = "https://careers.page-corp.example/jobs/9?job_ref=9";
  try {
    const refused = await ext.post("/api/ext/page-candidate", { data: { title: "VP", company: "Li Corp", url: "https://www.linkedin.com/jobs/view/1", text: PAGE_TEXT, confirm: true } });
    expect(refused.status()).toBe(422);
    const unconfirmed = await ext.post("/api/ext/page-candidate", { data: { title: "VP", company: "Page Corp", url: ADDRESS, text: PAGE_TEXT } });
    expect(unconfirmed.status()).toBe(400);

    const res = await ext.post("/api/ext/page-candidate", {
      data: { title: "VP Platform", company: "Page Corp", url: `${ADDRESS}&session=ABCDEFGHIJKLMNOPQRSTUVWXYZ#apply`, text: PAGE_TEXT, confirm: true },
    });
    const added = (await res.json()) as { ok: boolean; run: string; received: number };
    expect(res.status(), JSON.stringify(added)).toBe(200);
    expect(added).toMatchObject({ ok: true, received: 1 });
    const dir = path.join(workspace(), "tracker", "candidates", added.run);
    expect(existsSync(path.join(dir, "request.json"))).toBe(false); // the run folder was closed
    const stored = JSON.parse(readFileSync(path.join(dir, "candidates.json"), "utf8")) as { mode: string; via: string; items: { url: string; description: string; source: string }[] };
    expect(stored).toMatchObject({ mode: "page", via: "panel" });
    expect(stored.items[0]).toMatchObject({ source: "manual", description: PAGE_TEXT });
    expect(stored.items[0].url).not.toContain("session=");
    expect(jfValidate()).toMatch(/^0 problem\(s\)/);

    const list = await ext.post("/api/ext/candidates", { data: {} });
    const listText = await list.text();
    expect(list.status()).toBe(200);
    expect(listText).not.toContain("PAGE-TEXT-E2E");
    const runs = JSON.parse(listText) as { runs: { run: string; items: { id: string; company: string }[] }[] };
    const mine = runs.runs.find((r) => r.run === added.run);
    expect(mine?.items.map((i) => i.company)).toEqual(["Page Corp"]);
    const local = execFileSync("uv", ["run", "jf", "--root", workspace(), "local-data"], { cwd: REPO }).toString();
    expect(local).not.toContain("PAGE-TEXT-E2E");

    const decide = await ext.post("/api/ext/candidate-decide", { data: { run: added.run, item: mine?.items[0].id, decision: "ignore-posting", reason: "e2e", confirm: true } });
    expect(decide.status(), await decide.text()).toBe(200);
    const after = JSON.parse(await (await ext.post("/api/ext/candidates", { data: {} })).text()) as { runs: { run: string }[] };
    expect(after.runs.some((r) => r.run === added.run)).toBe(false);
    expect(jfValidate()).toMatch(/^0 problem\(s\)/);

    // Another page the same day goes into the same page run: a click does not mint a folder of its own.
    const second = await ext.post("/api/ext/page-candidate", { data: { title: "VP Data", company: "Data Corp", url: "https://careers.data-corp.example/jobs/3", text: PAGE_TEXT, confirm: true } });
    expect(((await second.json()) as { run: string }).run).toBe(added.run);
    const folders = execFileSync("ls", [path.join(workspace(), "tracker", "candidates")]).toString().split("\n").filter((n) => n.includes(`-find-`));
    expect(folders.filter((n) => n === added.run)).toHaveLength(1);
    expect(jfValidate()).toMatch(/^0 problem\(s\)/);
  } finally {
    await ext.dispose();
  }
});

// ---- the Doctor page. The free checks run for real against the example workspace (no `claude` starts); the billed button is only looked at.

const DOCTOR_LINK_TOKEN = "e2eDoctorLinkToken_abcdef";

test("the Doctor page lists checks and never shows a token", async ({ page, request }) => {
  // A company link makes the Doctor build a row for it; its token must reach neither the markup nor the page's own data.
  const file = path.join(workspace(), "tracker", "links.yaml");
  const original = existsSync(file) ? readFileSync(file, "utf8") : null; // put back exactly what was there
  writeFileSync(file, `links:\n- token: ${DOCTOR_LINK_TOKEN}\n  kind: company\n  job: ${JOBS.applied}\n  alias: Brightline\n  intro: x\n  created: 2026-10-21\n  revoked: null\n`);
  try {
    const fresh = await request.get("/api/doctor?refresh=1"); // the checks are kept for a minute: read the link rows now
    expect(fresh.status()).toBe(200);
    const response = await page.goto("/doctor");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Doctor", level: 1 })).toBeVisible();
    await expect(page.getByTestId("doctor-table")).toBeVisible();
    await expect(page.getByTestId("doctor-row-uv")).toBeVisible();
    await expect(page.getByTestId("doctor-row-links")).toBeVisible();
    await expect(page.getByTestId("doctor-row-links:general")).toBeVisible();
    await expect(page.getByTestId(`doctor-row-links:${JOBS.applied}`)).toBeVisible();
    await expect(page.getByTestId("doctor-run")).toBeVisible();
    await expect(page.getByTestId("doctor-daily")).toContainText("once a day");
    const nav = page.getByRole("navigation", { name: "Local manager" });
    await expect(nav.getByRole("link", { name: "Doctor" })).toHaveAttribute("aria-current", "page");
    for (const html of [await page.content(), await (await request.get("/doctor")).text(), await (await request.get("/api/doctor")).text()]) {
      expect(html).not.toContain(pairingToken());
      expect(html).not.toContain(DOCTOR_LINK_TOKEN);
      expect(html).not.toContain(EXAMPLE_SALARY);
    }
    // Check again re-reads the checks in place.
    await page.getByTestId("doctor-refresh").click();
    await expect(page.getByTestId("doctor-refresh")).toBeEnabled();
    await expect(page.getByTestId("doctor-row-uv")).toBeVisible();
    expect(await page.content()).not.toContain(DOCTOR_LINK_TOKEN);
  } finally {
    if (original === null) rmSync(file, { force: true });
    else writeFileSync(file, original);
    await request.get("/api/doctor?refresh=1"); // leave no link rows in the kept checks
  }
});

test("with the Doctor link the sticky header is never taller than the scroll padding, at every phone width", async ({ page }) => {
  const seen: string[] = [];
  for (const width of [320, 340, 375, 400, 401, 420, 480, 560, 640, 641, 700, 760, 800, 860, 900, 960, 1024, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/doctor");
    const { header, padding } = await page.evaluate(() => ({
      header: document.querySelector("header.lm-nav")!.getBoundingClientRect().height,
      padding: parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop),
    }));
    seen.push(`${width}:${Math.round(header)}/${Math.round(padding)}`);
    expect(padding, `scroll padding at ${width}px (widths seen so far: ${seen.join(" ")})`).toBeGreaterThanOrEqual(header);
  }
});

// Looked at by a person at the end of the polish wave's sixth stage (the folder is gitignored).
test("wave W6 screens: the Doctor page in Light and Dark", async ({ page }) => {
  const dir = path.join(SCRATCH, "wave-screens");
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.goto("/doctor");
    await expect(page.getByTestId("doctor-table")).toBeVisible();
    await page.screenshot({ path: path.join(dir, `doctor-${scheme}.png`), fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 375, height: 812 });
  for (const [url, name] of [["/doctor", "doctor-phone"], ["/", "dashboard-phone"]] as const) {
    await page.goto(url);
    await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: false });
    // The sticky header must not hide the first heading, and the page must not scroll sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

// The explainers (polish wave, W8.1): an info button on every section heading, and a drawer that opens, closes three ways and gives focus back.
const EXPLAINED_PAGES = ["/", "/queue", "/bank", "/pair", "/find", "/doctor", "/commit", "/contacts", `/jobs/${JOBS.applied}`, `/jobs/${JOBS.tailored}`];

test("every section heading has an info button whose drawer opens and closes", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  for (const url of EXPLAINED_PAGES) {
    await page.goto(url);
    // Every heading of a section sits beside an info button (a page title in a title row, a section or fold in its own header or summary).
    const bare = await page.evaluate(() => {
      const heads = [...document.querySelectorAll("main .block-head > h2, main .fold-title > h2, main .lm-section-head > h2, main .title-row > h1")];
      return heads.filter((h) => h.parentElement?.querySelector(":scope > .info-btn") === null).map((h) => h.textContent);
    });
    expect(bare, `${url}: headings without an info button`).toEqual([]);
    const buttons = page.getByTestId("info-button");
    const count = await buttons.count();
    expect(count, `${url}: info buttons`).toBeGreaterThan(0);
    for (let i = 0; i < count; i += 1) {
      const button = buttons.nth(i);
      await button.scrollIntoViewIfNeeded();
      await button.click();
      const drawer = page.locator("dialog.explainer-drawer[open]");
      await expect(drawer, `${url} #${i}`).toBeVisible();
      await expect(drawer.getByRole("heading", { level: 3 })).toHaveText(["What this is", "Where the data comes from", "Buttons"]);
      const name = await drawer.getAttribute("aria-labelledby");
      expect(await page.locator(`[id="${name}"]`).textContent()).not.toBe("");
      expect(await drawer.innerText(), `${url} #${i}`).not.toMatch(/undefined|\[object/);
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      await expect(button, `${url} #${i}: focus returns to the button`).toBeFocused();
    }
  }
});

test("the drawer closes with Close and with a click on the page beside it, and an info button in a fold does not toggle the fold", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto("/");
  const needs = page.getByTestId("needs-action");
  const button = needs.getByTestId("info-button");
  await button.click();
  const drawer = page.locator("dialog.explainer-drawer[open]");
  await expect(drawer.getByRole("heading", { level: 2, name: "Needs action now" })).toBeVisible();
  await expect(drawer).toContainText("Dismiss");
  await drawer.getByRole("button", { name: "Close" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(button).toBeFocused();

  await button.click();
  await expect(drawer).toBeVisible();
  await page.mouse.click(40, 450); // the dimmed page to the left of the drawer
  await expect(drawer).toHaveCount(0);
  await expect(button).toBeFocused();

  const fold = page.getByTestId("all-jobs");
  expect(await fold.getAttribute("open")).toBeNull();
  await fold.getByTestId("info-button").click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await fold.getAttribute("open"), "the fold stayed closed").toBeNull();
});

// Looked at by a person at the end of the polish wave's eighth stage (the folder is gitignored).
test("wave W8 screens: the drawer in Light, Dark and on a phone", async ({ page }) => {
  const dir = path.join(SCRATCH, "wave-screens");
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.goto("/");
    await page.getByTestId("needs-action").getByTestId("info-button").click();
    await expect(page.locator("dialog.explainer-drawer[open]")).toBeVisible();
    await page.screenshot({ path: path.join(dir, `drawer-${scheme}.png`) });
    await page.keyboard.press("Escape");
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await page.getByTestId("needs-action").getByTestId("info-button").click();
  const drawer = page.locator("dialog.explainer-drawer[open]");
  await expect(drawer).toBeVisible();
  const box = await drawer.boundingBox();
  expect(Math.round(box?.width ?? 0), "a full-width sheet on a phone").toBe(375);
  await page.screenshot({ path: path.join(dir, "drawer-phone.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

// ---- the Dismiss form's standard reasons and its stage box, and Check email on a Needs action row. No `claude` is on the rig, so the button is only looked at.
test("Dismiss on Needs action: standard reasons fill the Reason, the stage box rides with a dismissal, and Check email sits on the row", async ({ page }) => {
  const dir = path.join(SCRATCH, "dismiss-presets");
  mkdirSync(dir, { recursive: true });
  const jobFile = path.join(workspace(), "tracker", "jobs", JOBS.applied, "job.md");
  const before = readFileSync(jobFile, "utf8");
  try {
    makeOverdue(JOBS.applied);
    await page.setViewportSize({ width: 1100, height: 900 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.goto("/");
      const row = page.getByTestId("needs-action").locator("li", { hasText: "Brightline" });
      await row.getByRole("button", { name: "Dismiss", exact: true }).click();
      const form = row.getByRole("form", { name: "Dismiss this reminder" });
      const chips = form.getByRole("group", { name: "Common situations" }).getByRole("button");
      await expect(chips).toHaveText(["No response", "Got a rejection", "I withdrew"]);
      await expect(form.getByLabel("Reason")).toHaveValue("");
      await expect(form.getByRole("checkbox")).toHaveCount(0); // no chip, no stage box

      await chips.nth(1).click();
      await expect(form.getByLabel("Reason")).toHaveValue("Got a rejection");
      await expect(chips.nth(1)).toHaveAttribute("aria-pressed", "true");
      await expect(form.getByRole("checkbox", { name: "Also mark as rejected" })).toBeChecked();
      await expect(form.getByTestId("dismiss-final-note")).toHaveText("Rejected is final: it cannot be changed back.");
      await expect(form.getByRole("button", { name: "Dismiss and mark rejected" })).toBeVisible();
      // Check email is on the row next to Add to calendar, and says why it cannot run here.
      await expect(row.getByTestId("check-email-run")).toBeDisabled();
      await expect(row.getByTestId("check-email-unavailable")).toBeVisible();
      await expect(row.getByRole("button", { name: "Add to calendar" })).toBeVisible();
      await page.screenshot({ path: path.join(dir, `dismiss-form-${scheme}.png`), fullPage: true });
    }

    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.goto("/");
    const row = page.getByTestId("needs-action").locator("li", { hasText: "Brightline" });
    await row.getByRole("button", { name: "Dismiss", exact: true }).click();
    const form = row.getByRole("form", { name: "Dismiss this reminder" });
    await form.getByRole("button", { name: "No response" }).click();
    await expect(form.getByLabel("Reason")).toHaveValue("No response");
    await expect(form.getByRole("checkbox", { name: "Also mark as no reply" })).toBeChecked();
    await expect(form.getByTestId("dismiss-final-note")).toHaveCount(0); // no reply can still move on
    await form.getByLabel("Reason").fill("No response after two weeks"); // the text stays editable
    await form.getByRole("button", { name: "Dismiss and mark no reply" }).click();
    await expect(page.getByTestId("needs-action").locator("li", { hasText: "Brightline" })).toHaveCount(0);

    await page.goto(`/jobs/${JOBS.applied}`);
    await expect(page.locator(".lm-job-meta .chip").first()).toContainText("no reply");
    const history = page.getByTestId("history");
    await expect(history.locator("li[data-kind='dismissed']").first()).toContainText("No response after two weeks");
    await expect(history.locator("li[data-kind='status']").first()).toContainText("No response after two weeks");
    // A dismissal that also moved the stage cannot be undone: the dismissed list offers no Undo for it.
    await page.goto("/");
    const fold = page.getByTestId("dismissed-list");
    await fold.locator("summary").click();
    const entry = fold.locator("li", { hasText: "Brightline" });
    await expect(entry).toContainText("No response after two weeks");
    await expect(entry.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
    expect(jfValidate()).toMatch(/^0 problem\(s\)/m); // m: a worktree without the git-ignored private-comp.md prints a warning line first
  } finally {
    writeFileSync(jobFile, before);
  }
});

test("Dismiss with the stage box unticked changes the reminder only", async ({ page }) => {
  const jobFile = path.join(workspace(), "tracker", "jobs", JOBS.applied, "job.md");
  const before = readFileSync(jobFile, "utf8");
  try {
    makeOverdue(JOBS.applied);
    await page.goto("/");
    const row = page.getByTestId("needs-action").locator("li", { hasText: "Brightline" });
    await row.getByRole("button", { name: "Dismiss", exact: true }).click();
    const form = row.getByRole("form", { name: "Dismiss this reminder" });
    await form.getByRole("button", { name: "I withdrew" }).click();
    await form.getByRole("checkbox", { name: "Also mark as withdrawn" }).uncheck();
    await expect(form.getByTestId("dismiss-final-note")).toHaveCount(0);
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("needs-action").locator("li", { hasText: "Brightline" })).toHaveCount(0);
    await page.goto(`/jobs/${JOBS.applied}`);
    await expect(page.locator(".lm-job-meta .chip").first()).not.toContainText("withdrawn");
    await expect(page.getByTestId("history").locator("li[data-kind='status']", { hasText: "I withdrew" })).toHaveCount(0);
  } finally {
    writeFileSync(jobFile, before);
  }
});
