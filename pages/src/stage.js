// The one scroll moment: the manager window rises out of the dark, flattens, and the scroll plays one fictional job through
// find, score, tailor, apply and follow-up. White marks what the agent did; amber marks a gate only the person presses.
import { clamp, drive, easeInOutCubic, easeOutCubic, lerp, onFrame, range, reducedMotion, smoothstep } from './engine.js';

// Beats, as windows of the stage's scroll progress.
// 0.00–0.08  hero copy lifts away while the window rises and flattens
// 0.08–0.15  mission control holds
// 0.15–0.93  five chapters, each opening with the next panel sliding up over the last
// 0.93–1.00  the window steps back, the close line lands, the amber field rises to meet the next section
const RISE = [0, 0.085];
const CHAPTERS = [
  [0.085, 0.15], // 0 mission control
  [0.15, 0.31], // 1 find
  [0.31, 0.47], // 2 score
  [0.47, 0.635], // 3 tailor
  [0.635, 0.81], // 4 apply
  [0.81, 0.93], // 5 follow up
];
const CLOSE = [0.93, 1];
const SLIDE = 0.035; // share of progress a new panel takes to slide over the last
const WIDE = { w: 1280, h: 800 };
const NARROW = { w: 640, h: 960 };

export function mountStage(stage) {
  const $ = (sel) => stage.querySelector(sel);
  const $$ = (sel) => [...stage.querySelectorAll(sel)];
  const hero = $('.hero');
  const device = $('.device');
  const screen = $('.device__screen');
  const canvas = $('.canvas');
  const panels = $$('[data-panel]');
  const caps = $$('[data-cap]');
  const rail = $$('[data-rail]');
  const railBox = $('.rail');
  const close = $('[data-close]');
  const apron = $('.stage__apron');
  const note = $('.stage__note');
  const url = $('.device__url');

  // Per-panel parts, read once.
  const find = { rows: $$('.panel--find [data-cand]') };
  const score = { reels: { tens: $('[data-reel="tens"]'), ones: $('[data-reel="ones"]') }, reasons: $$('.panel--score [data-reason]') };
  const tailor = { claims: $$('[data-claim]'), facts: $$('[data-fact]'), traces: $$('[data-trace]'), checks: $$('.panel--tailor [data-check]') };
  const apply = { fields: $$('[data-type]'), file: $('[data-file]'), ticks: $$('[data-tick]'), submit: $('.m-submit') };
  const follow = { tl: $$('[data-tl]'), mail: $('[data-mail]') };
  const gates = panels.map((panel) => ({ btn: panel.querySelector('[data-gate]'), tag: panel.querySelector('[data-gate-tag]') }));

  // Digit reels: a column 0–9 for the ones (rolled through eight full turns plus four) and 0–8 for the tens.
  score.reels.tens.innerHTML = Array.from({ length: 9 }, (_, i) => `<span>${i}</span>`).join('');
  score.reels.ones.innerHTML = Array.from({ length: 85 }, (_, i) => `<span>${i % 10}</span>`).join('');
  apply.fields.forEach((el) => { el.dataset.full = el.dataset.type; });

  let layout = null;
  let ctrl = null;
  const measure = () => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const narrow = vw < 760;
    const logical = narrow ? NARROW : WIDE;
    canvas.classList.toggle('canvas--narrow', narrow);
    canvas.style.width = `${logical.w}px`;
    canvas.style.height = `${logical.h}px`;
    const bar = narrow ? 30 : 38;
    // The window sits under the tallest caption, and leaves room for the chapter rail below it.
    const capsTop = stage.querySelector('.captions').offsetTop;
    const capsHeight = Math.max(...caps.map((cap) => cap.offsetHeight));
    const capBottom = capsTop + capsHeight + (narrow ? 20 : 30);
    const room = vh - capBottom - (narrow ? 58 : 74);
    const aspect = logical.w / logical.h;
    // Short screens (a phone on its side) would shrink the window to nothing: keep a readable floor and let it overlap the rail.
    const floor = Math.min(vw * 0.6, 300);
    const w = Math.max(floor, Math.min(narrow ? vw - 28 : 1160, (room - bar) * aspect, vw * 0.92));
    const h = w / aspect + bar;
    device.style.width = `${w}px`;
    screen.style.height = `${h - bar}px`;
    // The window starts below the hero's buttons, however short the screen.
    const heroBottom = hero.offsetTop + hero.offsetHeight + 16;
    layout = { vw, vh, w, h, bar, narrow, fit: w / logical.w, top: capBottom, logical, heroBottom };
  };
  // Each trace runs from a resume line to the fact-sheet line it came from, measured in canvas units.
  const traceBox = stage.querySelector('.m-tracebox');
  const traceSvg = traceBox.querySelector('svg');
  const drawTraces = () => {
    if (layout.narrow) return;
    const h = traceBox.offsetHeight;
    traceSvg.setAttribute('viewBox', `0 0 110 ${h}`);
    tailor.traces.forEach((path, i) => {
      const mid = (el) => el.offsetTop + el.offsetHeight / 2 - traceBox.offsetTop;
      const y1 = mid(tailor.claims[i]);
      const y2 = mid(tailor.facts[i]);
      path.setAttribute('d', `M0 ${y1} C55 ${y1} 55 ${y2} 110 ${y2}`);
      const len = path.getTotalLength();
      path.style.strokeDasharray = `${len}`;
      path.dataset.len = `${len}`;
    });
  };
  // Each "you press it" tag sits on its named side of its own button (data-gate-tag: above, left or right), kept inside the canvas.
  const placeTags = () => {
    gates.forEach(({ btn, tag }, i) => {
      if (!btn || !tag) return;
      const panel = panels[i];
      let x = 0;
      let y = 0;
      for (let el = btn; el && el !== panel; el = el.offsetParent) { x += el.offsetLeft; y += el.offsetTop; }
      const gap = 12;
      const edge = 20;
      const { w: bw, h: bh } = { w: btn.offsetWidth, h: btn.offsetHeight };
      const { w: tw, h: th } = { w: tag.offsetWidth, h: tag.offsetHeight };
      const side = tag.dataset.gateTag || 'right';
      const at = {
        above: [x + bw / 2 - tw / 2, y - th - gap],
        left: [x - gap - tw, y + (bh - th) / 2],
        right: [x + bw + gap, y + (bh - th) / 2],
      }[side] ?? [x + bw + gap, y + (bh - th) / 2];
      const left = clamp(at[0], edge, layout.logical.w - edge - tw);
      Object.assign(tag.style, { left: `${left}px`, top: `${at[1]}px`, right: 'auto', bottom: 'auto' });
    });
  };
  const relayout = () => { measure(); drawTraces(); placeTags(); ctrl?.force(); };
  measure();
  drawTraces();
  placeTags();
  window.addEventListener('resize', relayout);
  document.fonts?.ready.then(relayout);

  const show = (el, t, y = 14) => {
    el.style.opacity = `${t}`;
    el.style.transform = t >= 1 ? '' : `translate3d(0, ${(1 - t) * y}px, 0)`;
  };

  const renderGate = (i, t) => {
    const { btn, tag } = gates[i];
    if (!btn) return;
    btn.classList.toggle('is-lit', t > 0);
    btn.style.setProperty('--ring', `${t}`);
    if (tag) show(tag, t, 10);
  };

  const renderFind = (t) => {
    find.rows.forEach((row, i) => show(row, easeOutCubic(range(t, 0.08 + i * 0.07, 0.3 + i * 0.07)), 22));
    renderGate(1, smoothstep(range(t, 0.6, 0.8)));
  };

  const renderScore = (t) => {
    const n = Math.round(easeInOutCubic(range(t, 0.1, 0.55)) * 84);
    // Each digit sits on its own layer; the reel moves by whole rows, so a change of value is a change of depth.
    score.reels.tens.style.transform = `translate3d(0, ${-Math.floor(n / 10)}em, 0)`;
    score.reels.ones.style.transform = `translate3d(0, ${-n}em, 0)`;
    score.reasons.forEach((r, i) => show(r, easeOutCubic(range(t, 0.55 + i * 0.09, 0.72 + i * 0.09)), 16));
  };

  const renderTailor = (t) => {
    tailor.claims.forEach((c, i) => show(c, easeOutCubic(range(t, 0.04 + i * 0.07, 0.2 + i * 0.07)), 12));
    tailor.traces.forEach((path, i) => {
      const d = smoothstep(range(t, 0.24 + i * 0.06, 0.38 + i * 0.06));
      path.style.strokeDashoffset = `${(1 - d) * Number(path.dataset.len)}`;
      tailor.facts[i].classList.toggle('is-hit', d > 0.98);
      tailor.claims[i].classList.toggle('is-hit', d > 0.98);
    });
    tailor.checks.forEach((c, i) => c.classList.toggle('is-done', t > 0.58 + i * 0.04));
    renderGate(3, smoothstep(range(t, 0.68, 0.8)));
  };

  const renderApply = (t) => {
    const slots = apply.fields.length + 1;
    apply.fields.forEach((el, i) => {
      const at = i < 3 ? i : i + 1; // the resume attaches between email and the free-text answer
      const d = range(t, 0.04 + at * (0.56 / slots), 0.04 + (at + 1) * (0.56 / slots));
      const full = el.dataset.full;
      const n = Math.round(d * full.length);
      if (el.textContent.length !== n) el.textContent = full.slice(0, n);
      el.classList.toggle('is-typing', d > 0 && d < 1);
    });
    const fileT = range(t, 0.04 + 3 * (0.56 / slots), 0.04 + 4 * (0.56 / slots));
    apply.file.classList.toggle('is-attached', fileT > 0.5);
    apply.ticks.forEach((tick, i) => tick.classList.toggle('is-done', t > [0.38, 0.3, 0.66][i]));
    renderGate(4, smoothstep(range(t, 0.66, 0.8)));
  };

  const renderFollow = (t) => {
    follow.tl.forEach((li, i) => show(li, easeOutCubic(range(t, 0.06 + i * 0.1, 0.24 + i * 0.1)), 14));
    show(follow.mail, easeOutCubic(range(t, 0.38, 0.6)), 26);
    renderGate(5, smoothstep(range(t, 0.62, 0.78)));
  };

  // Where the camera looks inside the window, in canvas units: the whole window, every chapter.
  const camera = () => ({ z: 1, fx: layout.logical.w / 2, fy: layout.logical.h / 2 });

  let current = -1;
  const render = (p) => {
    const { vh, fit, top, logical, narrow } = layout;

    // Hero lifts away as the window rises.
    const heroT = range(p, 0, 0.06);
    hero.style.opacity = `${1 - smoothstep(heroT)}`;
    // Reduced motion keeps every state change and the window's rise with the scroll; it drops the hero lift, tilt, scale and slides.
    const still = reducedMotion.matches;
    hero.style.transform = still ? '' : `translate3d(0, ${-heroT * vh * 0.12}px, 0)`;
    hero.style.visibility = heroT >= 1 ? 'hidden' : '';

    const rise = easeOutCubic(range(p, ...RISE));
    const closeT = smoothstep(range(p, ...CLOSE));
    const startY = Math.max(narrow ? vh * 0.62 : vh * 0.6, layout.heroBottom);
    const y = lerp(startY, top, rise) - closeT * vh * 0.06;
    const tilt = still ? 0 : lerp(narrow ? 18 : 26, 0, rise);
    const scale = still ? 1 : lerp(narrow ? 0.94 : 0.86, 1, rise) * lerp(1, 0.8, closeT);
    device.style.transform = `translate3d(-50%, ${y}px, 0) perspective(1600px) rotateX(${tilt}deg) scale(${scale})`;
    device.style.opacity = `${1 - smoothstep(range(p, 0.945, 0.975))}`;

    // Which chapter is on, and how far into it.
    let chapter = 0;
    CHAPTERS.forEach(([a], i) => { if (p >= a) chapter = i; });
    const [a, b] = CHAPTERS[chapter];
    const t = range(p, a, b);

    // Panels: the active one sits on top; a new one slides up over the last, depth only by stacking.
    panels.forEach((panel, i) => {
      const [pa] = CHAPTERS[i];
      const inT = i === 0 ? 1 : easeOutCubic(range(p, pa, pa + SLIDE));
      const visible = i === chapter || (i === chapter - 1 && range(p, CHAPTERS[chapter][0], CHAPTERS[chapter][0] + SLIDE) < 1);
      panel.style.visibility = visible ? '' : 'hidden';
      panel.style.zIndex = `${i}`;
      panel.style.transform = i === 0 || still ? '' : `translate3d(0, ${(1 - inT) * 100}%, 0)`;
    });

    // Captions cross-fade at chapter edges.
    caps.forEach((cap, i) => {
      const [ca, cb] = CHAPTERS[i];
      const ct = range(p, ca, cb);
      const on = i === chapter;
      const fadeIn = i === 0 ? range(p, 0.05, 0.085) : range(ct, 0, 0.1);
      const fadeOut = i === CHAPTERS.length - 1 ? range(p, 0.925, 0.945) : range(ct, 0.94, 1);
      const o = on ? Math.min(fadeIn, 1 - fadeOut) : 0;
      cap.style.opacity = `${o}`;
      cap.style.transform = still ? '' : `translate3d(0, ${(1 - o) * 10}px, 0)`;
      cap.setAttribute('aria-hidden', on ? 'false' : 'true');
    });

    if (chapter !== current) {
      current = chapter;
      url.textContent = chapter === 4 ? 'careers.acme.example · Apply panel' : '127.0.0.1 · Steadyhand manager';
      rail.forEach((li) => li.classList.toggle('is-on', Number(li.dataset.rail) === chapter));
      rail.forEach((li) => li.classList.toggle('is-past', Number(li.dataset.rail) < chapter));
    }
    const chrome = range(p, 0.13, 0.16) * (1 - range(p, 0.925, 0.945));
    railBox.style.opacity = `${chrome}`;
    note.style.opacity = `${chrome}`;

    // Per-chapter choreography; earlier chapters rest in their final state, later ones in their first.
    renderFind(chapter > 1 ? 1 : chapter === 1 ? t : 0);
    renderScore(chapter > 2 ? 1 : chapter === 2 ? t : 0);
    renderTailor(chapter > 3 ? 1 : chapter === 3 ? t : 0);
    renderApply(chapter > 4 ? 1 : chapter === 4 ? t : 0);
    renderFollow(chapter > 5 ? 1 : chapter === 5 ? t : 0);

    const cam = camera(chapter, t);
    const s = fit * cam.z;
    const sx = layout.w / 2 - cam.fx * s;
    const sy = (layout.w / (logical.w / logical.h)) / 2 - cam.fy * s;
    const minX = layout.w - logical.w * s;
    const minY = layout.w / (logical.w / logical.h) - logical.h * s;
    canvas.style.transform = `translate3d(${clamp(sx, minX, 0)}px, ${clamp(sy, minY, 0)}px, 0) scale(${s})`;

    // Close: the line lands, then the amber field rises to meet the next section.
    apron.style.transform = `translate3d(0, ${(1 - easeInOutCubic(range(p, 0.95, 0.98))) * 100}%, 0)`;
    const lineT = easeOutCubic(range(p, 0.972, 0.995));
    close.style.opacity = `${lineT}`;
    close.style.transform = `translate3d(-50%, calc(-50% + ${(1 - lineT) * 28}px), 0)`;
  };

  ctrl = drive(stage, render);
  // Paint the first frame before any scroll, so nothing waits on the loop.
  render(0);
  reducedMotion.addEventListener?.('change', () => ctrl.force());
  return ctrl;
}

/** The never-list: each line comes up to full ink as it crosses the middle of the screen. */
export function mountNever(section) {
  const lines = [...section.querySelectorAll('[data-line]')];
  onFrame(() => {
    const vh = window.innerHeight;
    const box = section.getBoundingClientRect();
    if (box.bottom < 0 || box.top > vh) return;
    for (const line of lines) {
      const r = line.getBoundingClientRect();
      const mid = r.top + r.height / 2;
      const t = reducedMotion.matches ? 1 : clamp(1 - Math.abs(mid - vh * 0.55) / (vh * 0.42));
      line.style.setProperty('--lit', `${0.22 + 0.78 * smoothstep(clamp(t * 1.6))}`);
    }
  });
}
