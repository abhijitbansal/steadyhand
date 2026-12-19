/*
 * labels.js: scanForm(doc), the form scan injected into an application page after a user click.
 *
 * LOADING: a classic script that needs src/dom.js loaded first (it throws a clear error otherwise). It exposes
 * `globalThis.__jf.scanForm`. See the header of dom.js for how the files are injected and tested.
 *
 * scanForm returns plain, JSON-safe data: [{ id, label, widget, required, options, context? }] and tags each field's element(s)
 * with data-jf-id="jf-N" (N counts from 1 in document order; every call clears old ids and numbers again, so ids from
 * the page or an earlier scan never leak through). Radio inputs of one group, and the segments of one date group, share
 * one id: fillable lookups go through that attribute only.
 *
 * Label order follows jobfinder/forms.py so the same form yields the same labels in the extension and in `jf form-inventory`:
 * aria-labelledby, <label for>, wrapping <label>, aria-label, group legend, placeholder, then the text just before the
 * control, then name/id. Radio and date fields put the group label first. Labels are whitespace-collapsed and lose
 * trailing "*" / "(required)" marks. Not returned: hidden, disabled, readonly, aria-hidden and non-rendered controls
 * (file inputs are the exception: only a disabled one is skipped, because an upload is normally hidden behind a
 * button and its file name is the record's evidence), password inputs, buttons that submit or merely act, and
 * anything inside iframes or shadow roots. describeFields(doc) is the same scan without touching the page (fill.js
 * uses it to detect a stale id).
 *
 * `context` (optional, one line, at most 300 characters) is for the Claude form plan: the nearest preceding heading
 * (h1-h4, legend, role=heading) inside the field's form, its aria-describedby help text and its placeholder, joined
 * with " | ", minus anything the label already says. Hidden, aria-hidden and zero-size text is never used. Omitted when empty.
 *
 * A file input is often named by a styled button ("Attach", "Upload"), with the real field's name on the group around it (a
 * role=group headed "Resume/CV"). A label that is only such an action word is skipped for a file input, and a group's heading names
 * it when the group holds that one upload; the input's name or id is the last resort, never the word "Attach".
 *
 * Widgets: text, textarea, select, radio, checkbox, file, date, react-select (role=combobox wrapper around an input),
 * typeahead (input that is itself role=combobox), unknown (popup buttons, button-style option groups). Nothing
 * here clicks, types or submits.
 */
(function (root) {
  "use strict";

  var dom = root.__jf && root.__jf.dom;
  if (!dom) throw new Error("jf: src/dom.js must be injected before src/labels.js");

  var MAX_FIELDS = 500;
  var MAX_OPTIONS = 200;
  var MAX_OPTION_CHARS = 300;
  var MAX_CONTEXT = 300;
  var MAX_CONTEXT_RAW = 4000;
  var HEADING = /^(H1|H2|H3|H4|LEGEND)$/;
  var CONTEXT_SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TITLE: 1, SELECT: 1, OPTION: 1, TEXTAREA: 1, NOSCRIPT: 1 };
  var SKIP_INPUT_TYPES ={ hidden: 1, submit: 1, image: 1, button: 1, reset: 1, password: 1 };
  var DATE_INPUT_TYPES = { date: 1, month: 1, "datetime-local": 1, week: 1 };
  var POPUP_VALUES = { listbox: 1, menu: 1, "true": 1, dialog: 1, grid: 1, tree: 1 };
  var GENERIC_PLACEHOLDER = /^(type|start typing|enter|select|search|choose|please)\b/i;
  var DATE_PART = /^(mm|dd|yyyy|yy|m|d)$/i;
  var DATE_FULL = /^(mm|dd|yyyy)([/.-](mm|dd|yyyy))+$/i;
  var SUBMIT_TEXT = /\bsubmit\b|^apply\b|^send application|^(save (and|&) )?(continue|next)\b|^review\b/i;
  var GROUP_SELECTOR = "fieldset,[role=group],[role=radiogroup]";
  var NO_PRELUDE_SELECTOR = "label,legend,button,select,option,textarea,script,style,title,noscript,[role=combobox],[role=checkbox]";
  var ORDER_DEFAULT = ["by", "for", "wrap", "aria", "group", "hint", "before", "name"];
  var ORDER_GROUPED = ["group", "by", "aria", "before", "for", "wrap", "name"];
  var ORDER_CHECKBOX = ["by", "aria", "for", "wrap", "text", "before", "name"];

  var UPLOAD_ACTION_WORDS = { attach: 1, upload: 1, browse: 1, choose: 1, select: 1, add: 1, drop: 1, drag: 1, click: 1, file: 1, files: 1, document: 1, a: 1, and: 1, or: 1, here: 1, to: 1 };

  var attr = dom.attr;
  var lower = function (el, name) { return attr(el, name).trim().toLowerCase(); };

  // ---- labels ---------------------------------------------------------------------------------------------

  function legendText(group) {
    for (var c = group.firstElementChild; c; c = c.nextElementSibling) {
      if (c.tagName === "LEGEND") return dom.textOf(c);
    }
    return "";
  }

  /** aria-label, aria-labelledby or <legend> of the nearest group, falling back to enclosing groups (a fieldset around a role=group). */
  function groupLabel(group) {
    var g = group;
    for (var depth = 0; g && depth < 4; depth++) {
      var text = attr(g, "aria-label") || dom.labelledByText(g) || (g.tagName === "FIELDSET" ? legendText(g) : "");
      if (dom.clean(text).text) return text;
      g = g.parentElement ? g.parentElement.closest(GROUP_SELECTOR) : null;
    }
    return "";
  }

  function placeholder(els) {
    for (var i = 0; i < els.length; i++) {
      var hint = attr(els[i], "placeholder").trim();
      if (hint && !GENERIC_PLACEHOLDER.test(hint) && !DATE_PART.test(hint)) return hint;
    }
    return "";
  }

  function firstFrom(els, read) {
    for (var i = 0; i < els.length; i++) {
      var text = read(els[i]);
      if (text) return text;
    }
    return "";
  }

  /** One label candidate by source name; `spec` = { els, group }. */
  function candidate(ctx, source, spec) {
    var els = spec.els;
    switch (source) {
      case "by": return firstFrom(els, dom.labelledByText);
      case "aria": return firstFrom(els, function (el) { return attr(el, "aria-label"); });
      case "for": return firstFrom(els, function (el) { return el.id ? ctx.forMap.get(el.id) || "" : ""; });
      case "wrap": return firstFrom(els, function (el) { var l = el.closest("label"); return l ? dom.textOf(l) : ""; });
      case "group": return spec.group ? groupLabel(spec.group) : "";
      case "hint": return placeholder(els);
      case "text": return dom.textOf(els[0]);
      case "before": return ctx.prelude;
      default: return firstFrom(els, function (el) { return attr(el, "name") || el.id || attr(el, "data-automation-id"); });
    }
  }

  /** "Attach", "Upload", "Choose file", "Browse...", "Attach a file (optional)": the name of a button, not of the field it opens. */
  function isUploadAction(text) {
    var words = text.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").toLowerCase().split(/[^a-z]+/).filter(Boolean);
    return words.length > 0 && words.every(function (word) { return UPLOAD_ACTION_WORDS[word] === 1; });
  }

  /** The cleaned label of the first source that yields text, and whether it carried a required mark. */
  function resolveLabel(ctx, spec, order) {
    for (var i = 0; i < order.length; i++) {
      var result = dom.clean(candidate(ctx, order[i], spec));
      if (result.text && !(spec.upload && order[i] !== "name" && isUploadAction(result.text))) return result;
    }
    return { text: "", marked: false };
  }

  function isRequired(el) {
    return el.required === true || el.hasAttribute("required") || dom.isTrue(el, "aria-required");
  }

  function groupRequired(group) {
    return !!group && (dom.isTrue(group, "aria-required") || dom.clean(groupLabel(group)).marked);
  }

  // ---- context --------------------------------------------------------------------------------------------

  /** A rendered box with no size at all (inline width or height of 0): jsdom has no layout, so only the inline style is read. */
  function isZeroSized(el) {
    var style = el.style || {};
    return /^0(px|em|rem|%)?$/.test(style.width || "x") || /^0(px|em|rem|%)?$/.test(style.height || "x");
  }

  function isHiddenText(ctx, el) {
    var reason = dom.unusableReason(el, ctx.cache);
    return reason === "hidden" || reason === "aria-hidden" || isZeroSized(el);
  }

  /** The text a reader can see in `el`: skips hidden, aria-hidden, zero-size subtrees and form-control internals. */
  function visibleText(ctx, el) {
    var parts = [];
    var size = 0;
    function walk(node, depth) {
      if (size > MAX_CONTEXT_RAW || depth > 40) return;
      if (node.nodeType === 3) {
        parts.push(node.data);
        size += node.data.length;
      } else if (node.nodeType === 1 && !CONTEXT_SKIP_TAGS[node.tagName.toUpperCase()] && !isHiddenText(ctx, node)) {
        for (var c = node.firstChild; c; c = c.nextSibling) walk(c, depth + 1);
      }
    }
    walk(el, 0);
    return parts.join(" ");
  }

  /** In a walk, remember each visible heading so the next field can name its section. */
  function noteHeading(ctx, el) {
    if (!HEADING.test(el.tagName) && lower(el, "role") !== "heading") return;
    var text = dom.clean(visibleText(ctx, el), MAX_CONTEXT).text;
    ctx.heading = text ? { el: el, text: text } : null;
  }

  /** The latest heading before the field, only when it sits inside the field's own form. */
  function sectionHeading(ctx, el) {
    var heading = ctx.heading;
    if (!heading) return "";
    var form = el.closest("form");
    if (form ? !form.contains(heading.el) : heading.el.closest("form")) return "";
    return heading.text;
  }

  function helpText(ctx, els) {
    for (var i = 0; i < els.length; i++) {
      var ids = attr(els[i], "aria-describedby").split(/\s+/).filter(Boolean).slice(0, 10);
      var parts = [];
      for (var j = 0; j < ids.length; j++) {
        var target = els[i].ownerDocument.getElementById(ids[j]);
        var text = target && !isHiddenText(ctx, target) ? dom.clean(visibleText(ctx, target), MAX_CONTEXT).text : "";
        if (text) parts.push(text);
      }
      if (parts.length) return parts.join(" ");
    }
    return "";
  }

  /** One line (at most MAX_CONTEXT characters): the section heading, the help text and the placeholder, minus anything the label already says. */
  function fieldContext(ctx, spec, label) {
    var seen = [dom.fold(label)];
    var pieces = [];
    [sectionHeading(ctx, spec.els[0]), helpText(ctx, spec.els.concat(spec.group ? [spec.group] : [])), placeholder(spec.els)].forEach(function (raw) {
      var text = dom.clean(raw, MAX_CONTEXT).text;
      var key = dom.fold(text);
      if (!text || seen.indexOf(key) >= 0) return;
      seen.push(key);
      pieces.push(text);
    });
    return dom.clean(pieces.join(" | "), MAX_CONTEXT).text;
  }

  // ---- fields ---------------------------------------------------------------------------------------------

  /** Put the field id on the page; a dry scan (describeFields) leaves the page untouched. */
  function tag(ctx, els, id) {
    if (!ctx.assign) return;
    for (var i = 0; i < els.length; i++) els[i].setAttribute(dom.ID_ATTR, id);
  }

  function addField(ctx, els, widget, spec, order, required, options) {
    if (ctx.entries.length >= MAX_FIELDS) return null;
    var label = resolveLabel(ctx, spec, order);
    var id = "jf-" + (ctx.entries.length + 1);
    tag(ctx, els, id);
    var entry = {
      els: els,
      field: { id: id, label: label.text, widget: widget, required: !!(required || label.marked), options: options || null },
    };
    var context = fieldContext(ctx, spec, label.text);
    if (context) entry.field.context = context;
    ctx.entries.push(entry);
    ctx.prelude = "";
    return entry;
  }

  function unusable(ctx, el) {
    return dom.unusableReason(el, ctx.cache) !== "";
  }

  function onSimple(ctx, el, widget) {
    // A file input is usually hidden behind a styled button, so only "disabled" keeps it out (it is never filled anyway).
    if (widget === "file" ? dom.isDisabled(el) : unusable(ctx, el)) return;
    var grouped = widget === "date";
    var group = el.closest(GROUP_SELECTOR);
    if (widget === "file" && group && group.querySelectorAll("input[type=file]").length !== 1) group = null; // a group around several uploads names none of them
    var spec = { els: [el], group: group, upload: widget === "file" };
    var order = grouped ? ORDER_GROUPED : widget === "checkbox" ? ORDER_CHECKBOX : ORDER_DEFAULT;
    var entry = addField(ctx, [el], widget, spec, order, isRequired(el) || (grouped && groupRequired(group)), null);
    // A text field says how long its answer may be: Draft answer keeps a draft inside it.
    if (entry && (widget === "text" || widget === "textarea") && el.maxLength > 0) entry.field.maxLength = el.maxLength;
  }

  function selectOptions(select) {
    var out = [];
    for (var i = 0; i < select.options.length && out.length < MAX_OPTIONS; i++) {
      var option = select.options[i];
      if (option.disabled || option.value === "") continue; // an empty value is the "Select..." placeholder
      var text = dom.clean(option.textContent, MAX_OPTION_CHARS).text;
      if (text) out.push(text);
    }
    return out;
  }

  function onSelect(ctx, el) {
    if (unusable(ctx, el)) return;
    addField(ctx, [el], "select", { els: [el], group: el.closest(GROUP_SELECTOR) }, ORDER_DEFAULT, isRequired(el), selectOptions(el));
  }

  function onRadio(ctx, el) {
    var form = el.form || null;
    var groups = ctx.radios.get(form);
    if (!groups) ctx.radios.set(form, (groups = new Map()));
    var key = attr(el, "name") || el; // an unnamed radio stands alone
    var option = dom.radioLabel(el, ctx.forMap);
    var known = groups.get(key);
    if (known) {
      known.els.push(el);
      tag(ctx, [el], known.field.id);
      if (option && known.field.options.length < MAX_OPTIONS) known.field.options.push(option);
      known.field.required = known.field.required || isRequired(el);
      return;
    }
    var group = el.closest(GROUP_SELECTOR);
    var entry = addField(ctx, [el], "radio", { els: [el], group: group }, ORDER_GROUPED, isRequired(el) || groupRequired(group), option ? [option] : []);
    if (entry) groups.set(key, entry);
  }

  /** MM / YYYY style segments in one group are one date field; they share its id. */
  function onDateSegment(ctx, el) {
    if (unusable(ctx, el)) return;
    var group = el.closest(GROUP_SELECTOR);
    var known = group ? ctx.dateGroups.get(group) : null;
    if (known) {
      known.els.push(el);
      tag(ctx, [el], known.field.id);
      known.field.required = known.field.required || isRequired(el);
      return;
    }
    var entry = addField(ctx, [el], "date", { els: [el], group: group }, ORDER_GROUPED, isRequired(el) || groupRequired(group), null);
    if (entry && group) ctx.dateGroups.set(group, entry);
  }

  function inputType(el) {
    return (attr(el, "type") || "text").trim().toLowerCase();
  }

  function onInput(ctx, el) {
    var type = inputType(el);
    if (SKIP_INPUT_TYPES[type]) return;
    if (type === "radio") return unusable(ctx, el) ? undefined : onRadio(ctx, el);
    if (type === "checkbox") return onSimple(ctx, el, "checkbox");
    if (type === "file") return onSimple(ctx, el, "file");
    if (DATE_INPUT_TYPES[type]) return onSimple(ctx, el, "date");
    if (lower(el, "role") === "combobox") return onSimple(ctx, el, "typeahead");
    var hint = attr(el, "placeholder").trim();
    if (DATE_PART.test(hint)) return onDateSegment(ctx, el);
    return onSimple(ctx, el, DATE_FULL.test(hint) ? "date" : "text");
  }

  /** A role=combobox wrapper (react-select style): the field is its inner text input, or the wrapper when it has none. */
  function onComboWrapper(ctx, wrapper) {
    var inner = Array.prototype.slice.call(wrapper.querySelectorAll("input"));
    inner.forEach(function (input) { ctx.claimed.add(input); });
    if (unusable(ctx, wrapper)) return;
    var meaningful = inner.filter(function (input) { return !SKIP_INPUT_TYPES[inputType(input)]; });
    var anchor = meaningful.filter(function (input) { return !unusable(ctx, input); })[0] || null;
    if (meaningful.length && !anchor) return;
    var els = anchor ? [wrapper, anchor] : [wrapper];
    var required = dom.isTrue(wrapper, "aria-required") || inner.some(isRequired);
    addField(ctx, [anchor || wrapper], "react-select", { els: els, group: wrapper.closest(GROUP_SELECTOR) }, ORDER_DEFAULT, required, null);
  }

  function onCustomCheckbox(ctx, el) {
    if (unusable(ctx, el)) return;
    addField(ctx, [el], "checkbox", { els: [el], group: el.closest(GROUP_SELECTOR) }, ORDER_CHECKBOX, isRequired(el), null);
  }

  function isPopupButton(el) {
    return !!POPUP_VALUES[lower(el, "aria-haspopup")] || lower(el, "role") === "combobox";
  }

  function onButton(ctx, el) {
    if (!isPopupButton(el) || unusable(ctx, el)) return;
    addField(ctx, [el], "unknown", { els: [el], group: el.closest(GROUP_SELECTOR) }, ORDER_DEFAULT, isRequired(el), null);
  }

  function isActionButton(ctx, button) {
    var text = dom.collapse(dom.textOf(button)) || attr(button, "aria-label");
    if (/^\s*submit\s*$/i.test(attr(button, "type")) || SUBMIT_TEXT.test(text)) return false; // reads the type to leave a submit button alone
    return !isPopupButton(button) && !unusable(ctx, button);
  }

  /** A group of two or more plain buttons that act as options (Yes / No): listed as an unknown field, tagged on the group, never the buttons. */
  function onGroup(ctx, group) {
    if (unusable(ctx, group) || group.querySelector("input[type=file]")) return;
    var buttons = Array.prototype.filter.call(group.querySelectorAll("button"), function (button) {
      return button.closest(GROUP_SELECTOR) === group && isActionButton(ctx, button);
    });
    if (buttons.length < 2) return;
    var options = buttons.slice(0, MAX_OPTIONS).map(function (b) { return dom.clean(dom.textOf(b) || attr(b, "aria-label"), MAX_OPTION_CHARS).text; }).filter(Boolean);
    addField(ctx, [group], "unknown", { els: [group], group: group }, ORDER_GROUPED, dom.isTrue(group, "aria-required"), options);
  }

  function visit(ctx, el) {
    if (ctx.claimed.has(el)) return;
    var tag = el.tagName.toLowerCase();
    var role = lower(el, "role");
    if (tag === "input") return onInput(ctx, el);
    if (tag === "textarea") return onSimple(ctx, el, "textarea");
    if (tag === "select") return onSelect(ctx, el);
    if (tag === "button") return onButton(ctx, el);
    if (role === "combobox") return onComboWrapper(ctx, el);
    if (role === "checkbox") return onCustomCheckbox(ctx, el);
    if (tag === "fieldset" || role === "group" || role === "radiogroup") return onGroup(ctx, el);
  }

  /** The nearest text before a control, when nothing else names it (reset after each field, as in forms.py). */
  function onText(ctx, node) {
    var parent = node.parentElement;
    if (!parent || parent.closest(NO_PRELUDE_SELECTOR)) return;
    var text = dom.collapse(node.data);
    if (text) ctx.prelude = text;
  }

  function runScan(doc, wantAssign) {
    var assign = wantAssign && !dom.isLinkedInPage(doc); // nothing is ever written on LinkedIn, so the scan does not even tag the page
    if (assign) {
      var old = doc.querySelectorAll("[" + dom.ID_ATTR + "]");
      for (var i = 0; i < old.length; i++) old[i].removeAttribute(dom.ID_ATTR);
    }
    var top = doc.body || doc.documentElement;
    if (!top) return [];
    var ctx = {
      assign: assign, entries: [], claimed: new Set(), cache: new Map(), forMap: dom.labelForMap(doc),
      radios: new Map(), dateGroups: new Map(), prelude: "", heading: null,
    };
    var SHOW_ELEMENT_AND_TEXT = 0x1 | 0x4;
    var walker = doc.createTreeWalker(top, SHOW_ELEMENT_AND_TEXT);
    for (var node = walker.nextNode(); node && ctx.entries.length < MAX_FIELDS; node = walker.nextNode()) {
      if (node.nodeType === 3) {
        onText(ctx, node);
      } else {
        noteHeading(ctx, node);
        visit(ctx, node);
      }
    }
    return ctx.entries;
  }

  function scanForm(doc) {
    return runScan(doc, true).map(function (entry) { return entry.field; });
  }

  /**
   * A dry scan for fill.js: what each field looks like RIGHT NOW, as [{ label, widget, els }], without touching the page.
   * applyPlan compares this with the plan's label and widget to refuse an element the page re-purposed since the scan.
   */
  function describeFields(doc) {
    return runScan(doc, false).map(function (entry) {
      return { label: entry.field.label, widget: entry.field.widget, els: entry.els };
    });
  }

  root.__jf.scanForm = scanForm;
  root.__jf.describeFields = describeFields;
})(typeof globalThis !== "undefined" ? globalThis : this);
