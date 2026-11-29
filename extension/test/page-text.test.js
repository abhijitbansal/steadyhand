import { afterEach, describe, expect, it } from "vitest";
import { createPage } from "../src/page.js";
import { LINKEDIN_HOSTS, NOT_LINKEDIN_HOSTS } from "./linkedin-hosts.js";

// "Add this page as a job" reads the page's text. The injected function checks its own host first, so even a stale address cannot make it read a
// LinkedIn page. It runs inside the page and cannot import the rule, so this test runs it over the table every copy of the rule shares.

const PAGE_TEXT = "The role leads the platform team.";

/** An api whose executeScript runs the injected function against a page on `host`, the way Chrome would. */
function apiOnHost(host) {
  return {
    scripting: {
      executeScript: async ({ func, args }) => {
        globalThis.location = { hostname: host };
        globalThis.document = { body: { innerText: PAGE_TEXT } };
        try {
          return [{ result: func(...args) }];
        } finally {
          delete globalThis.location;
          delete globalThis.document;
        }
      },
    },
    permissions: { request: async () => true },
  };
}

const readOn = (host) => createPage(apiOnHost(host), { id: 7, url: "https://jobs.example.com/vp" }).readText();

afterEach(() => {
  delete globalThis.location;
  delete globalThis.document;
});

describe("page.js readText on a host", () => {
  it.each(LINKEDIN_HOSTS)("reads nothing on %s", async (host) => {
    expect(await readOn(host)).toBeNull();
  });

  it.each(NOT_LINKEDIN_HOSTS.filter((host) => /^[a-z0-9.-]+$/.test(host) && host !== "." && host !== ""))("reads the text on %s", async (host) => {
    expect(await readOn(host)).toBe(PAGE_TEXT);
  });
});
