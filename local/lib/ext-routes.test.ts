import { describe, expect, it } from "vitest";
import * as file from "../app/api/ext/file/route";
import * as formPlanCancel from "../app/api/ext/form-plan-cancel/route";
import * as formPlanEdit from "../app/api/ext/form-plan-edit/route";
import * as formPlan from "../app/api/ext/form-plan/route";
import * as formPlanStatus from "../app/api/ext/form-plan-status/route";
import * as formPlanValues from "../app/api/ext/form-plan-values/route";
import * as jobs from "../app/api/ext/jobs/route";
import * as linkCheck from "../app/api/ext/link-check/route";
import * as ping from "../app/api/ext/ping/route";

// The panel sends ping, jobs and file as POST: Chrome omits `Origin` on a cross-origin GET when the extension holds host
// access to the tab it is looking at (the local manager's own tab), and the server's origin gate would answer 403.
describe("extension routes that the panel POSTs", () => {
  it.each([["ping", ping], ["jobs", jobs], ["file", file]] as const)("%s answers GET (compat), POST and the preflight", (_name, route) => {
    expect(typeof route.GET).toBe("function");
    expect(typeof route.POST).toBe("function");
    expect(typeof route.OPTIONS).toBe("function");
  });

  it("link-check answers POST and the preflight only (a state check is never a GET)", () => {
    expect(typeof linkCheck.POST).toBe("function");
    expect(typeof linkCheck.OPTIONS).toBe("function");
    expect((linkCheck as Record<string, unknown>).GET).toBeUndefined();
  });

  it.each([["form-plan", formPlan], ["form-plan-status", formPlanStatus], ["form-plan-edit", formPlanEdit], ["form-plan-values", formPlanValues], ["form-plan-cancel", formPlanCancel]] as const)(
    "%s answers POST and the preflight only (it starts or reads a plan, never a GET)",
    (_name, route) => {
      expect(typeof route.POST).toBe("function");
      expect(typeof route.OPTIONS).toBe("function");
      expect((route as Record<string, unknown>).GET).toBeUndefined();
    },
  );
});
