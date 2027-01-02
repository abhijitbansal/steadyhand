// The slash-command clip: one drawn terminal that plays four commands, then rests on the last one.
// The markup is the still version and holds every line. With motion allowed this splits the typed text into shown and
// not-yet-shown, works out when each line arrives, and render(time) draws any moment of it. Pause, replay and a resize
// are then only a matter of which time is drawn.
import { clamp, easeInOutCubic, easeOutCubic, onFrame, range, reducedMotion } from './engine.js';

const KEY_MS = 40; // one typed character
const LINE_MS = 380; // until the next line, where the markup gives no data-for
const MAX_STEP_MS = 100; // the longest jump one frame may make, so a stalled tab does not skip a beat

/** Writes only a change, so an unchanged frame touches nothing. */
const write = (el, text) => { if (el.textContent !== text) el.textContent = text; };

/** Text that arrives a character at a time. The rest keeps its place, invisible, so nothing moves while it types. */
function typed(el) {
  const text = el.textContent;
  const shown = document.createElement('span');
  const rest = document.createElement('span');
  rest.className = 'clip__rest';
  el.replaceChildren(shown, rest);
  let last = -1;
  return {
    length: text.length,
    draw(count) {
      const n = Math.round(clamp(count, 0, text.length));
      if (n === last) return;
      last = n;
      shown.textContent = text.slice(0, n);
      rest.textContent = text.slice(n);
    },
    restore() { el.textContent = text; },
  };
}

/** Reads the beats from the markup and gives every line its time. */
function readTimeline(root) {
  const beats = [];
  const lines = [];
  const cues = {};
  let at = 0;
  for (const el of root.querySelectorAll('.beat')) {
    const beat = { el, start: at, steps: [] };
    if (beats.length) at += 350;
    for (const line of el.querySelectorAll('p')) {
      const command = line.querySelector('[data-typed]');
      const entry = { el: line, beat, at, typed: command && typed(command) };
      if (entry.typed) {
        entry.typeFrom = at + 500;
        entry.typeTo = entry.typeFrom + entry.typed.length * KEY_MS;
        at = entry.typeTo + 450;
      } else {
        at += Number(line.dataset.for ?? LINE_MS);
      }
      if (line.dataset.cue) cues[line.dataset.cue] = entry.at;
      if (line.querySelector('.detail')) beat.steps.push({ el: line, box: line.querySelector('.box') });
      lines.push(entry);
    }
    const shown = Math.max(0, ...lines.filter((l) => l.beat === beat && l.el.classList.contains('step')).map((l) => l.at));
    beat.steps.forEach((step, i) => { step.at = shown + 350 + i * 420; });
    at += Number(el.dataset.hold ?? 1500);
    beat.end = at;
    beats.push(beat);
  }
  return { beats, lines, cues, total: at };
}

/** Everything that plays. Returns draw(time) for any moment, and restore() for the still version. */
function buildClip(root) {
  const { beats, lines, cues, total } = readTimeline(root);
  const log = root.querySelector('.clip__log');
  const browser = root.querySelector('.clip__browser');
  const submit = root.querySelector('.clip__submit');
  const tag = root.querySelector('.clip__tag');
  const fields = [...root.querySelectorAll('[data-field]')].map(typed);
  const marks = [...document.querySelectorAll('#commands .cmds li')];
  const applyBeat = beats.find((beat) => beat.el.dataset.beat === 'apply');
  let box = null;

  function measure() {
    const top = log.getBoundingClientRect().top - log.scrollTop;
    const rectOf = (el) => el.getBoundingClientRect();
    box = {
      height: log.clientHeight,
      pad: parseFloat(getComputedStyle(log).paddingTop),
      // On a phone the browser covers the foot of the terminal, so the lines must stay above it.
      covers: getComputedStyle(browser).getPropertyValue('--covers').trim() === 'foot' ? browser.offsetHeight + parseFloat(getComputedStyle(browser).bottom) : 0,
      tops: new Map(beats.map((beat) => [beat, rectOf(beat.el).top - top])),
      starts: new Map(lines.map((line) => [line, rectOf(line.el).top - top])),
      foots: new Map(lines.map((line) => [line, rectOf(line.el).bottom - top])),
    };
  }

  const browserAt = (time) => easeOutCubic(range(time, cues.open + 350, cues.open + 950)) * (1 - easeInOutCubic(range(time, applyBeat.end - 350, applyBeat.end)));

  /** How far the log has scrolled once this line is the last one: its beat at the top, or the first line from which the rest fits. */
  function scrollFor(line, covered) {
    const top = box.tops.get(line.beat) - box.pad;
    const needed = box.foots.get(line) + box.pad - (box.height - covered);
    if (needed <= top) return top;
    const starts = lines.filter((other) => other.beat === line.beat).map((other) => box.starts.get(other));
    return Math.min(...starts.filter((start) => start >= needed), box.starts.get(line));
  }

  function drawLog(time) {
    let current = 0;
    lines.forEach((line, i) => {
      const on = time >= line.at;
      if (on) current = i;
      line.el.classList.toggle('is-on', on);
      if (!line.typed) return;
      line.typed.draw((time - line.typeFrom) / KEY_MS);
      line.el.classList.toggle('is-typing', on && time < line.typeTo + 250);
    });
    beats.forEach((beat) => beat.steps.forEach((step) => {
      const done = time >= step.at;
      write(step.box, done ? '[x]' : '[ ]');
      step.el.classList.toggle('is-done', done);
    }));
    const line = lines[current];
    const covered = box.covers * browserAt(time);
    const from = current ? scrollFor(lines[current - 1], covered) : 0;
    const move = line.beat === lines[Math.max(0, current - 1)].beat ? 260 : 620;
    log.scrollTop = from + (scrollFor(line, covered) - from) * easeInOutCubic(range(time, line.at, line.at + move));
  }

  function drawBrowser(time) {
    const open = browserAt(time);
    browser.style.setProperty('--open', open);
    browser.classList.toggle('is-open', open > 0);
    let at = cues.fill + 250;
    for (const field of fields) {
      field.draw((time - at) / KEY_MS);
      at += field.length * KEY_MS + 180;
    }
    browser.classList.toggle('is-attached', time >= cues.attach + 350);
    const ready = cues.ready + 500;
    const press = ready + 2300;
    const held = range(time, press, press + 90) * (1 - range(time, press + 130, press + 260));
    browser.style.setProperty('--ring', easeOutCubic(range(time, ready, ready + 500)));
    browser.style.setProperty('--near', easeInOutCubic(range(time, press - 1100, press - 250)));
    browser.style.setProperty('--held', held);
    browser.classList.toggle('is-ready', time >= ready);
    browser.classList.toggle('is-pointing', time >= press - 1100 && time < press + 1100);
    write(submit, time >= press + 300 ? 'Application sent' : 'Submit application');
    write(tag, time >= press + 300 ? 'You sent it' : 'You press it');
  }

  return {
    total,
    measure,
    draw(time) {
      if (!box) measure();
      drawLog(time);
      drawBrowser(time);
      beats.forEach((beat, i) => marks[i]?.style.setProperty('--p', range(time, beat.start, beat.end)));
    },
    restore() {
      lines.forEach((line) => { line.typed?.restore(); line.el.classList.remove('is-on', 'is-typing'); });
      beats.forEach((beat) => beat.steps.forEach((step) => { step.box.textContent = '[x]'; }));
      fields.forEach((field) => field.restore());
      write(submit, 'Submit application');
      write(tag, 'You press it');
      browser.removeAttribute('style');
      browser.className = 'clip__browser';
      marks.forEach((mark) => mark.style.removeProperty('--p'));
      log.scrollTop = 0;
    },
  };
}

/** Plays once when it fills enough of the view, waits while it is out of view, and stays paused once a person pauses it. */
function play(root) {
  const clip = buildClip(root);
  const screen = root.querySelector('.clip__screen');
  const controls = root.querySelector('.clip__controls');
  const toggle = controls.querySelector('[data-clip-toggle]');
  const replay = controls.querySelector('[data-clip-replay]');
  let time = 0;
  let last = null;
  let wanted = true; // what the person asked for
  let pressed = false; // a person asked for it, so any visible part is enough
  let inView = false;
  let anyInView = false;
  let mounted = true;
  let off = null;

  const label = () => { toggle.textContent = wanted && time < clip.total ? 'Pause' : 'Play'; };
  const stop = () => { off?.(); off = null; last = null; };
  const tick = (now) => {
    time = Math.min(clip.total, time + Math.min(MAX_STEP_MS, last === null ? 0 : now - last));
    last = now;
    clip.draw(time);
    if (time >= clip.total) { stop(); label(); }
  };
  const settle = () => {
    label();
    if (wanted && (inView || (pressed && anyInView)) && time < clip.total) off ??= onFrame(tick);
    else stop();
  };
  const show = () => { pressed = true; if (!anyInView) screen.scrollIntoView({ block: 'nearest' }); };
  const restart = () => { time = 0; wanted = true; clip.draw(0); show(); settle(); };
  const onToggle = () => {
    if (time >= clip.total) return restart();
    wanted = !wanted;
    if (wanted) show();
    return settle();
  };

  root.classList.add('is-live');
  toggle.addEventListener('click', onToggle);
  replay.addEventListener('click', restart);
  const resize = new ResizeObserver(() => { clip.measure(); clip.draw(time); });
  resize.observe(root.querySelector('.clip__log'));
  // Enough is under half of the terminal, or of the window where that is the smaller one (a phone on its side, a large zoom).
  const view = new IntersectionObserver((entries) => {
    const { intersectionRect: seen, boundingClientRect: whole } = entries.at(-1);
    anyInView = seen.height > 0;
    inView = seen.height >= 0.45 * Math.min(whole.height, window.innerHeight);
    if (!anyInView) pressed = false;
    settle();
  }, { threshold: Array.from({ length: 21 }, (_, i) => i / 20) });
  view.observe(screen);
  document.fonts?.ready.then(() => { if (!mounted) return; clip.measure(); clip.draw(time); });
  clip.draw(0);
  settle();

  return () => {
    mounted = false;
    stop();
    resize.disconnect();
    view.disconnect();
    toggle.removeEventListener('click', onToggle);
    replay.removeEventListener('click', restart);
    root.classList.remove('is-live');
    clip.restore();
  };
}

/** The clip moves only where motion is welcome. Turning on reduced motion while the page is open brings back the still version. */
export function mountClip(root) {
  if (!root || !('IntersectionObserver' in window) || !('ResizeObserver' in window)) return;
  let unmount = reducedMotion.matches ? null : play(root);
  reducedMotion.addEventListener('change', () => {
    unmount?.();
    unmount = reducedMotion.matches ? null : play(root);
  });
}

/** Copies a command and says so. Where the browser refuses the clipboard, it selects the command to copy by hand. */
export function mountCopy(section) {
  const status = section?.querySelector('[data-copy-status]');
  const buttons = [...(section?.querySelectorAll('[data-copy]') ?? [])];
  let timer = 0;
  const reset = () => {
    clearTimeout(timer);
    status.textContent = '';
    buttons.forEach((button) => write(button.querySelector('.copy__do'), 'Copy'));
  };
  buttons.forEach((button) => button.addEventListener('click', async () => {
    const command = button.dataset.copy.trim();
    const next = button.dataset.copy.endsWith(' ') ? "Paste it in Claude Code and add the job's id." : 'Paste it in Claude Code.';
    let said = 'Copied';
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
    } catch {
      getSelection().selectAllChildren(button.parentElement.querySelector('code'));
      said = 'Selected';
    }
    reset();
    button.querySelector('.copy__do').textContent = said;
    status.textContent = said === 'Copied' ? `Copied ${command}. ${next}` : `${command} is selected. Copy it with your keyboard.`;
    timer = setTimeout(reset, 2400);
  }));
}
