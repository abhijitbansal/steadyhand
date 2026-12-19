/*
 * attach.js: fileInfo(doc, ids) and attachFile(doc, id, file), run in the application page on an explicit user click
 * ("Fill and attach", owner ruling 2026-10-25).
 *
 * LOADING: a classic script that needs dom.js and labels.js injected first (it throws a clear error otherwise). It
 * exposes `globalThis.__jf.fileInfo` and `globalThis.__jf.attachFile`. See the header of dom.js for how the files are
 * injected and tested.
 *
 * fileInfo reports, for the ids that are file inputs, the attributes the panel needs to decide which slot is a resume
 * or a cover letter: accept, multiple, name, id, aria-label, its own data-automation-id, the data-automation-id of the
 * nearest block that holds it and no other upload (`owner`: Workday names an unlabelled upload only there, as
 * "resumeUpload"), and whether a file is already held. Never file contents.
 *
 * attachFile puts ONE file into ONE file input: it rebuilds a File from the bytes the panel fetched from the manager,
 * assigns it through a DataTransfer to `input.files`, fires input and change, and reads `files[0].name` back. It
 * refuses (with a fixed reason word) when: the page is on LinkedIn, the id is not one scanned file input, the input is
 * disabled, it is hidden with nothing visible to go with it (no shown label, no shown dropzone around or beside it: a honeypot), the page
 * re-labelled it since the scan, it already holds a file, `accept` rules the file out, or the name or type is not a
 * resume or cover letter. A file input is often hidden behind a styled button, so a hidden one is fine when a shown
 * label or dropzone stands for it. If the input kept nothing, it dispatches one dragenter/dragover/drop on a wrapping
 * dropzone (a drop is not a click) and reads again. The result is read from the node that is in the page after the
 * events (the page may have replaced it): "replaced" when there is none, and ok only when that node holds the file. A
 * replacement gets the same checks as the scanned node (disabled, hidden with no twin, same field, already holds a file,
 * accept) before anything is dropped on its zone. "Hidden" includes the off-page, collapsed, transparent and clipped decoys
 * (looksInvisible: geometry and style heuristics; the rect checks are skipped where the browser does no layout, as in jsdom).
 *
 * Hard limits: it never calls click() on anything, never dispatches a click, key or submit event, never submits or
 * navigates, and never writes any other kind of field. The only events it fires are input, change, dragenter,
 * dragover and drop.
 */
(function (root) {
  "use strict";

  var jf = root.__jf;
  var dom = jf && jf.dom;
  if (!dom) throw new Error("jf: src/dom.js must be injected before src/attach.js");
  if (!jf.describeFields) throw new Error("jf: src/labels.js must be injected before src/attach.js");

  var MAX_IDS = 500;
  var MAX_BYTES = 10 * 1024 * 1024;
  var MAX_CLIMB = 4;
  // Mirror RESUME_SHAPE / COVER_SHAPE in local/lib/upload-gate.ts, exactly: the only names this script will ever put in a
  // form (a resume is a PDF only), for any owner's file stem; the manager serves only the exact one.
  // attach-hardening.test.js compares the behaviour of all three on one table of names.
  var RESUME_FILE = /^(?!(?:Resume|Cover|Letter)-)[A-Z][A-Za-z0-9]*(?:-(?!(?:Resume|Cover|Letter)-)[A-Za-z0-9]+){0,5}?-Resume-[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.pdf$/;
  var COVER_FILE = /^(?!(?:Resume|Cover|Letter)-)[A-Z][A-Za-z0-9]*(?:-(?!(?:Resume|Cover|Letter)-)[A-Za-z0-9]+){0,5}?-Cover-Letter-[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(pdf|txt)$/;
  var TYPES = { pdf: "application/pdf", txt: "text/plain" };
  // A wrapper that calls itself a drop target. A word match: "dropdown" and "backdrop" are not one.
  var DROPZONE_HINT = /(?<![a-z])(drop-?zone|file-?drop|upload-?area)(?![a-z])/i;
  var BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

  function inputType(el) {
    return (dom.attr(el, "type") || "text").trim().toLowerCase();
  }

  function isFileInput(el) {
    return !!el && el.tagName === "INPUT" && inputType(el) === "file";
  }

  function heldFiles(el) {
    var files = el.files;
    return files && files.length ? files.length : 0;
  }

  /** The single file input behind an id, or null (a radio group, a missing id or more than one element is not one). */
  function fileInputFor(doc, id) {
    var els = dom.elementsFor(doc, id);
    return els.length === 1 && isFileInput(els[0]) ? els[0] : null;
  }

  function fileInfo(doc, ids) {
    var out = {};
    if (!Array.isArray(ids)) return out;
    ids.slice(0, MAX_IDS).forEach(function (id) {
      var el = typeof id === "string" ? fileInputFor(doc, id) : null;
      if (!el) return;
      out[id] = {
        accept: dom.attr(el, "accept").trim().slice(0, 300),
        multiple: el.multiple === true,
        name: dom.attr(el, "name").slice(0, 120),
        domId: (el.id || "").slice(0, 120),
        aria: dom.attr(el, "aria-label").slice(0, 120),
        automationId: dom.attr(el, "data-automation-id").trim().slice(0, 120),
        owner: ownerName(el),
        hasFile: heldFiles(el) > 0,
        hiddenNoTwin: hiddenWithoutTwin(doc, el),
      };
    });
    return out;
  }

  // ---- accept ---------------------------------------------------------------------------------------------

  /** True when the `accept` attribute (extensions, mime types, wildcards) allows a file of this name and type. Empty accepts anything. */
  function accepts(accept, name, type) {
    var tokens = String(accept || "").split(",").map(function (t) { return t.trim().toLowerCase(); }).filter(Boolean);
    if (tokens.length === 0) return true;
    var lowerName = name.toLowerCase();
    var lowerType = type.toLowerCase();
    return tokens.some(function (token) {
      if (token === "*/*" || token === "*") return true;
      if (token.charAt(0) === ".") return lowerName.slice(-token.length) === token;
      if (token.slice(-2) === "/*") return lowerType.indexOf(token.slice(0, -1)) === 0;
      return token === lowerType;
    });
  }

  // ---- building the file ----------------------------------------------------------------------------------

  /** A validated { name, type, bytes } from the panel's spec, or null. Only a resume or cover-letter name, of its own type. */
  function checkedSpec(spec) {
    if (!spec || typeof spec !== "object" || typeof spec.name !== "string" || typeof spec.type !== "string" || typeof spec.base64 !== "string") return null;
    var extension = spec.name.slice(spec.name.lastIndexOf(".") + 1);
    var named = RESUME_FILE.test(spec.name) || COVER_FILE.test(spec.name);
    if (!named || TYPES[extension] !== spec.type) return null;
    if (spec.base64.length > Math.ceil(MAX_BYTES * 4 / 3) + 4 || spec.base64.length % 4 !== 0 || !BASE64.test(spec.base64)) return null;
    return { name: spec.name, type: spec.type, base64: spec.base64 };
  }

  function buildFile(win, checked) {
    if (typeof win.File !== "function" || typeof win.DataTransfer !== "function" || typeof win.atob !== "function") return null;
    var binary = win.atob(checked.base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new win.File([bytes], checked.name, { type: checked.type });
  }

  // ---- placing it -----------------------------------------------------------------------------------------

  function fire(win, el, type) {
    el.dispatchEvent(new win.Event(type, { bubbles: true, composed: true }));
  }

  function heldName(el) {
    var files = el.files;
    return files && files.length && files[0] && typeof files[0].name === "string" ? files[0].name : "";
  }

  /** Whether an element calls itself a dropzone by class, id or test id; `byAutomationId` also reads data-automation-id (Workday's "file-upload-drop-zone"). */
  function isDropzone(node, byAutomationId) {
    var hint = (node.className && typeof node.className === "string" ? node.className : "") + " " + (node.id || "") + " " + dom.attr(node, "data-testid") + (byAutomationId ? " " + dom.attr(node, "data-automation-id") : "");
    return DROPZONE_HINT.test(hint);
  }

  /** A nearby ancestor that calls itself a dropzone by class, id or test id, or null. The only element a drop is ever dispatched on. */
  function dropzoneFor(el) {
    var node = el.parentElement;
    for (var depth = 0; node && depth < MAX_CLIMB; depth++, node = node.parentElement) {
      if (isDropzone(node, false)) return node;
    }
    return null;
  }

  /**
   * A sibling of the input that calls itself a dropzone, also by automation id (Workday puts the styled zone beside its hidden
   * input), or null, and only when the parent holds no other upload and the zone shows some text ("Drop file here", a "Select
   * file" button): an empty box is no twin. It counts as the input's visible twin; nothing is ever dropped on it.
   */
  function dropzoneBeside(el) {
    var parent = el.parentElement;
    if (!parent || parent.querySelectorAll("input[type=file]").length !== 1) return null;
    for (var node = parent.firstElementChild; node; node = node.nextElementSibling) {
      if (node !== el && isDropzone(node, true) && dom.collapse(dom.textOf(node)) !== "") return node;
    }
    return null;
  }

  /** The data-automation-id of the nearest ancestor (MAX_CLIMB up) that has one, when it holds this one upload only; else "". */
  function ownerName(el) {
    var node = el.parentElement;
    for (var depth = 0; node && depth < MAX_CLIMB; depth++, node = node.parentElement) {
      var name = dom.attr(node, "data-automation-id").trim();
      if (name) return node.querySelectorAll("input[type=file]").length === 1 ? name.slice(0, 120) : "";
    }
    return "";
  }

  // ---- hidden fields and replaced nodes -------------------------------------------------------------------

  // Decoys that display, visibility and [hidden] do not catch: pushed off the page, collapsed to nothing, fully transparent
  // or clipped away. The usual "visually hidden" CSS (sr-only) is exactly these, so a hit here means "not visible", and a real
  // upload field hidden that way is still fine because its label or dropzone is visible. These are heuristics, not proof.
  var OFFSCREEN_PX = 1000; // an element wholly this far above or left of the document origin cannot be scrolled to in a left-to-right page
  var MAX_UP = 12;
  var TINY_PX = 1;
  var CLIP_RECT = /^rect\(([^)]*)\)$/i;
  var CLIP_INSET = /^inset\(\s*([0-9.]+)(%|px)?/i;

  function styleOf(win, node) {
    try {
      return win.getComputedStyle(node);
    } catch (error) {
      return null;
    }
  }

  /** Opacity 0 or a clip that leaves (almost) nothing, on the node itself (both also hide whatever is inside). */
  function styledAway(style) {
    if (!style) return false;
    if (style.opacity !== "" && style.opacity != null && parseFloat(style.opacity) === 0) return true;
    var rect = CLIP_RECT.exec(String(style.clip || "").trim());
    if (rect) {
      var sides = rect[1].split(/[\s,]+/).filter(Boolean);
      if (sides.length === 4 && sides.every(function (side) { return Math.abs(parseFloat(side)) <= TINY_PX; })) return true;
    }
    var inset = CLIP_INSET.exec(String(style.clipPath || "").trim());
    return !!inset && inset[2] === "%" && parseFloat(inset[1]) >= 50;
  }

  /** The browser lays pages out: the document element has a size. jsdom has none, and then no rect can say anything. */
  function hasLayout(doc) {
    var box = doc.documentElement.getBoundingClientRect();
    return box.width > 0 || box.height > 0;
  }

  function boxAway(win, doc, el) {
    if (!hasLayout(doc)) return false;
    var box = el.getBoundingClientRect();
    if (box.width === 0 || box.height === 0 || (box.width <= TINY_PX && box.height <= TINY_PX)) return true;
    return box.right + (win.scrollX || 0) < -OFFSCREEN_PX || box.bottom + (win.scrollY || 0) < -OFFSCREEN_PX;
  }

  /** True when the element, or an ancestor, is off the page, empty, transparent or clipped away by geometry or style. */
  function looksInvisible(el) {
    var doc = el.ownerDocument;
    var win = doc.defaultView;
    if (!win) return false;
    if (boxAway(win, doc, el)) return true;
    for (var node = el, depth = 0; node && node.nodeType === 1 && depth < MAX_UP; node = node.parentElement, depth++) {
      if (styledAway(styleOf(win, node))) return true;
    }
    return false;
  }

  function isHidden(el) {
    var reason = dom.unusableReason(el);
    return reason === "hidden" || reason === "aria-hidden" || looksInvisible(el);
  }

  function isShownLabel(label) {
    return dom.collapse(dom.textOf(label)) !== "" && dom.unusableReason(label) === "" && !looksInvisible(label);
  }

  var UPLOAD_BUTTON = /^\s*(attach|upload|browse|choose file)/i;

  /** A shown, enabled button beside the input whose text asks for a file ("Attach", "Upload", "Browse", "Choose file"): the styled control a hidden input stands behind. */
  function hasUploadButton(el) {
    var parent = el.parentElement;
    if (!parent) return false;
    return Array.prototype.some.call(parent.children, function (node) {
      return node.tagName === "BUTTON" && !dom.isDisabled(node) && UPLOAD_BUTTON.test(dom.collapse(dom.textOf(node)) || dom.attr(node, "aria-label")) && !isHidden(node);
    });
  }

  /** A shown label for the input (wrapping it or pointing at its id), a shown upload button beside it or a shown dropzone around or beside it: something the applicant can see. */
  function hasVisibleTwin(doc, el) {
    if (hasUploadButton(el)) return true;
    var wrapping = el.closest("label");
    if (wrapping && isShownLabel(wrapping)) return true;
    if (el.id) {
      var labels = doc.querySelectorAll("label[for]");
      for (var i = 0; i < labels.length; i++) if (labels[i].getAttribute("for") === el.id && isShownLabel(labels[i])) return true;
    }
    var zone = dropzoneFor(el);
    if (zone && !isHidden(zone)) return true;
    var beside = dropzoneBeside(el);
    return !!beside && !isHidden(beside);
  }

  /** A file input nobody can see and nothing visible stands for: a honeypot, not an upload field. A visible input is never one. */
  function hiddenWithoutTwin(doc, el) {
    return isHidden(el) && !hasVisibleTwin(doc, el);
  }

  /**
   * The input that is in the page now. The node itself while it is connected; otherwise (the page re-rendered it) the one
   * file input with the same id, else the only one with the same name, else null (never a guess between several).
   */
  function liveInput(doc, el) {
    if (el.isConnected) return el;
    var byId = el.id ? doc.getElementById(el.id) : null;
    if (isFileInput(byId)) return byId;
    var name = dom.attr(el, "name");
    if (name === "") return null;
    var same = Array.prototype.filter.call(doc.querySelectorAll("input[type=file]"), function (candidate) { return dom.attr(candidate, "name") === name; });
    return same.length === 1 ? same[0] : null;
  }

  function dropOn(win, zone, transfer) {
    ["dragenter", "dragover", "drop"].forEach(function (type) {
      var event;
      if (typeof win.DragEvent === "function") {
        event = new win.DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: transfer });
      } else {
        event = new win.Event(type, { bubbles: true, cancelable: true, composed: true });
        Object.defineProperty(event, "dataTransfer", { value: transfer });
      }
      zone.dispatchEvent(event);
    });
  }

  /** The element is still one scanned file field with the panel's label (an SPA can re-use a node for another question). */
  function isSameField(el, label) {
    if (typeof label !== "string") return false;
    var wanted = dom.clean(label).text;
    var entry = jf.describeFields(el.ownerDocument).filter(function (f) { return f.els.indexOf(el) !== -1; })[0];
    return !!entry && entry.widget === "file" && entry.label === wanted;
  }

  function fail(reason) {
    return { ok: false, reason: reason };
  }

  /** Why this input may not be written to now, or "": disabled, a hidden honeypot, another question's node, or a file already held. */
  function placeProblem(doc, el, label) {
    if (dom.isDisabled(el)) return "disabled";
    if (hiddenWithoutTwin(doc, el)) return "hidden-field";
    if (!isSameField(el, label)) return "stale-field";
    if (heldFiles(el) > 0) return "has-file";
    return "";
  }

  function attachFile(doc, id, spec) {
    if (dom.isLinkedInPage(doc)) return fail("linkedin");
    var el = typeof id === "string" ? fileInputFor(doc, id) : null;
    if (!el) return fail(dom.elementsFor(doc, id).length === 0 ? "field-gone" : "not-a-file-input");
    var label = spec && spec.label;
    var problem = placeProblem(doc, el, label);
    if (problem) return fail(problem);
    var checked = checkedSpec(spec);
    if (!checked) return fail("bad-file");
    if (!accepts(dom.attr(el, "accept"), checked.name, checked.type)) return fail("not-accepted");
    var win = doc.defaultView;
    var file = buildFile(win, checked);
    if (!file) return fail("unsupported");
    var transfer = new win.DataTransfer();
    transfer.items.add(file);
    el.files = transfer.files;
    fire(win, el, "input");
    fire(win, el, "change");
    // The page may have swapped the node while handling the events: only the live node says whether the file was kept.
    var live = liveInput(doc, el);
    if (!live) return fail("replaced");
    if (heldName(live) === checked.name) return { ok: true, name: checked.name, via: "input" };
    // A node the page put in its place has not been checked yet: it gets the same checks as the scanned one before a drop.
    if (live !== el) {
      problem = placeProblem(doc, live, label) || (accepts(dom.attr(live, "accept"), checked.name, checked.type) ? "" : "not-accepted");
      if (problem) return fail(problem);
    }
    var zone = dropzoneFor(live);
    if (!zone) return fail("not-kept");
    var dropped = new win.DataTransfer();
    dropped.items.add(file);
    dropOn(win, zone, dropped);
    live = liveInput(doc, live);
    if (!live) return fail("replaced");
    // A dropzone widget often shows the file without ever setting input.files: the drop was tried, the page must be read by eye.
    return heldName(live) === checked.name ? { ok: true, name: checked.name, via: "drop" } : fail("drop-unverified");
  }

  root.__jf.fileInfo = fileInfo;
  root.__jf.attachFile = attachFile;
  root.__jf.acceptsFile = accepts;
})(typeof globalThis !== "undefined" ? globalThis : this);
