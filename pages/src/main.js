import '@fontsource/big-shoulders-display/700';
import '@fontsource/big-shoulders-display/900';
import '@fontsource/atkinson-hyperlegible/400';
import '@fontsource/atkinson-hyperlegible/700';
import './style.css';
import { TOOLS, toolPaths } from './tools.js';

const $ = (s) => document.querySelector(s);
const svgTool = (t) => `<g data-tool="${t.id}" transform="translate(${t.x} ${t.y}) rotate(${t.rot})">${toolPaths(t)}</g>`;

// Fallback and phone board: the same outlines, flat.
$('#flat').innerHTML = TOOLS.map(svgTool).join('');
const wide = matchMedia('(min-width: 900px)');
const fitFlat = () => $('#flat').setAttribute('viewBox', wide.matches ? '0 0 1600 900' : '560 40 1040 820');
fitFlat();

const card = $('#card');
let board3d = null;
// Each text slot also holds every tool's text, invisible, in the same grid cell. The slot is then as tall as its
// longest tool at any width, so choosing a tool moves nothing on the page.
const slots = ['name', 'object', 'does', 'needs', 'change'].map((key) => {
  const el = card.querySelector(`.c-${key}`);
  const live = document.createElement('span');
  const ghosts = TOOLS.map((t) => {
    const ghost = document.createElement('span');
    ghost.className = 'slot-ghost';
    ghost.textContent = t[key];
    return ghost;
  });
  el.classList.add('slot');
  el.append(live, ...ghosts);
  return { key, live };
});
function pick(id, { push = true } = {}) {
  const t = TOOLS.find((x) => x.id === id) ?? TOOLS[0];
  slots.forEach(({ key, live }) => { live.textContent = t[key]; });
  document.querySelectorAll('[data-pick]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pick === t.id)));
  document.querySelectorAll('#flat g').forEach((g) => g.classList.toggle('on', g.dataset.tool === t.id));
  board3d?.lift(t.id);
  if (push) history.replaceState(null, '', `#${t.id}`);
}
TOOLS.forEach((t) => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'tape'; b.dataset.pick = t.id; b.textContent = t.name;
  b.setAttribute('aria-pressed', 'false');
  b.addEventListener('click', () => { pick(t.id); if (!wide.matches) card.scrollIntoView({ block: 'nearest' }); });
  $('#tape').append(b);
});
$('#flat').addEventListener('click', (e) => { const g = e.target.closest('g[data-tool]'); if (g) { pick(g.dataset.tool); if (!wide.matches) card.scrollIntoView({ block: 'nearest' }); } });

const hash = location.hash.slice(1);
const start = TOOLS.some((t) => t.id === hash) ? hash : 'tailor';
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const hasGl = (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })();
pick(start, { push: false });
function mount3d() {
  if (board3d || !hasGl || !wide.matches) return;
  import('./board3d.js').then(({ mountBoard }) => {
    board3d = mountBoard($('#board'), { onPick: pick, reduced });
    document.documentElement.classList.add('has-3d');
    board3d.lift(TOOLS.some((t) => t.id === location.hash.slice(1)) ? location.hash.slice(1) : start);
  }).catch((err) => console.error('3D board failed; keeping the flat board', err));
}
mount3d();
wide.addEventListener('change', () => { fitFlat(); mount3d(); });
addEventListener('hashchange', () => { if (TOOLS.some((t) => t.id === location.hash.slice(1))) pick(location.hash.slice(1), { push: false }); });

// A painted outline marks each lower section, so the wall carries on past the first screen.
document.querySelectorAll('section[data-mark]').forEach((sec) => {
  const t = TOOLS.find((x) => x.id === sec.dataset.mark);
  sec.insertAdjacentHTML('afterbegin', `<svg class="mark" viewBox="-200 -200 400 400" aria-hidden="true">${toolPaths(t)}</svg>`);
});

// How much of it: each stop adds tools and says what that costs you.
const BENCH = ['tracker', 'cli', 'manager', 'panel', 'find', 'guard'];
const STOPS = [
  { label: 'Just the records', tools: ['tracker', 'cli'], text: 'A validated job tracker in plain files. No browser, no AI.', needs: 'uv and git. Free.' },
  { label: 'Add the bench', tools: BENCH, text: 'The daily view, form filling from exact answers you wrote, and company board searches run from the CLI. Still no model.', needs: 'Node and Chrome. Free.' },
  { label: 'Add drafting', tools: [...BENCH, 'score', 'tailor'], text: 'Scoring and tailored documents, each headless run contained and capped.', needs: 'Claude usage, billed to you. Attaching the documents through the tool waits on a live Cloudflare link.' },
  { label: 'The whole wall', tools: TOOLS.map((t) => t.id), text: 'Agent skills, email sweeps that draft and never send, and per-company case-study links.', needs: 'Claude usage, a Gmail connector, and Cloudflare for the links.' },
];
$('#mini').innerHTML = TOOLS.map(svgTool).join('');
function stop(n) {
  const s = STOPS[n];
  $('#stop-label').textContent = s.label; $('#stop-text').textContent = s.text; $('#stop-needs').textContent = s.needs;
  document.querySelectorAll('#mini g').forEach((g) => g.classList.toggle('on', s.tools.includes(g.dataset.tool)));
  $('#range').setAttribute('aria-valuetext', s.label);
}
$('#range').addEventListener('input', (e) => stop(Number(e.target.value)));
stop(0);
