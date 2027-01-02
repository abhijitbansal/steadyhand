/*
 * hold.js: holds an application page while Claude fills it (the Apply run). It only cancels events: it presses, writes and sends nothing.
 *
 * LOADING: a classic script that stands alone. hold-control.js registers it for the form's sites, in every frame, before the page's own
 * scripts run (document_start), so its listeners hear every event first. It exposes `globalThis.__jf.hold`. Injected twice, the first
 * one stays. The scan's files come later, on a click; until then the page takes no press, key or change at all.
 *
 * Why: scripts/hooks/apply_guard.py judges the words Claude uses for a click, not the button it presses. This judges the button.
 *
 * Modes: "on" holds (the start, and anything unknown); "person" and "off" let everything through. The page cannot change the mode: this
 * script lives in the extension's own world, listens to no message from the page, and its bar has no control. Only the panel does, through
 * set(). Held while on:
 *   - every submit event; a submit button; a button, link or clickable element whose words could send the form, agree to something, sign
 *     in or turn the page (WORDS), by press or by Enter and Space; a link that leaves the page; Enter in a plain text box;
 *   - any press, key or change on a question protect() marked `held` (pay, legal answers, consents), on a field no scan has sorted yet, and
 *     on an answer control that belongs to no scanned question.
 * A question is known by its text and kind, so it stays held when the page draws it again.
 *
 * Not caught: a page that sends its form by script from a control with none of these words or in another language, and a closed shadow root.
 * A value set without a press (a tool that writes `checked`) is not stopped; report() names the held question it changed.
 *
 * If the extension is reloaded, nothing could open the page again, so it opens by itself a minute later. By then the run has been stopped:
 * the manager lets Claude act only while the panel reports this hold.
 */
(function (root) {
  "use strict";

  var jf = root.__jf || (root.__jf = {});
  if (jf.hold) return;

  var doc = root.document;
  var FREE_MS = typeof jf.holdFreeMs === "number" ? jf.holdFreeMs : 60000;
  var PASS_MS = 1000;
  var FIELDS_MS = 250; // one look at the form serves the events of one press
  var MIN_FRAME_PX = 300; // frames.js: a smaller iframe is no application form
  var MAX_CLICKABLE_TEXT = 80; // a card or a page section with a pointer cursor is not a button
  var PRESSES = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "auxclick", "touchstart", "touchend"];
  var KEYS = ["keydown", "keypress", "keyup"];
  var WRITES = ["beforeinput", "input", "change", "paste", "drop"];
  var WORDS = /\b(?:submit|apply|send|finish|next|continue|proceed|review|accept|agree|confirm|done|complete|sign[ -]?(?:in|up|on)|log[ -]?(?:in|on)|register|create (?:an? |my |your )?(?:new )?account|start (?:my |your |an? |the )?application)\b/i;
  var BACK = /^(?:[^a-z]*|arrow_\w+\s+)(?:save (?:and|&) )?(?:go )?(?:to )?(?:the )?(?:back|prev(?:ious)?|return)\b(?:[^a-z]*$| (?:page|step|button)\b| to\b|:)/i; // a page Claude had to leave may hold pay
  var CALENDAR = /^(?:go to |show )?(?:the )?next (?:day|week|month|year|decade)\b/i;
  var LOOSE_ANSWER = /^(?:yes|no|true|false)\b/i;
  var ANSWER_ROLES = "[role=radio],[role=checkbox],[role=switch],[role=menuitemradio],[role=menuitemcheckbox]";
  var CONTROLS = "input,select,textarea";
  var PLAIN_TEXT = /^(?:text|email|tel|url|number|password|search|date|month|week|time|datetime-local|)$/;

  var state = { mode: "on", text: "", scan: "", rules: null, kept: new Map(), blocked: 0, pass: null, fields: null, lostAt: 0 };
  var bar = null;

  var collapse = function (text) { return String(text || "").replace(/\s+/g, " ").trim(); };
  var keyOf = function (field) { return field.widget + "|" + collapse(field.label); };
  var typeOf = function (el) { return collapse(el.getAttribute("type")).toLowerCase(); };
  var isElement = function (node) { return !!node && node.nodeType === 1; };

  // ---- which question an element belongs to -------------------------------------------------------------------

  /** The form as it is now: [{ label, widget, els }], read at most once per FIELDS_MS. */
  function fieldsNow(fresh) {
    var now = Date.now();
    if (fresh || !state.fields || now - state.fields.at > FIELDS_MS) state.fields = { at: now, list: jf.describeFields ? jf.describeFields(doc) : [] };
    return state.fields.list;
  }

  function labelledControl(path) {
    var label = path.filter(function (el) { return el.tagName === "LABEL"; })[0];
    return label ? label.control || label.querySelector(CONTROLS) : null;
  }

  /** The scanned-looking field around the event, or null. A label stands for the control it names. */
  function fieldAt(path, control) {
    var find = function (list) {
      return list.filter(function (field) { return field.els.some(function (el) { return path.indexOf(el) !== -1 || el === control; }); })[0] || null;
    };
    return find(fieldsNow(false)) || find(fieldsNow(true)); // the page may have drawn it a moment ago
  }

  /** A list's own search box comes and goes with the list; it is no question of the form. */
  function isListSearch(el) {
    return !!el && (typeOf(el) === "search" || collapse(el.getAttribute("role")).toLowerCase() === "searchbox" || !!el.closest("[role=listbox]"));
  }

  // ---- what could send, agree or leave ------------------------------------------------------------------------

  function wordsOf(el) {
    var own = /^(?:button|submit|reset|image)$/.test(typeOf(el)) ? el.value : "";
    return [el.textContent, own, el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("alt")].map(collapse).filter(Boolean);
  }

  var couldSend = function (words) { return BACK.test(words) || (WORDS.test(words) && !CALENDAR.test(words)); };

  function isSubmitControl(el) {
    if (el.tagName === "INPUT") return /^(?:submit|image)$/.test(typeOf(el));
    return el.tagName === "BUTTON" && el.type === "submit" && (!!el.form || el.hasAttribute("type"));
  }

  function leavesPage(el) {
    if ((el.tagName !== "A" && el.tagName !== "AREA") || !el.hasAttribute("href")) return false;
    try {
      var to = new root.URL(el.getAttribute("href"), doc.baseURI);
      var here = root.location;
      return to.origin !== here.origin || to.pathname !== here.pathname || to.search !== here.search;
    } catch (error) {
      return true;
    }
  }

  function looksClickable(el) {
    if (collapse(el.textContent).length > MAX_CLICKABLE_TEXT) return false;
    return el.hasAttribute("onclick") || root.getComputedStyle(el).cursor === "pointer";
  }

  function isButton(el) {
    return el.tagName === "BUTTON" || el.tagName === "A" || el.tagName === "SUMMARY" || (el.tagName === "INPUT" && /^(?:button|submit|reset|image)$/.test(typeOf(el))) || /^(?:button|link|menuitem|tab)$/.test(collapse(el.getAttribute("role")).toLowerCase());
  }

  /** True when pressing here could send the form, agree, sign in, turn the page or leave it. `answers`: elements that are answers of a sorted question. */
  function isWayOut(path, answers) {
    return path.some(function (el) {
      if (isSubmitControl(el) || leavesPage(el)) return true;
      if (answers.indexOf(el) !== -1) return false;
      return (isButton(el) || looksClickable(el)) && wordsOf(el).some(couldSend);
    });
  }

  /** The elements whose words are an answer, not an action: a sorted question's own controls, their labels, its option buttons, an open list's options. */
  function answersIn(path, field) {
    var inList = path.filter(function (el) { return el.getAttribute("role") === "option" && el.closest("[role=listbox]"); });
    if (!field) return inList;
    var options = jf.optionButtonsOf && field.els.length === 1 && !field.els[0].matches(CONTROLS) ? jf.optionButtonsOf(field.els[0]).map(function (option) { return option.el; }) : [];
    var labels = path.filter(function (el) { return el.tagName === "LABEL"; });
    return inList.concat(options, labels, field.els.filter(function (el) { return el.matches(CONTROLS + "," + ANSWER_ROLES); }));
  }

  // ---- the decision -------------------------------------------------------------------------------------------

  function passes(path, control) {
    return !!state.pass && Date.now() < state.pass.until && state.pass.els.some(function (el) { return path.indexOf(el) !== -1 || el === control; });
  }

  /** True when this question, or this unsorted or unnamed answer control, takes nothing from Claude. */
  function isHeldField(path, field, control) {
    if (field) {
      var rule = state.rules.get(keyOf(field));
      return rule === undefined ? !isListSearch(control) : rule;
    }
    if (control) return !isListSearch(control) && !/^(?:button|submit|reset|image)$/.test(typeOf(control)); // a password, or a control the scan does not show
    return path.some(function (el) { return el.matches(ANSWER_ROLES) || (isButton(el) && LOOSE_ANSWER.test(collapse(el.textContent))); });
  }

  function shouldHold(event) {
    if (event.type === "submit") return true;
    var path = event.composedPath().filter(isElement);
    var control = path.filter(function (el) { return el.matches(CONTROLS); })[0] || labelledControl(path);
    if (passes(path, control)) return false;
    if (!state.rules) return event.key !== "Tab";
    if (event.key === "Tab") return false;
    var field = fieldAt(path, control);
    if (isHeldField(path, field, control)) return true;
    if (WRITES.indexOf(event.type) !== -1) return false;
    if (KEYS.indexOf(event.type) !== -1) {
      if (event.key !== "Enter" && event.key !== " ") return false;
      if (control && control.tagName === "INPUT" && PLAIN_TEXT.test(typeOf(control))) return event.key === "Enter" && !control.closest("[role=combobox],[aria-autocomplete],[aria-haspopup]");
    }
    return isWayOut(path, answersIn(path, field));
  }

  function onEvent(event) {
    if (state.mode !== "on") return;
    var hold = true;
    try {
      hold = shouldHold(event);
    } catch (error) {
      hold = true; // what cannot be judged is held
    }
    if (!hold) return;
    state.blocked += 1;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  PRESSES.concat(KEYS, WRITES, ["submit"]).forEach(function (type) { root.addEventListener(type, onEvent, { capture: true, passive: false }); });

  // ---- held questions that changed anyway ---------------------------------------------------------------------

  /** What a question holds now, as one string that stays in here. */
  function answerOf(field) {
    return field.els.map(function (el) {
      return [el].concat(Array.prototype.slice.call(el.querySelectorAll("button,input,select,textarea"))).map(function (one) {
        return [one.checked === true, one.tagName === "BUTTON" ? "" : one.value, one.getAttribute("aria-checked"), one.getAttribute("aria-pressed"), one.getAttribute("aria-selected")].join("~");
      }).join("^");
    }).join("|");
  }

  /** Notes what the held questions hold now: all of them, or only the one around `elements`. */
  function keepAnswers(elements) {
    if (!elements) state.kept = new Map();
    fieldsNow(true).forEach(function (field) {
      var wanted = !elements || field.els.some(function (el) { return elements.indexOf(el) !== -1; });
      if (wanted && state.rules.get(keyOf(field)) === true) state.kept.set(keyOf(field), answerOf(field));
    });
  }

  function changedLabels() {
    if (!state.rules) return [];
    return fieldsNow(true).filter(function (field) { return state.kept.has(keyOf(field)) && state.kept.get(keyOf(field)) !== answerOf(field); }).map(function (field) { return field.label; });
  }

  function visibleFrames() {
    var origins = [];
    Array.prototype.forEach.call(doc.querySelectorAll("iframe"), function (frame) {
      var style = root.getComputedStyle(frame);
      var box = frame.getBoundingClientRect();
      if (style.display === "none" || style.visibility === "hidden" || box.width < MIN_FRAME_PX || box.height < MIN_FRAME_PX) return;
      var origin = "";
      try { origin = new root.URL(frame.getAttribute("src") || "about:blank", doc.baseURI).origin; } catch (error) { origin = "null"; }
      if (origins.indexOf(origin) === -1) origins.push(origin);
    });
    return origins;
  }

  // ---- the bar ------------------------------------------------------------------------------------------------

  /** One sentence at the top of the page. No control, and presses fall through it. */
  function drawBar() {
    var wanted = state.mode !== "off" && state.text !== "" && root.top === root;
    if (!wanted) {
      if (bar) bar.remove();
      bar = null;
      return;
    }
    if (!bar) {
      bar = doc.createElement("jf-hold-bar");
      bar.style.cssText = "all:initial;position:fixed;top:0;left:0;right:0;z-index:2147483647;pointer-events:none";
      bar.line = bar.attachShadow({ mode: "closed" }).appendChild(doc.createElement("div"));
      bar.line.style.cssText = "font:600 13px/1.4 system-ui,sans-serif;text-align:center;padding:6px 12px;background:#1f3a5f;color:#fff";
    }
    bar.line.textContent = state.text;
    if (!bar.isConnected && doc.documentElement) doc.documentElement.appendChild(bar);
  }

  // ---- the panel's side ---------------------------------------------------------------------------------------

  jf.hold = {
    set: function (mode, text) {
      state.mode = mode === "person" || mode === "off" ? mode : "on";
      state.text = collapse(text).slice(0, 200);
      drawBar();
    },
    /** `questions`: [{ label, widget, held }] of the scan named `scan`. Two with the same text and kind share one rule, and held wins. */
    protect: function (scan, questions) {
      var rules = new Map();
      questions.forEach(function (one) { rules.set(keyOf(one), one.held !== false || rules.get(keyOf(one)) === true); });
      state.rules = rules;
      state.scan = String(scan);
      keepAnswers();
    },
    /** The extension's own press of a confirmed answer: these elements alone, for a moment. */
    pass: function (elements, ms) {
      state.pass = { els: Array.prototype.slice.call(elements), until: Date.now() + (ms || PASS_MS) };
    },
    /** After that press: what the question around `elements` holds now is what it should. */
    keep: function (elements) { if (state.rules) keepAnswers(Array.prototype.slice.call(elements)); },
    report: function () {
      drawBar(); // the page may have removed it
      var rules = state.rules;
      return {
        mode: state.mode, scan: state.scan, blocked: state.blocked, changed: changedLabels(), frames: visibleFrames(),
        unsorted: rules ? fieldsNow(true).filter(function (field) { return !rules.has(keyOf(field)) && !field.els.some(isListSearch); }).length : 0,
      };
    },
  };

  // ---- the extension's side -----------------------------------------------------------------------------------

  var runtime = root.chrome && root.chrome.runtime;
  if (!runtime || !runtime.sendMessage) return;

  try {
    Promise.resolve(runtime.sendMessage({ type: "jf-hold-mode" })).then(function (answer) {
      if (answer && typeof answer.mode === "string") jf.hold.set(answer.mode, answer.text);
    }).catch(function () { return undefined; }); // no answer: the page stays held
  } catch (error) {
    state.lostAt = Date.now();
  }

  var timer = root.setInterval(function () {
    if (runtime.id) {
      state.lostAt = 0;
      return;
    }
    if (!state.lostAt) state.lostAt = Date.now();
    if (Date.now() - state.lostAt < FREE_MS) return;
    root.clearInterval(timer);
    jf.hold.set("off", "");
  }, Math.min(5000, FREE_MS / 4));
})(typeof globalThis !== "undefined" ? globalThis : this);
