/*
 * combo.js: applyAll(doc, plan, opts), run in the application page on an explicit user click (Fill, Overwrite, Fill and attach).
 *
 * LOADING: a classic script injected after src/dom.js, src/labels.js, src/fill.js and src/press.js (it throws a clear error otherwise).
 * It exposes `globalThis.__jf.applyAll`. page.js injects the files; the tests load them into jsdom the same way.
 *
 * applyAll fills the plain fields through applyPlan (fill.js), then commits each react-select and typeahead item, one
 * at a time. Such a dropdown lists its options only when it opens, so it cannot be set by value (owner ruling 2026-11-28):
 *   1. the item must be action "fill" with option_texts, and planTarget (fill.js) must find the same usable question;
 *   2. an answer already committed is kept: the same one counts as filled, a different one is "already-filled" unless
 *      overwrite is true;
 *   3. the dropdown is opened (press.js openList). Only an option whose text EQUALS a planned text (case, spacing and
 *      compatibility forms folded) is taken, never a nearest or substring match. When none is shown, each planned text is typed into the
 *      dropdown's own text box, for a list that loads or filters as you type;
 *   4. that option is pressed (press.js pressOption, which refuses anything else), and the committed value must then equal the
 *      planned text AND the list must be closed. Otherwise what was typed is cleared, Escape closes the list and the field is
 *      reported as not kept.
 *
 * The only event this file sends itself is the input event of typing. Any submit event the page sends while it runs is cancelled
 * and reported as `submitStopped`. Nothing on a LinkedIn page (every item is skipped as "linkedin").
 */
(function (root) {
  "use strict";

  var jf = root.__jf;
  var dom = jf && jf.dom;
  if (!dom || !jf.applyPlan || !jf.planTarget || !jf.readBack || !jf.pressOption) throw new Error("jf: src/dom.js, src/labels.js, src/fill.js and src/press.js must be injected before src/combo.js");

  var COMBO = { "react-select": 1, typeahead: 1 };
  var ALREADY_FILLED = "already-filled";
  var NO_MATCH = "no option matches the planned answer";
  var NOT_KEPT = "the dropdown did not keep the answer";
  var RUNNING = "another fill is still running on this page";
  var SEVERAL = "this list takes several answers and already holds one: change it yourself";
  var POLL_MS = 50;
  var WAIT_MS = 1500; // options can load from the network (a location typeahead)
  var SETTLE_MS = 250; // options shown, none equal: wait this long for a late list before giving up on a text
  var KEEP_MS = 600; // how long a page may take to show the pressed option as its answer
  var MAX_TEXTS = 10;
  var DIAL_CODE = /\s\+\d{1,4}$/;

  function wait(win, ms) {
    return new Promise(function (resolve) { win.setTimeout(resolve, ms); });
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

  function sameText(a, b) {
    return dom.fold(a) !== "" && dom.fold(a) === dom.fold(b);
  }

  /** The option with exactly this text; failing that, the one that is this text and a dial code ("United States +1", a phone's country list). */
  function exact(options, text) {
    return options.filter(function (option) { return sameText(textOf(option), text); })[0]
      || options.filter(function (option) { return DIAL_CODE.test(textOf(option)) && sameText(textOf(option).replace(DIAL_CODE, ""), text); })[0]
      || null;
  }

  /** The option whose text equals `text`, waiting for the list to render (and to load, for a remote list). */
  async function findOption(win, doc, input, text) {
    var shownFor = 0;
    for (var waited = 0; waited <= WAIT_MS; waited += POLL_MS) {
      var options = jf.listOptions(doc, input);
      var match = exact(options, text);
      if (match) return match;
      shownFor = options.length > 0 ? shownFor + POLL_MS : 0;
      if (shownFor > SETTLE_MS) return null;
      await wait(win, POLL_MS);
    }
    return null;
  }

  /** The planned option: among those the open list shows, else by typing each planned text. */
  async function planned(win, doc, input, options, texts) {
    for (var i = 0; i < texts.length; i++) {
      var shown = exact(options, texts[i]);
      if (shown) return { option: shown, text: texts[i] };
    }
    for (var t = 0; isTextBox(input) && t < texts.length; t++) {
      typeText(win, input, texts[t]);
      var found = await findOption(win, doc, input, texts[t]);
      if (found) return { option: found, text: texts[t] };
    }
    return null;
  }

  /**
   * The option took: the read-back equals the planned text (or the page now shows that option in short) AND the list is closed. A typeahead reads back its own text box, which still
   * holds the typed text when a page ignores the press, so the read-back alone would claim an answer nobody committed.
   */
  async function kept(win, doc, input, id, text, optionText, drawnBefore) {
    for (var waited = 0; waited <= KEEP_MS; waited += POLL_MS) {
      await wait(win, POLL_MS);
      if (dom.isTrue(input, "aria-expanded") || jf.listOptions(doc, input).length > 0) continue;
      if (sameText(committed(doc, id), text) || jf.rememberPick(input, text, optionText, drawnBefore)) return true;
    }
    return false;
  }

  /** Clear what was typed, close the list and leave the field. */
  async function giveUp(win, doc, input) {
    if (isTextBox(input) && String(input.value) !== "") typeText(win, input, "");
    await jf.closeList(doc, input);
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
    var held = committed(doc, item.id);
    if (held !== "") {
      if (texts.some(function (text) { return sameText(held, text); })) return "";
      if (!overwrite) return ALREADY_FILLED;
    } else if (!overwrite && jf.holdsUnread(input)) return jf.CANNOT_TELL;
    var options = await jf.openList(doc, item);
    if (held !== "" && jf.takesSeveral(doc, input)) { // a press would add to the answer, not replace it
      await jf.closeList(doc, input);
      return SEVERAL;
    }
    var choice = await planned(win, doc, input, options, texts);
    var optionText = choice ? textOf(choice.option) : "";
    var before = jf.drawnAnswer(input);
    var reason = choice ? jf.pressOption(doc, item, choice.option) : NO_MATCH;
    if (!reason && (await kept(win, doc, input, item.id, choice.text, optionText, before))) {
      await jf.closeList(doc, input);
      return "";
    }
    await giveUp(win, doc, input);
    return reason || NOT_KEPT;
  }

  async function applyAll(doc, plan, opts) {
    if (!Array.isArray(plan)) return { filled: [], skipped: [] };
    var isCombo = function (item) { return !!(item && typeof item === "object" && COMBO[item.widget]); };
    var combos = plan.filter(isCombo);
    if (jf.running) return { filled: [], skipped: plan.map(function (item) { return { id: item && typeof item.id === "string" ? item.id : "", reason: RUNNING }; }) };
    var release = dom.isLinkedInPage(doc) ? null : jf.holdSubmit(doc);
    var out;
    var presses = jf.lists.presses;
    jf.running = true;
    try {
      out = jf.applyPlan(doc, plan.filter(function (item) { return !isCombo(item); }), opts);
      if (!release) { // applyPlan refused the rest already; these get the same answer
        combos.forEach(function (item) { out.skipped.push({ id: typeof item.id === "string" ? item.id : "", reason: "linkedin" }); });
        return out;
      }
      await commitAll(doc, combos, !!(opts && opts.overwrite === true), out);
      if (out.filled.length || jf.lists.presses !== presses) await wait(doc.defaultView, jf.HOLD_MS); // a page that answers the last press or write late is still held
    } finally {
      jf.running = false;
      if (release && release() && out) out.submitStopped = true;
    }
    return out;
  }

  async function commitAll(doc, combos, overwrite, out) {
    for (var i = 0; i < combos.length; i++) {
      var item = combos[i];
      var id = typeof item.id === "string" ? item.id : "";
      if (out.filled.indexOf(id) !== -1) {
        out.skipped.push({ id: id, reason: "this field was already filled by an earlier plan item" });
        continue;
      }
      var reason;
      try {
        reason = await commitOne(doc.defaultView, doc, item, overwrite);
      } catch (error) {
        reason = "the dropdown could not be filled";
      }
      if (reason) out.skipped.push({ id: id, reason: reason });
      else out.filled.push(id);
    }
  }

  root.__jf.applyAll = applyAll;
})(typeof globalThis !== "undefined" ? globalThis : this);
