// Test stand-ins for what jsdom lacks, shared by the page tests and the panel tests. Kept apart from helpers.js, whose
// fixture loader (a templated `new URL(..., import.meta.url)`) makes vite scan the form fixtures when a jsdom-environment
// test imports it.

/**
 * jsdom has no DataTransfer, no DragEvent and a FileList that script cannot build, so a test page gets small stand-ins:
 * a DataTransfer that collects files, and a `files` property on file inputs that remembers what was assigned. With
 * `keep: false` an assignment is ignored (a page whose upload widget swallows it); `dropzone(zone, input)` makes a
 * dropzone whose `drop` event assigns the dropped files. The page code under test is untouched.
 */
export function installFileShim(win, { keep = true } = {}) {
  const store = new WeakMap();
  class FakeDataTransfer {
    constructor() {
      this.collected = [];
      this.items = { add: (file) => { this.collected.push(file); } };
    }
    get files() { return this.collected.slice(); }
  }
  win.DataTransfer = FakeDataTransfer;
  Object.defineProperty(win.HTMLInputElement.prototype, "files", {
    configurable: true,
    get() { return store.get(this) ?? []; },
    set(value) { if (keep) store.set(this, value); },
  });
  return {
    dropzone(zone, input) {
      zone.addEventListener("drop", (event) => { store.set(input, event.dataTransfer?.files ?? []); });
    },
    filesOf: (input) => store.get(input) ?? [],
  };
}

/** Records every event type dispatched on the page, and replaces click/submit/requestSubmit with recorders. */
export function watchPage(win) {
  const types = [];
  const original = win.EventTarget.prototype.dispatchEvent;
  win.EventTarget.prototype.dispatchEvent = function (event) {
    types.push(event.type);
    return original.call(this, event);
  };
  const forbidden = [];
  for (const [proto, name] of [[win.HTMLElement.prototype, "click"], [win.HTMLFormElement.prototype, "submit"], [win.HTMLFormElement.prototype, "requestSubmit"]]) {
    proto[name] = function () { forbidden.push(name); };
  }
  return { types, forbidden, restore: () => { win.EventTarget.prototype.dispatchEvent = original; } };
}
