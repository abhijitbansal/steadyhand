/*
 * A tiny stand-in for React's hooks, so a test can mount a client component, run its effects, change its props and let a timer
 * fire, with no DOM (the local tests run in node and carry no jsdom). A test replaces "react"'s useState, useRef and useEffect with
 * these through `vi.mock`. It covers only what the shipped components use: state, refs and effects with dependency lists.
 */

type Slot =
  | { kind: "state"; value: unknown }
  | { kind: "ref"; ref: { current: unknown } }
  | { kind: "effect"; ran: boolean; deps: readonly unknown[] | undefined; cleanup: (() => void) | undefined };

interface Instance {
  slots: Slot[];
  index: number;
  pending: (() => void)[];
  rerender: () => void;
}

let active: Instance | null = null;

function slot<K extends Slot["kind"]>(kind: K, make: () => Extract<Slot, { kind: K }>): Extract<Slot, { kind: K }> {
  if (active === null) throw new Error("a hook was called outside a mounted component");
  const at = active.index++;
  active.slots[at] ??= make();
  return active.slots[at] as Extract<Slot, { kind: K }>;
}

export function useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
  const inst = active as Instance;
  const s = slot("state", () => ({ kind: "state", value: typeof initial === "function" ? (initial as () => T)() : initial }));
  const set = (next: T | ((prev: T) => T)) => {
    const value = typeof next === "function" ? (next as (prev: T) => T)(s.value as T) : next;
    if (Object.is(value, s.value)) return;
    s.value = value;
    inst.rerender();
  };
  return [s.value as T, set];
}

export function useRef<T>(initial: T): { current: T } {
  return slot("ref", () => ({ kind: "ref", ref: { current: initial } })).ref as { current: T };
}

export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void {
  const inst = active as Instance;
  const s = slot("effect", () => ({ kind: "effect", ran: false, deps: undefined, cleanup: undefined }));
  const changed = !s.ran || deps === undefined || deps.length !== s.deps?.length || deps.some((d, i) => !Object.is(d, s.deps?.[i]));
  if (!changed) return;
  s.ran = true;
  s.deps = deps;
  inst.pending.push(() => {
    s.cleanup?.();
    const result = effect();
    s.cleanup = typeof result === "function" ? result : undefined;
  });
}

export interface Mounted<P> {
  /** What the component returned on its latest render. */
  readonly output: unknown;
  setProps: (props: P) => void;
  unmount: () => void;
}

/** Renders `Component` with `props`, runs its effects, and re-renders on state changes and `setProps`. */
export function mount<P>(Component: (props: P) => unknown, props: P): Mounted<P> {
  let current = props;
  let output: unknown = null;
  let running = false;
  let dirty = false;
  const inst: Instance = { slots: [], index: 0, pending: [], rerender: () => run() };

  function run(): void {
    if (running) {
      dirty = true;
      return;
    }
    running = true;
    try {
      do {
        dirty = false;
        inst.index = 0;
        active = inst;
        try {
          output = Component(current);
        } finally {
          active = null;
        }
        const effects = inst.pending.splice(0);
        for (const effect of effects) effect();
      } while (dirty);
    } finally {
      running = false;
    }
  }

  run();
  return {
    get output() { return output; },
    setProps: (next) => { current = next; run(); },
    unmount: () => { for (const s of inst.slots) if (s.kind === "effect") s.cleanup?.(); },
  };
}
