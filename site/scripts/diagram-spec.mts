// Builds the make-diagram spec for the case pages' "How it works" diagram.
// Content comes only from site/content/diagram/diagram.json (guarded outbound text) and the replay lines in lib/replay.ts,
// so the spec adds no new copy. Run through `npm run diagram` (see docs/site/runbook.md).
// An optional first argument names another content folder (the template overlay's site/content); the default is ../content.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { stageReplay } from "../lib/replay.ts";

const CONTENT = process.argv[2] ? pathToFileURL(resolve(process.argv[2]) + "/") : new URL("../content/", import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, CONTENT), "utf8"));
const source = read("diagram/diagram.json");
const replay = read("replay.json");
const OUT = new URL("diagram/how-it-works.diagram.json", CONTENT);

// make-diagram node kinds, by diagram.json node id. Presentation only.
const KIND: Record<string, string> = {
  sources: "external", score: "function", facts: "database", tailor: "function", guard: "gateway",
  review: "service", human: "user", tracker: "database", export: "function", page: "client",
};

type SrcNode = { id: string; label: string; detail: string; group?: string; tone?: string };
type SrcEdge = { from: string; to: string; label: string; style?: string };
type SrcBeat = { title: string; caption: string; from?: string; to?: string; whole?: boolean };

const nodes = (source.nodes as SrcNode[]).map((n) => ({
  id: n.id,
  label: n.label,
  kind: KIND[n.id] ?? "service",
  detail: n.detail,
  ...(n.group ? { group: n.group } : {}),
  ...(n.tone === "accent" ? { tone: "accent" } : {}),
}));

const edges = (source.edges as SrcEdge[]).map((e) => ({
  from: e.from,
  to: e.to,
  label: e.label,
  ...(e.style === "dashed" ? { style: "dashed" } : {}),
}));

const overview = (source.beats as SrcBeat[]).map((b) =>
  b.whole
    ? { title: b.title, caption: b.caption, focus: nodes.map((n) => n.id) }
    : { title: b.title, caption: b.caption, from: b.from, to: b.to },
);

// The example run: one beat per edge whose source stage has a replay line, captioned with that line.
const lines = stageReplay(replay);
const run = (source.edges as SrcEdge[])
  .filter((e) => lines[e.from])
  .map((e) => ({ title: `${nodes.find((n) => n.id === e.from)!.label}`, caption: lines[e.from], from: e.from, to: e.to }));

const spec = {
  title: source.title,
  subtitle: "Play a story, or click any box to read what it does.",
  type: "architecture",
  theme: "paper",
  direction: "down",
  autoplay: true,
  groups: source.groups,
  nodes,
  edges,
  stories: [
    { id: "system", title: "The system", beats: overview },
    { id: "run", title: "Example run", beats: run },
  ],
};

writeFileSync(OUT, `${JSON.stringify(spec, null, 2)}\n`);
console.log(`wrote ${OUT.pathname}: ${nodes.length} nodes, ${edges.length} edges, ${overview.length}+${run.length} beats`);
