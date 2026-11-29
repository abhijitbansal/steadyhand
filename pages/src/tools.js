// The one source for every tool: the same outlines draw the painted shadows, the 3D objects and the flat board.
// `m` picks the 3D material; `h` is the part's thickness; `z` lifts it off the part beneath.
const ticks = (x, from, to, step, long) => {
  let d = '';
  for (let y = from; y <= to; y += step) {
    const w = (y - from) % (step * 5) === 0 ? long : long * .55;
    d += `M${x} ${y} L${x + w} ${y} L${x + w} ${y + 1.6} L${x} ${y + 1.6} Z `;
  }
  return d.trim();
};
const bits = [-124, -74, -24, 26, 76].map((y) => ({ m: 'steel', h: 10, z: 12, d: `M-10 ${y} L10 ${y} L14 ${y + 8} L14 ${y + 24} L10 ${y + 32} L-10 ${y + 32} L-14 ${y + 24} L-14 ${y + 8} Z` }));
const lines = [-52, -28, -4, 20, 44, 68].map((y, i) => ({ m: 'dark', h: 1, z: 8, d: `M-58 ${y} L${i % 2 ? 42 : 58} ${y} L${i % 2 ? 42 : 58} ${y + 4} L-58 ${y + 4} Z` }));

export const TOOLS = [
  { id: 'tailor', object: 'Shears', name: 'Tailor', x: 760, y: 250, rot: -18, needs: 'Claude usage for the draft. Finalizing is free, and renders the PDF in Chrome.',
    does: 'A contained run drafts a resume, cover note and supporting files for one job, from your fact sheet. A separate command guards them and renders the PDF.',
    change: '.agents/skills/jf-tailor/', parts: [
      { m: 'steel', h: 5, d: 'M-5 -172 Q-23 -90 -18 -8 L2 30 L12 2 Q9 -100 -5 -172 Z' },
      { m: 'steel', h: 5, z: 5, d: 'M9 -168 Q28 -88 22 -6 L-4 32 L-13 4 Q-7 -100 9 -168 Z' },
      { m: 'rubber', h: 11, d: 'M-15 26 L5 26 L-4 46 L-20 46 Z M-50 76 a31 40 0 1 0 62 0 a31 40 0 1 0 -62 0 Z M-35 76 a16 25 0 1 1 32 0 a16 25 0 1 1 -32 0 Z' },
      { m: 'rubber', h: 11, d: 'M0 26 L18 26 L26 46 L10 46 Z M8 76 a31 40 0 1 0 62 0 a31 40 0 1 0 -62 0 Z M23 76 a16 25 0 1 1 32 0 a16 25 0 1 1 -32 0 Z' },
      { m: 'brass', h: 4, z: 10, d: 'M-6 8 a8 8 0 1 0 16 0 a8 8 0 1 0 -16 0 Z' } ] },
  { id: 'find', object: 'Hand lens', name: 'Find', x: 985, y: 215, rot: 14, needs: 'Company boards from the CLI: free, no model. Anything else: Claude usage.',
    does: 'Searches alert emails, Greenhouse, Lever and Ashby boards, and the web. Results land as candidates for review. Nothing becomes a job until you add it.',
    change: 'research/companies.yaml', parts: [
      { m: 'glass', h: 3, d: 'M-58 -62 a58 58 0 1 0 116 0 a58 58 0 1 0 -116 0 Z' },
      { m: 'brass', h: 10, d: 'M-72 -62 a72 72 0 1 0 144 0 a72 72 0 1 0 -144 0 Z M-56 -62 a56 56 0 1 1 112 0 a56 56 0 1 1 -112 0 Z' },
      { m: 'brass', h: 12, d: 'M-11 8 L11 8 L13 36 L-13 36 Z' },
      { m: 'wood', h: 18, d: 'M-13 36 L13 36 L18 145 a18 12 0 0 1 -36 0 Z' } ] },
  { id: 'score', object: 'Calipers', name: 'Score', x: 1190, y: 245, rot: 0, needs: 'Claude usage for the judgement. The posted-range check is local.',
    does: 'Five subscores and a band, with a deterministic check of the posted range that needs no model. You decide to pursue or skip.',
    change: '.agents/skills/jf-score/', parts: [
      { m: 'steel', h: 5, d: 'M-14 -165 L14 -165 L14 170 L-14 170 Z' },
      { m: 'dark', h: 1, z: 5, d: ticks(-12, -110, 160, 9, 14) },
      { m: 'steel', h: 6, d: 'M14 -165 L88 -165 L88 -152 L42 -122 L14 -122 Z' },
      { m: 'alu', h: 9, z: 5, d: 'M-20 -60 L20 -60 L20 -14 L88 -14 L88 -1 L42 30 L-20 30 Z' },
      { m: 'brass', h: 5, z: 14, d: 'M-7 44 a7 7 0 1 0 14 0 a7 7 0 1 0 -14 0 Z' } ] },
  { id: 'guard', object: 'Padlock', name: 'Guard', x: 1400, y: 210, rot: 0, needs: 'Nothing extra. It runs locally and is free.',
    does: 'Checks outbound text against your list of confidential terms. Project rules also deny submit clicks and sending mail. The guards have tests that feed them bad input.',
    change: 'profile/confidential-terms.txt', parts: [
      { m: 'steel', h: 12, d: 'M-46 -18 L-46 -70 a46 46 0 0 1 92 0 L46 -18 L30 -18 L30 -70 a30 30 0 0 0 -60 0 L-30 -18 Z' },
      { m: 'brass', h: 26, d: 'M-68 -22 L68 -22 L72 -14 L72 88 L66 96 L-66 96 L-72 88 L-72 -14 Z' },
      { m: 'dark', h: 2, z: 26, d: 'M-9 18 a9 9 0 1 0 18 0 a9 9 0 1 0 -18 0 Z M-4 22 L4 22 L6 58 L-6 58 Z' } ] },
  { id: 'cli', object: 'Spanner', name: 'jf CLI', x: 745, y: 630, rot: 22, needs: 'uv and Python. Local and free.',
    does: 'Every write to the tracker goes through it and is validated. Exit codes are stable, so scripts can branch on them.',
    change: 'jobfinder/cli.py', parts: [
      { m: 'steel', h: 9, d: 'M-15 -96 L-42 -140 L-30 -176 L-12 -144 L12 -144 L30 -176 L42 -140 L15 -96 L12 118 a33 33 0 1 1 -24 0 Z M-16 148 a16 16 0 1 0 32 0 a16 16 0 1 0 -32 0 Z' } ] },
  { id: 'tracker', object: 'Clipboard', name: 'Tracker', x: 975, y: 640, rot: -5, needs: 'Nothing beyond the CLI. It is plain files in git.',
    does: 'One folder per job: posting, documents, messages and history, in Markdown and YAML you can read and diff. The index is generated.',
    change: 'tracker/', parts: [
      { m: 'board', h: 5, d: 'M-86 -118 L86 -118 L92 -112 L92 128 L86 134 L-86 134 L-92 128 L-92 -112 Z' },
      { m: 'paper', h: 2, z: 5, d: 'M-74 -92 L74 -92 L74 120 L-74 120 Z' },
      ...lines,
      { m: 'steel', h: 9, z: 7, d: 'M-38 -128 L38 -128 L46 -100 L46 -84 L-46 -84 L-46 -100 Z' } ] },
  { id: 'panel', object: 'Filling knife', name: 'Side panel', x: 1175, y: 650, rot: 8, needs: 'Chrome with Developer mode, paired to the manager. The extension is loaded unpacked.',
    does: 'On an application page it fills exact answer-bank matches and attaches your files. You read it and press Submit yourself.',
    change: 'extension/', parts: [
      { m: 'steel', h: 2, d: 'M-58 -172 L58 -172 L60 -164 L20 -30 L-20 -30 L-60 -164 Z' },
      { m: 'brass', h: 12, d: 'M-20 -34 L20 -34 L22 -6 L-22 -6 Z' },
      { m: 'wood', h: 20, d: 'M-22 -6 L22 -6 L28 138 a28 16 0 0 1 -56 0 Z' },
      { m: 'brass', h: 3, z: 20, d: 'M-6 20 a6 6 0 1 0 12 0 a6 6 0 1 0 -12 0 Z' },
      { m: 'brass', h: 3, z: 20, d: 'M-6 62 a6 6 0 1 0 12 0 a6 6 0 1 0 -12 0 Z' } ] },
  { id: 'manager', object: 'Spirit level', name: 'Manager', x: 1340, y: 640, rot: 90, needs: 'Node. It runs on 127.0.0.1 and is never deployed.',
    does: 'The daily view in your browser: queue, stages, reminders, candidates, answer bank and a health page.',
    change: 'local/', parts: [
      { m: 'alu', h: 20, d: 'M-150 -30 L150 -30 L150 30 L-150 30 Z M-44 -13 L-44 13 L44 13 L44 -13 Z' },
      { m: 'vial', h: 8, d: 'M-42 -11 L42 -11 L42 11 L-42 11 Z' },
      { m: 'dark', h: 8, z: 20, d: 'M-164 -33 L-150 -33 L-150 33 L-164 33 Z' },
      { m: 'dark', h: 8, z: 20, d: 'M150 -33 L164 -33 L164 33 L150 33 Z' } ] },
  { id: 'skills', object: 'Bit set', name: 'Skills', x: 1490, y: 640, rot: 0, needs: 'An agent that can read the skill. Some need Chrome or Gmail tools.',
    does: 'Plain Markdown procedures, one per job: apply recipes per ATS, email sweeps, outreach. Swap them, edit them or write your own.',
    change: '.agents/skills/', parts: [
      { m: 'rubber', h: 12, d: 'M-34 -142 L34 -142 L38 -136 L38 136 L34 142 L-34 142 L-38 136 L-38 -136 Z' },
      ...bits ] },
];
export const toolPaths = (t) => t.parts.map((p) => `<path fill-rule="evenodd" d="${p.d}"/>`).join('');
