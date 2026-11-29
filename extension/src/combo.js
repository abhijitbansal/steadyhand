/*
 * combo.js: applyAll(doc, plan, opts), run in the application page on an explicit user click (Fill, Overwrite, Fill and attach).
 *
 * LOADING: a classic script injected after src/dom.js, src/labels.js and src/fill.js (it throws a clear error otherwise).
 * It exposes `globalThis.__jf.applyAll`. page.js injects the files; the tests load them into jsdom the same way.
 *
 * applyAll fills the plain fields through applyPlan (fill.js), then commits each react-select and typeahead item, one
 * at a time. Such a dropdown lists its options only when it opens, so it cannot be set by value (owner ruling 2026-11-28):
 *   1. the item must be action "fill" with option_texts, and planTarget (fill.js) must find the same usable question;
 *   2. an answer already committed is kept: the same one counts as filled, a different one is "already-filled" unless
 *      overwrite is true;
 *   3. each planned option text in turn is typed into the dropdown's own text box (native setter and an input event);
 *      the shown options are read from its listbox, and only an option whose text EQUALS the planned text (case,
 *      spacing and compatibility forms folded) is taken, never a nearest or substring match;
 *   4. ArrowDown moves the highlight until the highlighted option is that option (read from aria-activedescendant or
 *      the option's is-focused class); if the highlight cannot be read, or never reaches it, nothing is pressed;
 *   5. only then is Enter pressed; the committed value must then equal the planned text AND the menu must be closed (a typeahead
 *      reads back its own box, which still holds the typed text if the page ignored the Enter). Otherwise what was typed is
 *      cleared, Escape closes the menu and the field is reported as not kept.
 *   When no planned text is offered, what was typed is cleared and Escape closes the menu.
 *
 * Hard limits: the only events it sends are an input event on the dropdown's text box and a keydown of Enter, ArrowDown
 * or Escape to that same text box (press() below is the one place a key is built). Never a click, mouse, pointer or
 * touch event, never keyup or keypress, never submit. A key sent by a script has no default action, so the browser itself
 * never submits the form on it; the keydown does bubble (React listens at the root, so it must), so a page's own keydown
 * handler sees it too, which is why Enter is sent only while the dropdown's menu is open with the exact option
 * highlighted (react-select consumes that Enter). Nothing on a LinkedIn page (every item is skipped as "linkedin").
 */
(function (root) {
  "use strict";

  var jf = root.__jf;
  var dom = jf && jf.dom;
  if (!dom || !jf.applyPlan || !jf.planTarget || !jf.readBack) throw new Error("jf: src/dom.js, src/labels.js and src/fill.js must be injected before src/combo.js");

  var COMBO = { "react-select": 1, typeahead: 1 };
  var KEY_CODES = { Enter: 13, ArrowDown: 40, Escape: 27 };
  var ALREADY_FILLED = "already-filled";
  var NO_MATCH = "no option matches the planned answer";
  var NOT_KEPT = "the dropdown did not keep the answer";
  var POLL_MS = 50;
  var WAIT_MS = 1500; // options can load from the network (a location typeahead)
  var SETTLE_MS = 250; // options shown, none equal: wait this long for a late list before giving up on a text
  var STEP_MS = 30;
  var MAX_TEXTS = 10;
  var MAX_STEPS = 50;
  var MAX_CLIMB = 6;
  var FOCUSED_TOKEN = /(?:^|-|__)is-focused$|^focused$|--focused$/i; // react-select's "select__option--is-focused", and plain "focused"
  var NOT_FOCUSED_TOKEN = /(?:^|[-_])(?:not|un)-?focused$/i;

  function wait(win, ms) {
    return new Promise(function (resolve) { win.setTimeout(resolve, ms); });
  }

  /** The one place a key is sent: a keydown of Enter, ArrowDown or Escape to the dropdown's own text box. */
  function press(win, input, key) {
    if (!Object.prototype.hasOwnProperty.call(KEY_CODES, key)) throw new Error("jf: that key is never sent");
    var code = KEY_CODES[key];
    input.dispatchEvent(new win.KeyboardEvent("keydown", { key: key, code: key, keyCode: code, which: code, bubbles: true, cancelable: true, composed: true }));
  }

  /** Type into the text box through the prototype's setter (React's value tracker is bypassed) and tell the page. */
  function typeText(win, input, text) {
    var descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
    descriptor.set.call(input, text);
    input.dispatchEvent(new win.Event("input", { bubbles: true, composed: true }));
  }

  function isTextBox(el) {
    var type = (dom.attr(el, "type") || "text").trim().toLowerCase();
    return el.tagName === "INPUT" && (type === "text" || type === "search" || type === "");
  }

  function textOf(option) {
    return dom.clean(dom.textOf(option), 300).text;
  }

  /** The listbox this text box controls: by aria-controls / aria-owns, else the nearest one around this field only. */
  function listboxOf(doc, input) {
    var ids = (dom.attr(input, "aria-controls") + " " + dom.attr(input, "aria-owns")).split(/\s+/).filter(Boolean);
    for (var i = 0; i < ids.length; i++) {
      var named = doc.getElementById(ids[i]);
      if (named) return named;
    }
    var own = input.getAttribute(dom.ID_ATTR);
    var scope = input.parentElement;
    for (var depth = 0; depth < MAX_CLIMB && scope; depth++, scope = scope.parentElement) {
      var tagged = scope.querySelectorAll("[" + dom.ID_ATTR + "]");
      for (var t = 0; t < tagged.length; t++) if (tagged[t].getAttribute(dom.ID_ATTR) !== own) return null; // another field's box
      var box = scope.querySelector("[role=listbox]");
      if (box) return box;
    }
    return null;
  }

  function optionsOf(doc, input) {
    var box = listboxOf(doc, input);
    if (!box) return [];
    return Array.prototype.filter.call(box.querySelectorAll("[role=option]"), function (option) {
      return !dom.isTrue(option, "aria-disabled");
    });
  }

  function highlighted(doc, input, options) {
    var active = dom.attr(input, "aria-activedescendant");
    var byId = active ? doc.getElementById(active) : null;
    if (byId && options.indexOf(byId) !== -1) return byId;
    return options.filter(isFocusedOption)[0] || null;
  }

  /** One class token names the highlight; "not-focused", "unfocused" and the like never do. */
  function isFocusedOption(option) {
    return dom.attr(option, "class").split(/\s+/).some(function (token) { return FOCUSED_TOKEN.test(token) && !NOT_FOCUSED_TOKEN.test(token); });
  }

  function sameText(a, b) {
    return dom.fold(a) !== "" && dom.fold(a) === dom.fold(b);
  }

  /** The option whose text equals `text`, waiting for the list to render (and to load, for a remote list). */
  async function findOption(win, doc, input, text) {
    var shownFor = 0;
    for (var waited = 0; waited <= WAIT_MS; waited += POLL_MS) {
      var options = optionsOf(doc, input);
      var match = options.filter(function (option) { return sameText(textOf(option), text); })[0];
      if (match) return match;
      shownFor = options.length > 0 ? shownFor + POLL_MS : 0;
      if (shownFor > SETTLE_MS) return null;
      await wait(win, POLL_MS);
    }
    return null;
  }

  /** Moves the highlight with ArrowDown until the highlighted option's text equals `text`. False when it cannot. */
  async function highlight(win, doc, input, text) {
    for (var step = 0; step <= MAX_STEPS; step++) {
      var options = optionsOf(doc, input);
      var current = highlighted(doc, input, options);
      if (current && sameText(textOf(current), text)) return true;
      if (!current || options.length === 0 || step >= options.length) return false; // no readable highlight, or a full lap
      press(win, input, "ArrowDown");
      await wait(win, STEP_MS);
    }
    return false;
  }

  /**
   * The option took: the read-back equals the planned text AND the menu is closed. A typeahead reads back its own text box, which still
   * holds the typed text when a page ignores the Enter, so the read-back alone would claim an answer nobody committed.
   */
  function kept(doc, input, id, text) {
    return sameText(committed(doc, id), text) && dom.attr(input, "aria-expanded") !== "true" && optionsOf(doc, input).length === 0;
  }

  /** Clear what was typed and close the menu. */
  function closeMenu(win, input) {
    if (String(input.value) !== "") typeText(win, input, "");
    press(win, input, "Escape");
  }

  function committed(doc, id) {
    var value = jf.readBack(doc, [id])[id];
    return typeof value === "string" ? value : "";
  }

  function plannedTexts(item) {
    var texts = Array.isArray(item.option_texts) ? item.option_texts : [];
    return texts.filter(function (text) { return typeof text === "string" && dom.fold(text) !== ""; }).slice(0, MAX_TEXTS);
  }

  async function commitOne(win, doc, item, overwrite) {
    if (item.action !== "fill") return "action is not fill";
    if (!COMBO[item.widget]) return "not a dropdown";
    var texts = plannedTexts(item);
    if (texts.length === 0) return "no option text to look for";
    var target = jf.planTarget(doc, item);
    if (target.reason) return target.reason;
    var input = target.els[0];
    if (!input || !isTextBox(input)) return "the dropdown has no text box to type into";
    var held = committed(doc, item.id);
    if (held !== "") {
      if (texts.some(function (text) { return sameText(held, text); })) return "";
      if (!overwrite) return ALREADY_FILLED;
    }
    input.focus();
    try {
      for (var i = 0; i < texts.length; i++) {
        typeText(win, input, texts[i]);
        if (!(await findOption(win, doc, input, texts[i]))) continue;
        if (!(await highlight(win, doc, input, texts[i]))) break;
        press(win, input, "Enter");
        await wait(win, STEP_MS);
        if (kept(doc, input, item.id, texts[i])) return "";
        closeMenu(win, input); // the page ignored the Enter: the typed text is not an answer
        return NOT_KEPT;
      }
      closeMenu(win, input);
      return NO_MATCH;
    } finally {
      input.blur();
    }
  }

  async function applyAll(doc, plan, opts) {
    if (!Array.isArray(plan)) return { filled: [], skipped: [] };
    var isCombo = function (item) { return !!(item && typeof item === "object" && COMBO[item.widget]); };
    var out = jf.applyPlan(doc, plan.filter(function (item) { return !isCombo(item); }), opts);
    var combos = plan.filter(isCombo);
    if (dom.isLinkedInPage(doc)) { // applyPlan refused the rest already; these get the same answer
      combos.forEach(function (item) { out.skipped.push({ id: typeof item.id === "string" ? item.id : "", reason: "linkedin" }); });
      return out;
    }
    var win = doc.defaultView;
    var overwrite = !!(opts && opts.overwrite === true);
    for (var i = 0; i < combos.length; i++) {
      var item = combos[i];
      var id = typeof item.id === "string" ? item.id : "";
      if (out.filled.indexOf(id) !== -1) {
        out.skipped.push({ id: id, reason: "this field was already filled by an earlier plan item" });
        continue;
      }
      var reason;
      try {
        reason = await commitOne(win, doc, item, overwrite);
      } catch (error) {
        reason = "the dropdown could not be filled";
      }
      if (reason) out.skipped.push({ id: id, reason: reason });
      else out.filled.push(id);
    }
    return out;
  }

  root.__jf.applyAll = applyAll;
})(typeof globalThis !== "undefined" ? globalThis : this);
