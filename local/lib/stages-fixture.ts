import type { Enums } from "./types";

// A copy of what `jf local-data` emits; data.test.ts checks the real command against the same shape.
const TRANSITIONS: Record<string, string[]> = {
  found: ["scored", "skip"],
  scored: ["pursue", "scored", "skip"],
  skip: ["pursue"],
  pursue: ["screen", "skip", "tailored", "withdrawn"],
  tailored: ["applied", "screen", "withdrawn"],
  applied: ["ghosted", "interview", "rejected", "screen", "withdrawn"],
  screen: ["interview", "rejected", "withdrawn"],
  interview: ["interview", "offer", "rejected", "withdrawn"],
  offer: ["accepted", "declined", "withdrawn"],
  ghosted: ["interview", "rejected", "screen"],
  accepted: [], declined: [], rejected: [], withdrawn: [],
};

export const ENUMS: Enums = {
  statuses: Object.keys(TRANSITIONS),
  channels: ["email"],
  apply_methods: ["ats"],
  stages: [
    { id: "found", label: "Found", statuses: ["found", "scored"], advance: { kind: "status", status: "pursue", blocked: "Score it first." }, quiet: ["pursue", "skip"], by_hand: "Setting this by hand means scoring is skipped." },
    { id: "pursuing", label: "Pursuing", statuses: ["pursue", "tailored"], advance: { kind: "blocked", note: "Approve the documents first. Once the job is tailored, record the application from the panel after you submit it, or with Record application, which shows here once the job is tailored." }, quiet: ["skip", "withdrawn"], by_hand: "Setting this by hand means the application record is skipped, and so are the tailoring and approval steps." },
    { id: "applied", label: "Applied", statuses: ["applied", "ghosted"], advance: { kind: "status", status: "screen", blocked: "Not available from this status." }, quiet: null, by_hand: null },
    { id: "interviewing", label: "Interviewing", statuses: ["screen", "interview", "offer"], advance: { kind: "menu", stage: "closed" }, quiet: null, by_hand: null },
    { id: "closed", label: "Closed", statuses: ["accepted", "declined", "rejected", "withdrawn", "skip"], advance: { kind: "end" }, quiet: null, by_hand: null },
  ],
  status_labels: { ghosted: "no reply", offer: "Offer" },
  transitions: TRANSITIONS,
};
