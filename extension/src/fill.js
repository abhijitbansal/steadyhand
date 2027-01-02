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
 * A select is matched by folded option text (chosen_option first, then value); a radio, or one button of a Yes / No group, is
 * found by its option text and pressed through press.js.
 *
 * Hard limits: it never touches a checkbox or file input, presses nothing itself (press.js does, and refuses anything that is
 * not an answer option of the planned field), never submits or navigates, and writes nothing on a LinkedIn page (every item is skipped as "linkedin"; the panel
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
  var MULTI_VALUE = '[class*="multi-value__label" i],[class*="multiValueLabel" i]';
  var SINGLE_VALUE = '[class*="single-value" i],[class*="singleValue" i]';
  var MAX_CLIMB = 3;
  var PRESSED_TOKEN = /(?:^|[-_])(?:active|selected|checked|pressed|chosen|picked)(?:$|[-_])/i;
  var NOT_PRESSED_TOKEN = /(?:^|[-_])(?:not|un|in)[-_]?(?:active|selected|checked|pressed|chosen|picked)/i;
  var STATE_ATTRIBUTE = /state|active|select|check|press|chosen|variant|current/i; // whose value may mark the answer
  var SAYS_CHOSEN = /\b(?:not |un)?(?:selected|checked|chosen)\b|[✓✔☑●◉]/i;
  var ONLY_MARKS = /^[\s\-–—.…*▾▼▽⌄˅↓▲△+×•|<>/]*$/;
  var NAMED_SELECT = /^(?:health|committees?|life|specialty|medical|comfort|portfolio)$/; // a name that begins with Select or Choose
  var NOT_ASKED_FOR = /^(?:not|up|none|no)$/;
  var ON_STATES = { on: 1, checked: 1, active: 1, selected: 1, pressed: 1 };
  var OFF_STATES = { off: 1, unchecked: 1, inactive: 1, unselected: 1 };
  var CANNOT_TELL = "it may already hold an answer that cannot be read: check it yourself";
  var DIAL_ONLY = /^\+\d{1,4}$/;
  // Text around a dropdown that is not its answer: names, help, errors, counters and what is only for a screen reader.
  var NOT_AN_ANSWER = "label,legend,select,h1,h2,h3,h4,h5,h6,[class*=placeholder i],[class*=help i],[class*=hint i],[class*=error i],[class*=invalid i],[class*=description i],[class*=counter i],[class*=tooltip i],[class*=required i],[aria-live],[role=log],[role=status],[role=alert],svg,script,style";
  var BUTTON_WORDS = /^(?:clear|remove|delete|open|close|toggle|show|hide|search|add|edit|more|expand|help|info)(?: (?:all|selection|value|menu|list|options?|flyout|dropdown|calendar|search|more|info))?$/i; // what a small button beside an answer says
  var COUNTER = /^\d+\s*(?:\/|of)\s*\d+(?: (?:chosen|selected|characters?|words?))?$/i;
  var REMARK = /^(?:optional|required|\(optional\)|\(required\)|loading\W*|arrow_drop_down|expand_more|keyboard_arrow_down|unfold_more)$/i;
  var STATEMENT = /[.!?:]$/;
  var ID_NAME = /(?:question|form|field)_?id|(?:^|[[_-])(?:uuid|guid)\b|token|csrf|template\]?$|(?:question|field|input)_?type|^(?:id|type|priority|locale|required|_.*)$/i; // a hidden box for the page's own use, not for an answer ("country_id" is one)
  var ASKS_TO_CHOOSE = /^(?:[-–—] ?)?(?:please |click to |tap to )?(?:(select|choose|pick)|search|type|start typing|enter)\b/i;
  var ASKS_ELSEWHERE = /^(?:make a (?:selection|choice)|bitte (?:aus)?w[äa]hlen|ausw[äa]hlen|choisir|choisissez|s[ée]lectionne[rz]|seleccion(?:ar|e|a)|elija|selecione|selecionar|seleziona|scegli|selecteer|kies)\b/i;
  var SEARCH_ANSWER = /^(?:associates|engines?|ads?|advert\w*|firms?|agenc\w*|consult\w*|market\w*|results?|and|party|committee|partners?|optimi[sz]ation)$/;
  var MAX_ASKING_WORDS = 6;
  var ASKING_WORDS = /^(?:a|an|any|one|your|the|to|here|from|below|or|and|of|for|more|all|that|apply|options?|values?|answers?|items?|list|dropdown|search|type|select|choose)$/;
  var NOTHING_CHOSEN = /^(?:(?:--|—|–).*|no selection|no options? selected|(?:none|not|nothing) selected)$/i;
  var EMPTY_HIDDEN = /^(?:|null|undefined|false|0|-1|\[\]|\{\}|on|off)$/i;
  var POSITION_WORD = /^(?:first|last|left|right|start|end|top|bottom|middle|yes|no|true|false|\d+)$/i;
  var UNTOLD_ATTRIBUTE = /^(?:id|class|style|value|name|title|tabindex|for|aria-label|aria-labelledby|aria-describedby|data-jf.*)$/;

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

  /** `confirmed`: the applicant confirmed this answer for this wording (press.js pressConfirmed), so a consent among them may be chosen. */
  function fillSelect(win, el, item, overwrite, confirmed) {
    if (el.tagName !== "SELECT" || el.multiple) return "not a single-choice select";
    var wanted = candidates(item).map(dom.fold);
    for (var w = 0; w < wanted.length; w++) {
      for (var i = 0; i < el.options.length; i++) {
        var option = el.options[i];
        if (option.disabled || option.value === "" || dom.fold(option.textContent) !== wanted[w]) continue;
        var held = overwrite ? null : heldOption(el);
        if (held) return dom.fold(held.textContent) === wanted[w] ? "" : ALREADY_FILLED;
        if (confirmed !== true && jf.givesConsent(option.textContent, Array.prototype.map.call(el.options, function (one) { return one.textContent; }))) return "that answer is a consent: give it yourself";
        el.selectedIndex = i;
        notify(win, el);
        return "";
      }
    }
    return "no option matches the planned answer";
  }

  /** The options of a radio field as [{ el, text, on }]: its radio inputs, or the buttons of its Yes / No group. */
  function radioOptions(els, forMap) {
    if (els[0].tagName === "INPUT") return els.map(function (el) { return { el: el, text: dom.radioLabel(el, forMap), on: el.checked }; });
    return pressedButtons(els[0]);
  }

  /** What one button says about itself: true or false by an aria state or data-state, else null. */
  function saidState(button) {
    var states = ["aria-pressed", "aria-checked", "aria-selected"].filter(function (name) { return button.hasAttribute(name); });
    if (states.length) return states.some(function (name) { return dom.isTrue(button, name); });
    var state = dom.attr(button, "data-state").trim().toLowerCase();
    return ON_STATES[state] ? true : OFF_STATES[state] ? false : null;
  }

  function looksPressed(button) {
    return dom.attr(button, "class").split(/\s+/).some(function (token) { var word = token.replace(/([a-z\d])([A-Z])/g, "$1-$2"); return PRESSED_TOKEN.test(word) && !NOT_PRESSED_TOKEN.test(word); });
  }

  /** The option buttons of a group as [{ el, text, on }]. A class such as "_active_1svni" counts only when one button alone has it; `unclear` on the list says several do. */
  function pressedButtons(group) {
    var options = jf.optionButtonsOf(group).map(function (option) { return { el: option.el, text: option.text, on: saidState(option.el) }; });
    var byClass = options.filter(function (option) { return option.on === null && looksPressed(option.el); });
    options.forEach(function (option) { option.on = option.on === true || (byClass.length === 1 && byClass[0] === option); });
    options.unclear = byClass.length > 1 || (!options.some(function (option) { return option.on; }) && (!lookAlike(options) || keepsValue(group)));
    return options;
  }

  /** The group carries an answer out of sight: in a hidden input or in its own data-value. */
  function keepsValue(group) {
    return [dom.attr(group, "data-value")].concat(Array.prototype.map.call(group.querySelectorAll("input[type=hidden]"), function (input) { return ID_NAME.test(input.name) ? "" : input.value; }))
      .some(function (value) { return !EMPTY_HIDDEN.test(value.trim()); });
  }

  /** How a button looks apart from its own words: classes (without its text or its place in the row), style, other attributes and what it holds. */
  function appearance(option) {
    var own = dom.fold(option.text).replace(/[^\p{L}\d]+/gu, "");
    function classes(el) {
      return dom.attr(el, "class").split(/\s+/).filter(function (token) {
        var last = token.split(/[-_]+/).filter(Boolean).pop() || "";
        return token && !POSITION_WORD.test(last) && dom.fold(last) !== own;
      }).sort().join(" ");
    }
    var rest = Array.prototype.filter.call(option.el.attributes, function (a) { return !UNTOLD_ATTRIBUTE.test(a.name); })
      .map(function (a) { return a.name + (STATE_ATTRIBUTE.test(a.name) || /^(?:true|false)$/i.test(a.value) ? "=" + a.value.toLowerCase() : ""); }).sort();
    var inner = Array.prototype.map.call(option.el.querySelectorAll("*"), function (el) { return el.tagName + "." + classes(el); });
    return [classes(option.el), dom.attr(option.el, "style"), rest.join(" "), inner.join(" "), (SAYS_CHOSEN.exec(option.text + " " + dom.attr(option.el, "aria-label")) || [""])[0].toLowerCase()].join("\n");
  }

  /** Buttons nobody has used look the same. One that stands out may be the answer, marked in a way this file does not know. */
  function lookAlike(options) {
    return options.every(function (option) { return appearance(option) === appearance(options[0]); });
  }

  /** The group as it looks, without the marks this extension puts on it. */
  function lookOf(group) {
    var copy = group.cloneNode(true);
    copy.removeAttribute(dom.ID_ATTR);
    copy.removeAttribute("data-jf-flag");
    return copy;
  }

  function fillRadio(doc, els, item, ctx) {
    var options = radioOptions(els, ctx.forMap());
    var wanted = candidates(item).map(dom.fold);
    for (var w = 0; w < wanted.length; w++) {
      for (var i = 0; i < options.length; i++) {
        if (dom.fold(options[i].text) !== wanted[w] || dom.unusableReason(options[i].el, ctx.cache)) continue;
        var held = options.filter(function (option) { return option.on; })[0];
        if (held && held.el === options[i].el) return ""; // pressing it again could switch it off
        if (held && !ctx.overwrite) return ALREADY_FILLED;
        if (options[i].el.tagName === "INPUT") return jf.pressOption(doc, item, options[i].el);
        // Pressed before and changed since, in a way that cannot be read: a second press could switch the answer off.
        var earlier = jf.pressed.get(els[0]);
        var moved = earlier && earlier.text === wanted[w] && !held && !lookOf(els[0]).isEqualNode(earlier.before);
        if (moved || (options.unclear && !ctx.overwrite)) return CANNOT_TELL;
        jf.pressed.set(els[0], { text: wanted[w], before: lookOf(els[0]) });
        return jf.pressOption(doc, item, options[i].el);
      }
    }
    return "no enabled radio option matches the planned answer";
  }

  /** The element(s) must still be one scanned field with the plan's label and widget. */
  function isSameField(item, els, ctx) {
    if (typeof item.label !== "string") return false;
    var wantedLabel = dom.clean(item.label).text;
    var entry = ctx.fields().filter(function (f) { return els.some(function (el) { return f.els.indexOf(el) !== -1; }); })[0];
    if (!entry || entry.widget !== item.widget || dom.clean(entry.label).text !== wantedLabel) return false;
    // every tagged element must belong to that field (a page-planted id on another radio is not ours); one that is no longer usable is simply not scanned
    return els.every(function (el) { return entry.els.indexOf(el) !== -1 || dom.unusableReason(el, ctx.cache) !== ""; });
  }

  /** The element(s) a plan item names, checked: present, unique (radios aside), usable and still the same question. */
  function targetOf(doc, item, ctx) {
    var els = dom.elementsFor(doc, item.id);
    if (els.length === 0) return { els: els, reason: "field is no longer on the page" };
    if (item.widget === "radio") {
      var allRadios = els.every(function (el) { return el.tagName === "INPUT" && inputType(el) === "radio"; });
      if (!allRadios && !(els.length === 1 && jf.optionButtonsOf(els[0]).length)) return { els: els, reason: "plan says radio but the element is not" };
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
    if (item.widget === "radio") return fillRadio(doc, els, item, ctx);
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

  /** The elements showing a react-select style widget's answer (several in a list that takes several): the nearest ones that belong to this field only. */
  function answersShown(el) {
    var id = el.getAttribute(dom.ID_ATTR);
    var scope = el;
    for (var depth = 0; depth <= MAX_CLIMB && scope; depth++, scope = scope.parentElement) {
      var tagged = scope.querySelectorAll("[" + dom.ID_ATTR + "]");
      for (var i = 0; i < tagged.length; i++) if (tagged[i].getAttribute(dom.ID_ATTR) !== id) return [];
      var shown = scope.querySelector(SINGLE_VALUE);
      if (shown) return [shown];
      var several = scope.querySelectorAll(MULTI_VALUE);
      if (several.length) return Array.prototype.slice.call(several);
    }
    return [];
  }

  /** A copy of what is drawn as the answer, markup included: two countries may both show "+1", but not the same flag. */
  function drawnAnswer(el) {
    return answersShown(el).map(function (shown) { return shown.cloneNode(true); });
  }

  function stillDrawn(el, drawn) {
    var now = answersShown(el);
    return now.length === drawn.length && now.every(function (shown, i) { return shown.isEqualNode(drawn[i]); });
  }

  function shownText(el) {
    return limit(answersShown(el).map(function (shown) { return dom.clean(dom.textOf(shown), MAX_VALUE).text; }).join(", "));
  }

  /** The committed value: the text shown, or the whole answer behind a short form ("+1" for "United States +1") while the page still draws it the same. */
  function committedValue(el) {
    var pick = jf.picks.get(el);
    return pick && stillDrawn(el, pick.drawn) ? pick.text : shownText(el);
  }

  /** True for the words of a dropdown nobody has used yet: "Select...", "Select a location", "Select country" on the question Country. "Search engine" and "Select Health" are answers. */
  function isPlaceholder(el, text) {
    var folded = dom.fold(text);
    if (ONLY_MARKS.test(folded) || NOTHING_CHOSEN.test(folded) || ASKS_ELSEWHERE.test(folded) || [dom.attr(el, "placeholder"), dom.attr(el, "data-placeholder")].some(function (hint) { return dom.fold(hint) === folded; })) return true;
    if (el.hasAttribute("data-placeholder") && dom.attr(el, "data-placeholder") === "") return true; // Radix marks the trigger while nothing is chosen
    var asks = ASKS_TO_CHOOSE.exec(folded);
    if (!asks) return false;
    if (/(?:\.{3}|…)$/.test(folded)) return true;
    var rest = text.trim().slice(asks[0].length).replace(/\((?:optional|required)\)/i, "").replace(/^\s*:/, "");
    var words = dom.fold(rest).split(/[^\p{L}\d]+/u).filter(Boolean);
    if (words.length === 0) return true;
    if (words.length > MAX_ASKING_WORDS || /[(:]/.test(rest) || NOT_ASKED_FOR.test(words[0]) || (/type$/.test(asks[0]) && /\btype\b/.test(dom.fold(jf.labelOf.get(el) || ""))) || SEARCH_ANSWER.test(words[0])) return false;
    var label = dom.fold(jf.labelOf.get(el) || dom.attr(el, "aria-label")).split(/[^\p{L}\d]+/u);
    if (label.some(function (word) { return word.length > 3 && words.some(function (one) { return one.slice(0, 5) === word.slice(0, 5); }); })) return true;
    if (asks[1]) return ASKING_WORDS.test(words[0]) || ((words.length <= 3 && !NAMED_SELECT.test(words[0]))); // "Select source", not "Select Health"
    if (/search$/.test(asks[0])) return ASKING_WORDS.test(words[0]) || (words.length <= 2 && /s$/.test(words[words.length - 1])); // "Search countries"
    return words.every(function (word) { return ASKING_WORDS.test(word); }); // "Type to search"
  }

  /** The field's own block: up to three levels around the control, while no other field is inside. */
  function ownBlock(el) {
    var scope = el;
    for (var depth = 0; depth < MAX_CLIMB && scope.parentElement && scope.parentElement.tagName !== "BODY"; depth++) {
      if (scope.parentElement.querySelectorAll("[" + dom.ID_ATTR + "]").length !== 1) break;
      scope = scope.parentElement;
    }
    return scope;
  }

  /** A copy of the field's block without its names, its help and its small buttons: what is left is text of an answer. */
  function withoutWords(el, scope) {
    var copy = scope.cloneNode(true);
    var names = [jf.labelOf.get(el) || ""].concat(jf.namesOf.get(el) || []).map(dom.fold).filter(Boolean);
    var ids = (dom.attr(el, "aria-describedby") + " " + dom.attr(el, "aria-labelledby") + " " + dom.attr(el, "aria-errormessage")).split(/\s+/).filter(Boolean);
    Array.prototype.forEach.call(copy.querySelectorAll("*"), function (part) {
      if (part.hasAttribute(dom.ID_ATTR) || part.querySelector("[" + dom.ID_ATTR + "]")) return; // a wrapper of the control, whatever its class says
      var text = dom.clean(dom.textOf(part), 300).text;
      var chosen = dom.isTrue(part, "aria-selected");
      var isWords = part.matches(NOT_AN_ANSWER) || ids.indexOf(part.id) !== -1 || names.indexOf(dom.fold(text)) !== -1 || COUNTER.test(text) || REMARK.test(text) || (part.matches("p,small") && STATEMENT.test(text));
      var isSmallButton = part.matches("button,[role=button]") && BUTTON_WORDS.test(/\p{L}{2}/u.test(text) ? text : dom.attr(part, "aria-label") || "open");
      if (!chosen && (isWords || isSmallButton || (part.matches("[role=option]") && !part.querySelector("[aria-selected=true]")))) part.remove();
    });
    return copy;
  }

  /** A dropdown that reads as empty but shows some text in its block, or keeps a value out of sight: an answer drawn in a way the lines above do not know. */
  function holdsUnread(el) {
    var scope = ownBlock(el);
    if (Array.prototype.some.call(scope.querySelectorAll("input[type=hidden]"), function (input) { return !EMPTY_HIDDEN.test(input.value.trim()) && !ID_NAME.test(input.name); })) return true;
    return !isPlaceholder(el, dom.clean(dom.textOf(withoutWords(el, scope)), 300).text);
  }

  /**
   * Called right after `optionText` was pressed for the planned `text`: when the page shows that option, whole or only its dial code ("+1"), and did
   * not show it before (`drawnBefore`), the answer is read back as `text` from now on. True when it did.
   */
  function rememberPick(el, text, optionText, drawnBefore) {
    var shown = dom.fold(shownText(el));
    var whole = dom.fold(optionText);
    if (shown === "" || stillDrawn(el, drawnBefore) || (shown !== whole && !(DIAL_ONLY.test(shown) && whole.endsWith(" " + shown)))) return false;
    keepPick(el, { drawn: drawnAnswer(el), text: text });
    return true;
  }

  /** Remembers the answer until somebody works the dropdown: two countries can draw the same "+1". */
  function keepPick(el, pick) {
    jf.picks.set(el, pick);
    jf.onUse(el, ownBlock(el), function () { jf.picks.delete(el); });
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

  /** The text of a dropdown that is a button or a plain box, or "" while it still shows its "Select..." words. */
  function chosenText(el) {
    var shown = dom.clean(dom.textOf(el), 300).text;
    return isPlaceholder(el, shown) ? "" : shown;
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
    if (role === "checkbox" || role === "switch") return dom.isTrue(el, "aria-checked") ? "true" : "";
    if (tag === "BUTTON") {
      return chosenText(el);
    }
    if (role === "combobox") return committedValue(el) || (el.querySelector("input:not([type=hidden])") ? "" : chosenText(el));
    var pressed = pressedButtons(el).filter(function (option) { return option.on; })[0];
    return pressed ? pressed.text : "";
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
  root.__jf.picks = root.__jf.picks || new WeakMap(); // kept when the files are injected again
  root.__jf.pressed = root.__jf.pressed || new WeakMap(); // option group -> { text, before }: what was pressed there and how the group looked just before
  root.__jf.CANNOT_TELL = CANNOT_TELL;
  root.__jf.holdsUnread = holdsUnread;
  root.__jf.drawnAnswer = drawnAnswer;
  root.__jf.rememberPick = rememberPick;
  root.__jf.keepPick = keepPick;
  root.__jf.chooseConfirmed = function (win, el, value) { return fillSelect(win, el, { value: value }, true, true); };
  root.__jf.ownBlock = ownBlock;
})(typeof globalThis !== "undefined" ? globalThis : this);
