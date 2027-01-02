/*
 * press.js: the only code in the extension that presses anything on an application page.
 *
 * LOADING: a classic script injected after src/fill.js and before src/combo.js (it throws a clear error otherwise). It exposes
 * `globalThis.__jf`.pressOption, openList, readOptions, listOptions, takesSeveral, closeList, holdSubmit, settle and onUse.
 *
 * Why it exists: React pages (Ashby, Greenhouse) keep an answer only when they hear a click. Setting `checked`, or typing into a
 * dropdown, leaves the page's own state unchanged, and the answer is missing when the form is sent.
 *
 * pressOption(doc, item, el) presses `el` only when the plan item is a fill, its field is still the same question, and `el` is one of that
 * field's own answers: a radio of it, a button of its option group, or an option in its own open list. openList(doc, item) presses only the
 * dropdown's own text box or button. Refused whatever the plan says: a LinkedIn page; a disabled or hidden element; anything inside a
 * link; a submit, reset or image button, and a <button> with no type inside a form (that is a submit button); a checkbox; a button or option whose
 * text or aria-label says submit, apply, next, send or review; an answer that is a consent ("I agree"), whatever its question is called; anything with a role that is not an answer (checkbox, switch, link, tab); and anything inside
 * a <label> that names another control, because the browser presses that control too. That, the question and the option's words are checked again just before the click.
 * pressConfirmed(doc, item, value) gives one legal answer the applicant confirmed in the panel: the item says `confirmed: true` and carries the
 * exact wording they read, which must still be the page's. It is the one way a consent or a checkbox is ever pressed, and only for Yes.
 * readOptions(doc, field) opens a list, reads it and closes it; it has no way to press an option.
 * holdSubmit(doc) cancels any submit event while a fill or a reading of lists runs, in case the page answers a press by sending the form.
 */
(function (root) {
  "use strict";

  var jf = root.__jf;
  var dom = jf && jf.dom;
  if (!dom || !jf.planTarget || !jf.optionButtonsOf) throw new Error("jf: src/labels.js and src/fill.js must be injected before src/press.js");

  var DROPDOWNS = { "react-select": 1, typeahead: 1 };
  var NOT_AN_OPTION = "that is not an answer option of this field";
  var CONSENT = "that answer is a consent: give it yourself";
  var COULD_SEND = "pressing it could send the form";
  var UNUSABLE = "the option is disabled or hidden";
  var PRESSABLE_ROLES = { "": 1, button: 1, radio: 1, option: 1, combobox: 1, textbox: 1, searchbox: 1 };
  var NEVER_INSIDE = "[role=checkbox],[role=switch],[role=tab],[role=menuitem],[role=menuitemcheckbox]";
  var LATE_MS = 3000; // a list given up on may still show this long after
  var POLL_MS = 50;
  var WAIT_MS = 1500; // a list can load from the network
  var EMPTY_MS = 400; // a list that is open and still empty after this waits for typing
  var MAX_CLIMB = 6;
  var MAX_OPTIONS = 200;
  /**
   * Kept on __jf, because page.js injects the files again before every call:
   * appeared: dropdown control -> the list that showed up when it was opened (a list drawn elsewhere on the page)
   * notMine:  dropdown control -> the lists already showing before it was opened
   * late:     { control, until }, the last dropdown that was opened and showed no list: the next list to appear may be its own
   * open:     { control, id, label, widget }, the field whose own list is open now
   * presses:  how often something was pressed
   */
  var state = jf.lists || (jf.lists = { appeared: new WeakMap(), notMine: new WeakMap(), late: null, open: null, presses: 0 });
  var HOLD_MS = typeof jf.holdMs === "number" ? jf.holdMs : 1000; // after the last press or write a page may take this long to send the form (the tests set a short one)
  var HIDDEN_BEHIND = "field is aria-hidden";

  function wait(win, ms) {
    return new Promise(function (resolve) { win.setTimeout(resolve, ms); });
  }

  /**
   * The one place anything is pressed: what a mouse press sends, in order, then the click itself. Every caller has asked unsafe() first; it is asked
   * again before the click, because the page has run since, and so is `still`: why the field or its option is no longer the planned one, or "".
   * "" when pressed (or when the page took the press already and removed or hid the element).
   */
  function press(win, el, own, still, confirmed) {
    state.presses += 1;
    ["pointerdown", "mousedown", "pointerup", "mouseup"].forEach(function (type) {
      var Ctor = type.indexOf("pointer") === 0 && win.PointerEvent ? win.PointerEvent : win.MouseEvent;
      el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true, button: 0 }));
    });
    if (!el.isConnected) return "";
    var reason = unsafe(el, own, confirmed) || still();
    if (!reason) el.click();
    return reason === UNUSABLE ? "" : reason;
  }

  /** A click inside a <label> also presses the control that label names, unless the clicked element takes clicks itself. `own`: the planned field's elements. */
  function pressesAnother(el, own) {
    if (/^(INPUT|BUTTON|SELECT|TEXTAREA)$/.test(el.tagName)) return false;
    for (var label = el.closest("label"); label; label = label.parentElement && label.parentElement.closest("label")) {
      if (label.control && own.indexOf(label.control) === -1) return true;
    }
    return false;
  }

  function isCheckbox(el) {
    return el.tagName === "INPUT" ? dom.attr(el, "type").trim().toLowerCase() === "checkbox" : dom.attr(el, "role").trim().toLowerCase() === "checkbox";
  }

  /** Why this element is never pressed, or "". `confirmed`: the applicant confirmed this field's answer, so the field's own checkbox may be. */
  function unsafe(el, own, confirmed) {
    var ownBox = confirmed === true && own.length === 1 && own[0] === el && isCheckbox(el);
    if (dom.unusableReason(el, null)) return UNUSABLE;
    if (el.closest("a,[role=link]")) return "it is inside a link";
    if (!ownBox && (!PRESSABLE_ROLES[dom.attr(el, "role").trim().toLowerCase()] || el.closest(NEVER_INSIDE))) return NOT_AN_OPTION;
    if (pressesAnother(el, own)) return "pressing it would press another control too";
    if (el.tagName === "INPUT") {
      var type = (dom.attr(el, "type") || "text").trim().toLowerCase();
      return ownBox || type === "radio" || type === "text" || type === "search" ? "" : NOT_AN_OPTION;
    }
    var button = el.closest("button");
    if (button && button.type !== "button" && (button.form || button.hasAttribute("type"))) return COULD_SEND;
    return jf.saysSubmit(dom.collapse(dom.textOf(el))) || jf.saysSubmit(dom.collapse(dom.attr(el, "aria-label"))) ? COULD_SEND : "";
  }

  // ---- lists ----------------------------------------------------------------------------------------------

  function allLists(doc) {
    return Array.prototype.slice.call(doc.querySelectorAll("[role=listbox]"));
  }

  function usableOptions(list) {
    return Array.prototype.filter.call(list.querySelectorAll("[role=option]"), function (option) { return !dom.unusableReason(option, null); });
  }

  /** The list an id names: the element itself, or the one list inside it. Never a list that another scanned field names as its own. */
  function namedList(doc, control, id) {
    var named = doc.getElementById(id);
    var lists = !named ? [] : dom.attr(named, "role").toLowerCase() === "listbox" ? [named] : Array.prototype.slice.call(named.querySelectorAll("[role=listbox]"));
    if (lists.length !== 1) return null;
    var own = control.getAttribute(dom.ID_ATTR);
    var taken = Array.prototype.some.call(doc.querySelectorAll("[" + dom.ID_ATTR + "]"), function (other) {
      return other.getAttribute(dom.ID_ATTR) !== own && lists[0].id !== "" && namesOf(other).indexOf(lists[0].id) !== -1;
    });
    return taken ? null : lists[0];
  }

  function namesOf(control) {
    return (dom.attr(control, "aria-controls") + " " + dom.attr(control, "aria-owns")).split(/\s+/).filter(Boolean);
  }

  /** The list this control opens: by aria-controls / aria-owns, else the one that appeared on opening, else the nearest one around this field only. */
  function listOf(doc, control) {
    var ids = namesOf(control);
    var empty = null;
    for (var i = 0; i < ids.length; i++) {
      var named = namedList(doc, control, ids[i]);
      if (named && usableOptions(named).length) return named;
      empty = empty || named;
    }
    var opened = state.appeared.get(control);
    if (opened && opened.isConnected) return opened;
    if (empty) return empty;
    var others = state.notMine.get(control) || [];
    var own = control.getAttribute(dom.ID_ATTR);
    var scope = control.parentElement;
    for (var depth = 0; depth < MAX_CLIMB && scope; depth++, scope = scope.parentElement) {
      var shared = Array.prototype.some.call(scope.querySelectorAll("[" + dom.ID_ATTR + "]"), function (el) { return el.getAttribute(dom.ID_ATTR) !== own; });
      if (shared) break;
      var near = Array.prototype.filter.call(scope.querySelectorAll("[role=listbox]"), function (list) { return others.indexOf(list) === -1; })[0];
      if (near) return near;
    }
    return null;
  }

  /** The usable options shown in the control's own list right now. */
  function listOptions(doc, control) {
    var list = listOf(doc, control);
    var options = list ? usableOptions(list) : [];
    if (options.length && state.late && state.late.control === control) state.late = null; // its list came
    return options;
  }

  function takesSeveral(doc, control) {
    var list = listOf(doc, control);
    return !!list && dom.isTrue(list, "aria-multiselectable");
  }

  /** Focus as the page sees it. With the side panel in front the page has no focus, Chrome then sends no focus event, and a dropdown that waits for one never opens. */
  function focusOn(win, doc, control) {
    control.focus();
    if (!doc.hasFocus()) control.dispatchEvent(new win.FocusEvent("focusin", { bubbles: true, composed: true }));
  }

  function leave(win, doc, control) {
    control.blur();
    if (!doc.hasFocus()) control.dispatchEvent(new win.FocusEvent("focusout", { bubbles: true, composed: true }));
  }

  function dropdownOf(doc, item) {
    if (dom.isLinkedInPage(doc) || !item || !DROPDOWNS[item.widget]) return null;
    var target = jf.planTarget(doc, item);
    return target.reason || !target.els[0] || unsafe(target.els[0], target.els) ? null : target.els[0];
  }

  /** Opens the field's own dropdown and resolves to its options ([] when it lists none, or may not be pressed). */
  async function openList(doc, item) {
    var control = dropdownOf(doc, item);
    if (!control) return [];
    var win = doc.defaultView;
    var shown = dom.isTrue(control, "aria-expanded") ? listOptions(doc, control) : [];
    if (shown.length) return shown;
    var tells = control.hasAttribute("aria-expanded"); // this control says itself whether its list is open
    var others = await lateList(win, doc, control);
    var before = allLists(doc).filter(function (list) { return usableOptions(list).length > 0 || others.indexOf(list) !== -1; });
    state.notMine.set(control, before);
    focusOn(win, doc, control);
    state.open = { control: control, id: item.id, label: item.label, widget: item.widget, names: namesShown(doc, control) };
    if (press(win, control, [control], function () { return jf.planTarget(doc, item).reason; })) return [];
    for (var waited = 0; waited < WAIT_MS; waited += POLL_MS) {
      await wait(win, POLL_MS);
      var added = allLists(doc).filter(function (list) { return before.indexOf(list) === -1 && usableOptions(list).length > 0; });
      if (added.length === 1 && (!tells || isItsOwn(doc, control))) state.appeared.set(control, added[0]);
      shown = listOptions(doc, control);
      if (shown.length) return shown;
      if (waited >= EMPTY_MS && dom.isTrue(control, "aria-expanded")) break;
    }
    state.late = { control: control, until: Date.now() + LATE_MS }; // it may still show its list, whatever it says about itself: nothing else is opened until then
    return [];
  }

  /** Waits for the list of the dropdown opened before this one, when that one showed none in time (it would be taken for this one's), and closes it. Resolves to the lists that came. */
  async function lateList(win, doc, control) {
    var late = state.late;
    if (!late || late.control === control) return [];
    var before = allLists(doc);
    var isNew = function (list) { return before.indexOf(list) === -1; };
    while (Date.now() < late.until && !allLists(doc).some(function (list) { return isNew(list) && usableOptions(list).length > 0; })) await wait(win, POLL_MS);
    var shown = allLists(doc).filter(isNew);
    state.late = null;
    if (shown.length !== 1 || dom.attr(late.control, "aria-expanded") === "false" || !isItsOwn(doc, late.control)) return shown; // some other list of the page
    state.appeared.set(late.control, shown[0]);
    await closeList(doc, late.control);
    return shown;
  }

  /** A list that appears belongs to the control that says it is open. One that says it is closed gets it only when no other dropdown could be its owner. */
  function isItsOwn(doc, control) {
    if (dom.isTrue(control, "aria-expanded")) return true;
    return !Array.prototype.some.call(doc.querySelectorAll("[" + dom.ID_ATTR + "][aria-expanded=true]"), function (other) { return other !== control; });
  }

  /** The names the page shows for a dropdown, read without asking whether it is usable: its own list may hide the page from screen readers. */
  function namesShown(doc, control) {
    var named = dom.attr(control, "aria-labelledby").split(/\s+/).map(function (id) { return id ? doc.getElementById(id) : null; });
    var parts = named.concat(Array.prototype.slice.call(control.labels || []), Array.prototype.slice.call(jf.ownBlock(control).querySelectorAll("label,legend,[class*=label i],[class*=question i]")));
    return parts.filter(function (part) { return part && !part.contains(control) && !control.contains(part) && !/value/i.test(dom.attr(part, "class")); })
      .map(function (part) { return dom.fold(part.textContent); }).concat(dom.fold(dom.attr(control, "aria-label"))).filter(Boolean);
  }

  /** No name the page shows now is a new one. A remark added to a name ("State (open)"), or a name that went away, asks nothing else. */
  function keepsNames(now, before) {
    return now.every(function (name) { return before.some(function (old) { return name.indexOf(old) === 0 || old.indexOf(name) === 0; }); });
  }

  function escape(win, target) {
    target.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true, composed: true }));
    return wait(win, POLL_MS);
  }

  /** Closes the list with Escape, which changes no answer, and leaves the field. Escape is sent only while a list is open: on a closed one it can clear the answer. */
  async function closeList(doc, control) {
    var win = doc.defaultView;
    if (dom.isTrue(control, "aria-expanded") || listOptions(doc, control).length) {
      await escape(win, control);
      if (listOptions(doc, control).length) await escape(win, listOf(doc, control)); // some lists listen on themselves only (MUI)
    }
    state.open = null;
    leave(win, doc, control);
  }

  /**
   * { options, told, changed, submitStopped }. `told`: what the options say about the question ("I consent", "Gender"). `options`: what a dropdown offers, or null when that cannot be told (no list, one that waits for typing, or a
   * very long one). `changed`: the page changed the field's answer while its list was open. A submit event the page sends meanwhile is cancelled.
   */
  async function readOptions(doc, field) {
    var control = dropdownOf(doc, field);
    if (!control || jf.running) return { options: null, told: "", changed: false, submitStopped: false };
    var answer = function () { return JSON.stringify(jf.readBack(doc, [field.id])[field.id]); };
    var before = answer();
    var release = holdSubmit(doc);
    var pick = jf.picks.get(control);
    var texts = [];
    var stopped = false;
    jf.running = true;
    try {
      if (jf.hold) jf.hold.pass([control], LATE_MS + WAIT_MS); // an Apply run holds the page, and reading a list changes no answer
      var options = await openList(doc, field);
      texts = options.map(function (option) { return dom.clean(dom.textOf(option), 300).text; }).filter(Boolean);
      if (jf.hold) jf.hold.pass([control].concat(listOf(doc, control) || []));
      await closeList(doc, control);
    } finally {
      if (jf.hold) jf.hold.pass([]);
      jf.running = false;
      stopped = release();
    }
    if (pick) jf.keepPick(control, pick); // opening it was not the applicant's doing; it counts only while the page still draws the same answer
    return { options: texts.length === 0 || texts.length > MAX_OPTIONS ? null : texts, told: jf.toldByAnswers(texts, jf.isGeneric(field.label)).join(" | "), changed: answer() !== before, submitStopped: stopped };
  }

  /** Holds submits a moment longer, for a page that answers the last list with a late one. True when it sent one. */
  async function settle(doc) {
    if (dom.isLinkedInPage(doc)) return false;
    var release = holdSubmit(doc);
    await wait(doc.defaultView, HOLD_MS);
    return release();
  }

  // ---- pressing an answer ---------------------------------------------------------------------------------

  function answersOf(doc, item, els) {
    if (DROPDOWNS[item.widget]) return listOptions(doc, els[0]);
    if (item.widget !== "radio") return [];
    return els[0].tagName === "INPUT" ? els : jf.optionButtonsOf(els[0]).map(function (option) { return option.el; });
  }

  /**
   * The planned field, checked. While its own list is open a page may hide everything else from screen readers (Radix, MUI), the field included:
   * then it is the one openList() checked just before, and nothing else.
   */
  function targetFor(doc, item) {
    var target = jf.planTarget(doc, item);
    var open = state.open;
    var covered = target.reason === HIDDEN_BEHIND && open && target.els.length === 1 && target.els[0] === open.control && item.id === open.id && item.label === open.label && item.widget === open.widget && keepsNames(namesShown(doc, open.control), open.names) && listOptions(doc, open.control).length > 0;
    return covered ? { els: target.els, reason: "" } : target;
  }

  /** Presses one answer of the planned field. "" when it was pressed, else why not. */
  function pressOption(doc, item, el) {
    if (dom.isLinkedInPage(doc)) return "linkedin";
    if (!item || item.action !== "fill") return "action is not fill";
    var target = targetFor(doc, item);
    if (target.reason) return target.reason;
    var reason = unsafe(el, target.els); // first, so the reason names the danger
    if (reason) return reason;
    if (answersOf(doc, item, target.els).indexOf(el) === -1) return NOT_AN_OPTION;
    var answers = answersOf(doc, item, target.els).map(function (one) { return wordsOf(doc, one); });
    if ([wordsOf(doc, el), dom.textOf(el), dom.attr(el, "aria-label")].some(function (words) { return jf.givesConsent(words, answers); })) return CONSENT;
    var text = wordsOf(doc, el);
    return press(doc.defaultView, el, target.els, function () {
      return wordsOf(doc, el) !== text ? NOT_AN_OPTION : targetFor(doc, item).reason;
    });
  }

  // ---- a legal answer the applicant confirmed ---------------------------------------------------------------

  /** Why the question is not the one the applicant read and confirmed, or "". */
  function confirmedProblem(doc, item) {
    if (typeof item.question !== "string" || item.question === "") return "the whole question was not shown";
    var target = jf.planTarget(doc, item);
    return target.reason || (jf.fullQuestion(doc, item.id) === item.question ? "" : "the question changed since you confirmed it");
  }

  /** Presses one confirmed answer. The hold lets these elements through for a moment (hold.js). */
  function pressThrough(doc, item, el, own, still) {
    var reason = unsafe(el, own, true);
    if (reason) return reason;
    if (jf.hold) jf.hold.pass([el]);
    return press(doc.defaultView, el, own, still, true);
  }

  /** The one answer with exactly these words, or null: never a near one, and never one of two that read the same. */
  function exactAnswer(doc, answers, value) {
    var same = answers.filter(function (el) { return dom.fold(wordsOf(doc, el)) === dom.fold(value); });
    return same.length === 1 ? same[0] : null;
  }

  async function giveFromList(doc, item, value) {
    var control = jf.planTarget(doc, item).els[0];
    if (jf.hold) jf.hold.pass([control], LATE_MS + WAIT_MS);
    var option = exactAnswer(doc, await openList(doc, item), value);
    var reason = option ? pressThrough(doc, item, option, [control], function () { return targetFor(doc, item).reason; }) : NOT_AN_OPTION;
    if (jf.hold) jf.hold.pass([control].concat(listOf(doc, control) || []));
    await closeList(doc, control);
    return reason;
  }

  function giveConfirmed(doc, item, value) {
    var els = jf.planTarget(doc, item).els;
    var still = function () { return confirmedProblem(doc, item); };
    if (DROPDOWNS[item.widget]) return giveFromList(doc, item, value);
    if (item.widget === "select") {
      if (jf.hold) jf.hold.pass(els);
      return jf.chooseConfirmed(doc.defaultView, els[0], value);
    }
    if (item.widget === "checkbox") return dom.fold(value) !== "yes" ? "a checkbox is only ticked for Yes" : isKept(doc, item, value) ? "" : pressThrough(doc, item, els[0], els, still);
    if (item.widget !== "radio") return "this field is not a choice";
    var option = exactAnswer(doc, answersOf(doc, item, els), value);
    return option ? pressThrough(doc, item, option, els, still) : NOT_AN_OPTION;
  }

  function isKept(doc, item, value) {
    return dom.fold(String(jf.readBack(doc, [item.id])[item.id])) === (item.widget === "checkbox" ? "true" : dom.fold(value));
  }

  /**
   * Gives the one answer the applicant confirmed. `item`: { id, label, widget, action: "confirm", confirmed: true, question } with `question` the
   * text fullQuestion gave when they read it. Resolves to "" when the page shows the answer afterwards, else why not.
   */
  async function pressConfirmed(doc, item, value) {
    if (dom.isLinkedInPage(doc)) return "linkedin";
    if (!item || item.action !== "confirm" || item.confirmed !== true) return "the answer was not confirmed";
    if (typeof value !== "string" || dom.fold(value) === "") return "there is no answer to give";
    if (jf.running) return "the page is being filled";
    var reason = confirmedProblem(doc, item);
    if (reason) return reason;
    var release = holdSubmit(doc);
    jf.running = true;
    try {
      reason = await giveConfirmed(doc, item, value);
      if (!reason) await wait(doc.defaultView, HOLD_MS); // the page may draw it again, or send the form
    } finally {
      jf.running = false;
      release();
    }
    if (reason) return reason;
    if (jf.hold) jf.hold.keep(jf.planTarget(doc, item).els);
    return isKept(doc, item, value) ? "" : "the page did not keep the answer";
  }

  function wordsOf(doc, el) {
    return el.tagName === "INPUT" ? dom.radioLabel(el, dom.labelForMap(doc)) : dom.collapse(dom.textOf(el) || dom.attr(el, "aria-label"));
  }

  /** Calls `done` once, the next time somebody presses or types in the field's own block. */
  function onUse(control, box, done) {
    function used() {
      box.removeEventListener("mousedown", used, true);
      box.removeEventListener("keydown", used, true);
      done();
    }
    box.addEventListener("mousedown", used, true);
    box.addEventListener("keydown", used, true);
  }

  /** Cancels every submit event until release() is called; release() answers whether there was one. */
  function holdSubmit(doc) {
    var win = doc.defaultView;
    var stopped = false;
    function stop(event) {
      stopped = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    win.addEventListener("submit", stop, true);
    return function release() {
      win.removeEventListener("submit", stop, true);
      return stopped;
    };
  }

  jf.pressOption = pressOption;
  jf.pressConfirmed = pressConfirmed;
  jf.openList = openList;
  jf.readOptions = readOptions;
  jf.listOptions = listOptions;
  jf.takesSeveral = takesSeveral;
  jf.closeList = closeList;
  jf.holdSubmit = holdSubmit;
  jf.onUse = onUse;
  jf.settle = settle;
  jf.HOLD_MS = HOLD_MS;
})(typeof globalThis !== "undefined" ? globalThis : this);
