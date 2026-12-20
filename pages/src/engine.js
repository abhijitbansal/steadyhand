// One requestAnimationFrame loop for the whole page: Lenis advances first, then every scroll-driven section reads its own
// progress and writes styles straight onto its elements. Nothing scroll-driven uses CSS transitions.
import Lenis from 'lenis';

export const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));
export const lerp = (a, b, t) => a + (b - a) * t;
/** Where v sits between a and b, clamped to 0–1. Every beat is written in this unit. */
export const range = (v, a, b) => clamp((v - a) / (b - a));
export const smoothstep = (t) => t * t * (3 - 2 * t);
export const easeOutCubic = (t) => 1 - (1 - t) ** 3;
export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const subscribers = new Set();
let lenis = null;

/** Progress through a tall section whose child is position: sticky: 0 at the section's top, 1 as the pin lets go. */
export function pinProgress(el) {
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight;
  return { p: clamp(-rect.top / Math.max(1, rect.height - vh)), rect, vh };
}

export function startScroll() {
  if (!reducedMotion.matches) lenis = new Lenis({ lerp: 0.09, smoothWheel: true, wheelMultiplier: 0.9 });
  const loop = (time) => {
    lenis?.raf(time);
    subscribers.forEach((fn) => fn(time));
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  // In-page links glide through Lenis instead of jumping; the hash still lands for keyboard and reduced motion.
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href^="#"]');
    if (!link || !lenis || link.getAttribute('href') === '#') return;
    const target = link.getAttribute('href') === '#top' ? 0 : document.querySelector(link.getAttribute('href'));
    if (target == null) return;
    event.preventDefault();
    lenis.scrollTo(target, { duration: 1.4 });
    history.replaceState(null, '', link.getAttribute('href'));
  });
}

export function onFrame(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

/** Run render(p) for one pinned section, only while it is on screen and only when its progress moved (or force() asks). */
export function drive(section, render) {
  let last = -1;
  const off = onFrame(() => {
    const { p, rect, vh } = pinProgress(section);
    if (rect.bottom < 0 || rect.top > vh) return;
    if (Math.abs(p - last) < 0.00005) return;
    last = p;
    render(p, rect, vh);
  });
  return { off, force: () => { last = -1; } };
}

/** Marks [data-reveal] elements .is-in the first time they are seen. Visible without script: CSS hides them only under .js. */
export function watchReveals(root = document) {
  const targets = [...root.querySelectorAll('[data-reveal]')];
  if (!('IntersectionObserver' in window)) {
    targets.forEach((el) => el.classList.add('is-in'));
    return;
  }
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('is-in');
      io.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -8% 0px' });
  targets.forEach((el) => io.observe(el));
  // If the observer never fires (a stalled tab), nothing stays hidden.
  setTimeout(() => targets.forEach((el) => el.classList.add('is-in')), 6000);
}

/** A single line sized by measurement to span its container exactly. */
export function fitText(el) {
  const parent = el.parentElement;
  const PROBE = 100;
  const fit = () => {
    el.style.fontSize = `${PROBE}px`;
    const cs = getComputedStyle(parent);
    const available = parent.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const natural = el.offsetWidth;
    if (natural > 0) el.style.fontSize = `${(PROBE * available) / natural}px`;
  };
  fit();
  document.fonts?.ready.then(fit);
  new ResizeObserver(fit).observe(parent);
}
