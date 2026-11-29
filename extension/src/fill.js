/*
 * fill.js: applyPlan(doc, plan) and readBack(doc, ids), run in the application page on an explicit user click.
 *
 * LOADING: a classic script that needs src/dom.js loaded first (it throws a clear error otherwise). It exposes
 * `globalThis.__jf.applyPlan` and `globalThis.__jf.readBack`. See the header of dom.js for how the files are
 * injected and tested. Ids are the data-jf-id values scanForm (labels.js) put on the page.
 *
 * applyPlan(doc, plan, { overwrite }) fills ONLY plan items with action "fill" and widget text, textarea, select or
 * radio, and only when the element is still present, unique, enabled, visible and not readonly, and still the same
 * question: a dry re-scan must give the element the plan's label and widget, else the item is skipped as "stale-field"
 * (an SPA can re-use a node, and its data-jf-id, for another question). The check is repeated from a fresh dry scan for
 * every item, because filling one field can run page handlers that relabel a later one. A field that already holds a DIFFERENT
 * non-empty answer is skipped as "already-filled" unless overwrite is true; the same answer counts as filled. It sets values through the prototype's native
 * setter (so a React-controlled input does not swallow the write) and dispatches input, change, blur and focusout.
 * A select is matched by folded option text (chosen_option first, then value); a radio is chosen by its option label
 * with `checked = true` plus input and change events.
 *
 * Hard limits: it never touches a checkbox or file input, never calls click() on anything, never dispatches a click,
 * never submits or navigates, and writes nothing on a LinkedIn page (every item is skipped as "linkedin"; the panel
 * refuses there too). A plan that names the wrong widget for an element is refused, not obeyed. A react-select or
 * typeahead item is never filled here: combo.js commits those (owner ruling 2026-11-28) and uses planTarget below
 * for the same presence, usability and same-question checks.
 *
 * highlight(doc, items) outlines the plan items the applicant must handle (action suggest, manual or copy) through one
 * data-jf-flag attribute and one <style id="jf-highlight-style">; clearHighlights(doc) removes both. See below.
 *
 * readBack reports what the page holds for the ids: a string, or a list of strings for a multi-select or a multi-file
 * input. A file input reports file NAMES only (never contents); a checkbox reports "true" only when checked; a widget
 * the extension cannot read reports "".
 */
(function (root) {
  "use strict";

  var jf = root.__jf;
  var dom = jf && jf.dom;
  if (!dom) throw new Error("jf: src/dom.js must be injected before src/fill.js");
  if (!jf.describeFields) throw new Error("jf: src/labels.js must be injected before src/fill.js");

  var STALE = "stale-field";
  var ALREADY_FILLED = "already-filled";
  var FILLABLE = { text: 1, textarea: 1, select: 1, radio: 1 };
  var TEXT_INPUT_TYPES = { "": 1, text: 1, email: 1, tel: 1, url: 1, search: 1, number: 1 };
  var MAX_VALUE = 20000;
  var SINGLE_VALUE = '[class*="single-value" i],[class*="singleValue" i]';
  var MAX_CLIMB = 3;

  function skip(skipped, id, reason) {
    skipped.push({ id: typeof id === "string" ? id : "", reason: reason });
  }

  function inputType(el) {
    return (dom.attr(el, "type") || "text").trim().toLowerCase();
  }

  // ---- writing --------------------------------------------------------------------------------------------

  /** Set a property through the prototype's own setter, bypassing any instance-level wrapper (React's value tracker). */
  function nativeSet(win, el, protoName, prop, value) {
    var proto = win[protoName] && win[protoName].prototype;
    var descriptor = proto && Object.getOwnPropertyDescriptor(proto, prop);
    if (descriptor && descriptor.set) descriptor.set.call(el, value);
    else el[prop] = value;
  }

  function fire(win, el, type, bubbles) {
    var Ctor = type === "blur" || type === "focusout" ? win.FocusEvent || win.Event : win.Event;
    el.dispatchEvent(new Ctor(type, { bubbles: bubbles, composed: true }));
  }

  function notify(win, el) {
    fire(win, el, "input", true);
    fire(win, el, "change", true);
    fire(win, el, "blur", false);
    fire(win, el, "focusout", true);
  }

  function candidates(item) {
    return [item.chosen_option, item.value].filter(function (v) { return typeof v === "string" && dom.fold(v) !== ""; });
  }

  function fillText(win, el, item, overwrite) {
    var isArea = el.tagName === "TEXTAREA";
    if (!isArea && !(el.tagName === "INPUT" && TEXT_INPUT_TYPES[inputType(el)])) return "not a plain text field";
    if (typeof item.value !== "string" || item.value === "") return "no value to write";
    if (el.maxLength > -1 && item.value.length > el.maxLength) return "value is longer than the field allows";
    var current = String(el.value);
    if (!overwrite && current.trim() !== "") return dom.fold(current) === dom.fold(item.value) ? "" : ALREADY_FILLED;
    nativeSet(win, el, isArea ? "HTMLTextAreaElement" : "HTMLInputElement", "value", item.value);
    notify(win, el);
    return "";
  }

  /** A select "holds" an answer when a non-placeholder option is chosen that is not just the browser's default first option. */
  function heldOption(el) {
    var chosen = el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
    if (!chosen || chosen.value === "") return null;
    return el.selectedIndex === 0 && !chosen.defaultSelected ? null : chosen;
  }

  function fillSelect(win, el, item, overwrite) {
    if (el.tagName !== "SELECT" || el.multiple) return "not a single-choice select";
    var wanted = candidates(item).map(dom.fold);
    for (var w = 0; w < wanted.length; w++) {
      for (var i = 0; i < el.options.length; i++) {
        var option = el.options[i];
        if (option.disabled || option.value === "" || dom.fold(option.textContent) !== wanted[w]) continue;
        var held = overwrite ? null : heldOption(el);
        if (held) return dom.fold(held.textContent) === wanted[w] ? "" : ALREADY_FILLED;
        el.selectedIndex = i;
        notify(win, el);
        return "";
      }
    }
    return "no option matches the planned answer";
  }

  function fillRadio(win, els, item, forMap, cache, overwrite) {
    var wanted = candidates(item).map(dom.fold);
    for (var w = 0; w < wanted.length; w++) {
      for (var i = 0; i < els.length; i++) {
        var radio = els[i];
        if (dom.fold(dom.radioLabel(radio, forMap)) !== wanted[w]) continue;
        if (dom.unusableReason(radio, cache)) continue;
        var held = overwrite ? null : els.filter(function (r) { return r.checked; })[0];
        if (held) return held === radio ? "" : ALREADY_FILLED;
        // NOTE: a React-controlled radio listens for `click`, not change/input, so this no-click set may be ignored
        // by React (its state stays unanswered and a re-render can undo it). We never click; the panel therefore reads
        // back after a delay and records a reverted answer as "assumed" (see record.js), and the manual checklist covers it.
        nativeSet(win, radio, "HTMLInputElement", "checked", true);
        fire(win, radio, "input", true);
        fire(win, radio, "change", true);
        return "";
      }
    }
    return "no enabled radio option matches the planned answer";
  }

  /** The element(s) must still be one scanned field with the plan's label and widget. */
  function isSameField(item, els, ctx) {
    if (typeof item.label !== "string") return false;
    var wantedLabel = dom.clean(item.label).text;
    var entry = ctx.fields().filter(function (f) { return els.some(function (el) { return f.els.indexOf(el) !== -1; }); })[0];
    if (!entry || entry.widget !== item.widget || entry.label !== wantedLabel) return false;
    // every tagged element must belong to that field (a page-planted id on another radio is not ours); one that is no longer usable is simply not scanned
    return els.every(function (el) { return entry.els.indexOf(el) !== -1 || dom.unusableReason(el, ctx.cache) !== ""; });
  }

  /** The element(s) a plan item names, checked: present, unique (radios aside), usable and still the same question. */
  function targetOf(doc, item, ctx) {
    var els = dom.elementsFor(doc, item.id);
    if (els.length === 0) return { els: els, reason: "field is no longer on the page" };
    if (item.widget === "radio") {
      var allRadios = els.every(function (el) { return el.tagName === "INPUT" && inputType(el) === "radio"; });
      if (!allRadios) return { els: els, reason: "plan says radio but the element is not" };
    } else {
      if (els.length > 1) return { els: els, reason: "more than one element carries this id" };
      var reason = dom.unusableReason(els[0], ctx.cache);
      if (reason) return { els: els, reason: "field is " + reason };
    }
    return { els: els, reason: isSameField(item, els, ctx) ? "" : STALE };
  }

  function fillOne(win, doc, item, ctx) {
    if (item.action !== "fill") return 'action is "' + describe(item.action) + '", not fill';
    if (!FILLABLE[item.widget]) return 'widget "' + describe(item.widget) + '" is never autofilled';
    var target = targetOf(doc, item, ctx);
    if (target.reason) return target.reason;
    var els = target.els;
    if (item.widget === "radio") return fillRadio(win, els, item, ctx.forMap(), ctx.cache, ctx.overwrite);
    if (item.widget === "select") return fillSelect(win, els[0], item, ctx.overwrite);
    return fillText(win, els[0], item, ctx.overwrite);
  }

  /** A plan value as text for a reason string, without ever calling a page-supplied toString. */
  function describe(value) {
    return typeof value === "string" ? value.slice(0, 40) : typeof value;
  }

  function newContext(doc, opts) {
    var forMap = null;
    var fields = null;
    return {
      cache: new Map(),
      overwrite: !!(opts && opts.overwrite === true),
      forMap: function () { return forMap || (forMap = dom.labelForMap(doc)); },
      // A dry scan of the page as it is NOW. A write can run page handlers that relabel or remove later fields, so the
      // scan is dropped after every write and taken again before the next item is checked.
      fields: function () { return fields || (fields = jf.describeFields(doc)); },
      forget: function () { fields = null; },
    };
  }

  /** { els, reason } for one plan item, from a fresh dry scan: reason "" when the item still names one usable field. */
  function planTarget(doc, item) {
    if (!item || typeof item !== "object") return { els: [], reason: "plan item is not an object" };
    return targetOf(doc, item, newContext(doc, null));
  }

  function applyPlan(doc, plan, opts) {
    var filled = [];
    var skipped = [];
    if (!Array.isArray(plan)) return { filled: filled, skipped: skipped };
    // Never write on LinkedIn (AGENTS.md), whatever the panel asked: the check lives here too, not only in the panel.
    if (dom.isLinkedInPage(doc)) {
      plan.forEach(function (item) { skip(skipped, item && item.id, "linkedin"); });
      return { filled: filled, skipped: skipped };
    }
    var win = doc.defaultView;
    var ctx = newContext(doc, opts);
    plan.forEach(function (item) {
      if (!item || typeof item !== "object") return skip(skipped, "", "plan item is not an object");
      if (filled.indexOf(item.id) !== -1) return skip(skipped, item.id, "this field was already filled by an earlier plan item");
      var reason = fillOne(win, doc, item, ctx);
      ctx.forget();
      if (reason) skip(skipped, item.id, reason);
      else filled.push(item.id);
    });
    return { filled: filled, skipped: skipped };
  }

  // ---- reading --------------------------------------------------------------------------------------------

  function limit(text) {
    return text.length > MAX_VALUE ? text.slice(0, MAX_VALUE) : text;
  }

  function selectedText(option) {
    return dom.clean(option.textContent, 300).text;
  }

  /** The committed value of a react-select style widget: the nearest single-value element that belongs to this field only. */
  function committedValue(el) {
    var id = el.getAttribute(dom.ID_ATTR);
    var scope = el;
    for (var depth = 0; depth <= MAX_CLIMB && scope; depth++, scope = scope.parentElement) {
      var tagged = scope.querySelectorAll("[" + dom.ID_ATTR + "]");
      for (var i = 0; i < tagged.length; i++) if (tagged[i].getAttribute(dom.ID_ATTR) !== id) return "";
      var shown = scope.querySelector(SINGLE_VALUE);
      if (shown) return dom.clean(dom.textOf(shown), MAX_VALUE).text;
    }
    return "";
  }

  function readFiles(el) {
    var names = [];
    var files = el.files || [];
    for (var i = 0; i < files.length && i < 50; i++) if (files[i] && typeof files[i].name === "string") names.push(files[i].name);
    return names.length > 1 ? names : names[0] || "";
  }

  function readInput(el, els) {
    var type = inputType(el);
    if (type === "radio") {
      var forMap = dom.labelForMap(el.ownerDocument);
      for (var i = 0; i < els.length; i++) if (els[i].checked) return dom.radioLabel(els[i], forMap);
      return "";
    }
    if (type === "checkbox") return el.checked ? "true" : "";
    if (type === "file") return readFiles(el);
    if (dom.attr(el, "type") === "" || TEXT_INPUT_TYPES[type] || type === "date" || type === "month" || type === "datetime-local" || type === "week") {
      if (els.length > 1) {
        var parts = els.map(function (segment) { return String(segment.value).trim(); });
        return parts.every(Boolean) ? parts.join("/") : "";
      }
      var combo = dom.attr(el, "role").toLowerCase() === "combobox" || el.closest("[role=combobox]");
      var committed = combo ? committedValue(el) : "";
      if (committed) return committed;
      return el.closest("[role=combobox]") && dom.attr(el, "role").toLowerCase() !== "combobox" ? "" : limit(String(el.value).trim());
    }
    return "";
  }

  function readOne(els) {
    var el = els[0];
    if (!el) return "";
    var tag = el.tagName;
    if (tag === "INPUT") return readInput(el, els);
    if (tag === "TEXTAREA") return limit(String(el.value).trim());
    if (tag === "SELECT") {
      var chosen = Array.prototype.filter.call(el.options, function (o) { return o.selected && o.value !== ""; }).map(selectedText);
      if (el.multiple) return chosen;
      return chosen[0] || "";
    }
    var role = dom.attr(el, "role").toLowerCase();
    if (role === "checkbox") return dom.isTrue(el, "aria-checked") ? "true" : "";
    if (role === "combobox") return committedValue(el);
    return "";
  }

  function readBack(doc, ids) {
    var out = {};
    if (!Array.isArray(ids)) return out;
    ids.forEach(function (id) {
      if (typeof id !== "string" || !dom.JF_ID.test(id)) return;
      out[id] = readOne(dom.elementsFor(doc, id));
    });
    return out;
  }

  // ---- highlighting ---------------------------------------------------------------------------------------

  var STYLE_ID = "jf-highlight-style";
  var FLAG_ATTR = "data-jf-flag";
  var FLAG_ACTIONS = { suggest: 1, manual: 1, copy: 1 };
  var FLAG_CSS = "[data-jf-flag]{outline:2px solid #e8a317 !important;outline-offset:2px !important}";

  /** Removes the highlight style element and every data-jf-flag attribute this file added. Returns { cleared: n }. */
  function clearHighlights(doc) {
    var style = doc.getElementById(STYLE_ID);
    if (style && style.parentNode) style.parentNode.removeChild(style);
    var flagged = doc.querySelectorAll("[" + FLAG_ATTR + "]");
    Array.prototype.forEach.call(flagged, function (el) { el.removeAttribute(FLAG_ATTR); });
    return { cleared: flagged.length };
  }

  /** A copy row is only worth an outline while its field is still unanswered. */
  function answered(doc, id) {
    var value = readBack(doc, [id])[id];
    return Array.isArray(value) ? value.length > 0 : typeof value === "string" && value !== "";
  }

  /**
   * Outlines the fields the applicant must handle: plan items whose action is suggest, manual or an unanswered copy. Items are
   * { id, action } (extra keys are ignored). Refreshes: old flags and the style element go first, so a repeat call never
   * duplicates either. The flag value is one of those three action names, never page or server text. Changes no value,
   * adds no handler and fires no event. On a LinkedIn page it does nothing at all. Returns { flagged: <number of elements> }.
   */
  function highlight(doc, items) {
    if (dom.isLinkedInPage(doc)) return { flagged: 0 }; // read-only host: no attribute, no style element
    clearHighlights(doc);
    var flagged = 0;
    if (!Array.isArray(items)) return { flagged: 0 };
    items.forEach(function (item) {
      if (!item || typeof item !== "object" || typeof item.action !== "string" || !Object.prototype.hasOwnProperty.call(FLAG_ACTIONS, item.action)) return;
      if (item.action === "copy" && answered(doc, item.id)) return;
      dom.elementsFor(doc, item.id).forEach(function (el) {
        el.setAttribute(FLAG_ATTR, item.action);
        flagged += 1;
      });
    });
    if (flagged > 0) {
      var style = doc.createElement("style");
      style.id = STYLE_ID;
      style.textContent = FLAG_CSS;
      (doc.head || doc.documentElement).appendChild(style);
    }
    return { flagged: flagged };
  }

  root.__jf.applyPlan = applyPlan;
  root.__jf.planTarget = planTarget;
  root.__jf.highlight = highlight;
  root.__jf.clearHighlights = clearHighlights;
  root.__jf.readBack = readBack;
})(typeof globalThis !== "undefined" ? globalThis : this);
