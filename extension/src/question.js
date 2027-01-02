/*
 * question.js: the question printed above a control when the page does not tie the two together in markup.
 *
 * LOADING: a classic script injected after src/dom.js and before src/labels.js. It exposes `globalThis.__jf.questionOf`.
 *
 * Ashby forms put the question in a <label for="..."> that points at no element, and Lever forms in a plain <div
 * class="application-label"> beside a field named `cards[<uuid>][field0]`. questionOf(els, first, opts) climbs from the lowest block that holds
 * all of the field's controls, and goes on only while a block holds no other field's control. In the first block that has one it
 * returns the nearest question element before the control: a <label>, a <legend> or an element whose class says label, question or prompt, with visible
 * text and no control inside. It stops at a <label> with text around the control (that label is the name), at a label that names another control, and at an
 * unmarked Yes / No between the question and the control. So a question never takes a neighbour's text. Plain text is left to labels.js ("before"), except
 * that plain text nearer to the control is believed over a class that names a part of the form ("section-label"). Whatever is not chosen here still reaches
 * the field's context (labels.js nearbyText), so that a pay, consent or self-identification word is never lost.
 * jobfinder/forms.py has the same rule (_question); the golden files hold both to the same labels.
 * It only reads.
 */
(function (root) {
  "use strict";

  var dom = root.__jf && root.__jf.dom;
  if (!dom) throw new Error("jf: src/dom.js must be injected before src/question.js");

  var MAX_CLIMB = 8;
  var CONTROLS = "input,select,textarea,[role=combobox],[role=checkbox],[role=switch],[role=slider],iframe,[role=textbox],[role=radio]:not(button),[contenteditable]:not([contenteditable=false]),button[aria-haspopup]";
  var NOT_A_FIELD = { hidden: 1, submit: 1, image: 1, button: 1, reset: 1 };
  var QUESTION_CLASS = /(?:^|[\s_-])(?:label|question|prompt)(?:$|[\s_-])/i;
  var NOTE_CLASS = /(?:^|[\s_-])(?:description|desc|help|helper|hint|error|note|counter|optional)(?:$|[\s_-])/i; // "question-description" is not the question
  // A class that names a part of the form rather than a question ("section-label"): plain text nearer to the control is believed over it.
  var PART_CLASS = /(?:^|[\s_-])(?:section|group|category|block|page|step|header|heading)(?:$|[\s_-])/i;
  var HAS_WORD = /\p{L}{2}/u;
  var REQUIRED_CLASS = /(?:^|[\s_-])required(?:$|[\s_-])/i;
  var NOT_REQUIRED_CLASS = /(?:not|non)[_-]?required/i;

  function within(els, node) {
    return els.some(function (el) { return el === node || el.contains(node) || (!isNative(node) && node.contains(el)); });
  }

  function isNative(node) {
    return /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(node.tagName);
  }

  /** The lowest element around every control of the field (the group itself for an option group, whose own question may be inside it). */
  function commonBlock(els, first) {
    if (els.length === 1 && els[0] !== first && els[0].contains(first)) return els[0];
    var block = els[0].parentElement;
    while (block && !els.every(function (el) { return block.contains(el); })) block = block.parentElement;
    return block;
  }

  /** The block's controls are all this field's (a hidden one does not count; a disabled or read-only one does: it has its own question). */
  function holdsOnly(block, els, hidden) {
    return Array.prototype.every.call(block.querySelectorAll(CONTROLS), function (control) {
      if (within(els, control)) return true;
      var type = control.tagName === "INPUT" ? dom.attr(control, "type").trim().toLowerCase() : "";
      return !!NOT_A_FIELD[type] || (type !== "file" && type !== "radio" && control.tagName !== "IFRAME" && hidden(control));
    });
  }

  function isQuestionElement(el) {
    var classes = dom.attr(el, "class");
    return el.tagName === "LABEL" || el.tagName === "LEGEND" || (QUESTION_CLASS.test(classes) && !NOTE_CLASS.test(classes));
  }

  function namesPart(el) {
    return el.tagName !== "LABEL" && el.tagName !== "LEGEND" && PART_CLASS.test(dom.attr(el, "class"));
  }

  function holdsControl(node) {
    return Array.prototype.some.call(node.querySelectorAll(CONTROLS), function (control) { return dom.attr(control, "type").trim().toLowerCase() !== "hidden"; });
  }

  function follows(node, other) {
    return !!(node.compareDocumentPosition(other) & 4);
  }

  /** A label that names a control which exists elsewhere is that control's question, not this one's. */
  function namesAnother(node, first, ids) {
    var target = node.tagName === "LABEL" ? dom.attr(node, "for") : "";
    if (!target) return false;
    var named = ids.indexOf(target) === -1 ? node.ownerDocument.getElementById(target) : null;
    return ids.indexOf(target) !== -1 || (!!named && !named.contains(first)); // its own id: the label of one option
  }

  /** The nearest question element before the control, or null. */
  function nearest(block, first, ids, opts) {
    var nodes = block.querySelectorAll("label,legend,[class]");
    var best = null;
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.contains(first)) continue;
      if (!follows(node, first)) break; // from here on everything is after the control
      if (best && best.contains(node)) continue;
      if (!isQuestionElement(node) || node.closest("button,a") || holdsControl(node) || opts.hidden(node) || namesAnother(node, first, ids)) continue;
      if (dom.clean(dom.textOf(node)).text) best = node;
    }
    return best;
  }

  /** Two or more plain buttons between the question and the control: an unmarked Yes / No that the question belongs to. */
  function answeredBetween(block, node, first, opts) {
    return Array.prototype.filter.call(block.querySelectorAll("button"), function (button) {
      return button !== first && follows(node, button) && follows(button, first) && !button.contains(first) && opts.isOption(button);
    }).length > 1;
  }

  /**
   * `els`: every control of one field, in page order. `first`: the control the question stands before (the first button of an option group).
   * `opts`: { hidden(el), isOption(button), before, upload, isAction(text) }; `before` is the last plain text before the control.
   */
  function questionOf(els, first, opts) {
    var ids = els.map(function (el) { return el.id; }).filter(Boolean);
    var block = commonBlock(els, first);
    for (var depth = 0; block && block.tagName !== "BODY" && depth < MAX_CLIMB; depth++, block = block.parentElement) {
      if (!holdsOnly(block, els, opts.hidden)) return "";
      var node = nearest(block, first, ids, opts);
      if (node) {
        if (answeredBetween(block, node, first, opts)) return "";
        var plain = opts.before ? dom.collapse(opts.before.data) : "";
        if (namesPart(node) && HAS_WORD.test(plain) && !node.contains(opts.before) && follows(node, opts.before)) return plain;
        var classes = dom.attr(node, "class");
        return dom.textOf(node) + (REQUIRED_CLASS.test(classes) && !NOT_REQUIRED_CLASS.test(classes) ? " *" : ""); // Ashby draws the mark with CSS
      }
      // The label around the control names it: nothing farther out is believed over it.
      if (block.tagName === "LABEL" && dom.clean(dom.textOf(block)).text && !(opts.upload && opts.isAction(dom.textOf(block)))) return "";
    }
    return "";
  }

  /** The block a text sits in, below the lowest element it shares with `first`, holds another control: the text is about that one. */
  function belongsElsewhere(node, first) {
    var block = node.parentElement;
    if (!block || block.contains(first)) return false;
    while (block.parentElement && !block.parentElement.contains(first)) block = block.parentElement;
    return holdsControl(block);
  }

  root.__jf.questionOf = questionOf;
  root.__jf.belongsElsewhere = belongsElsewhere;
  root.__jf.holdsOnly = holdsOnly;
})(typeof globalThis !== "undefined" ? globalThis : this);
