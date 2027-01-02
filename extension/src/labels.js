/*
 * labels.js: scanForm(doc), the form scan injected into an application page after a user click.
 *
 * LOADING: a classic script that needs src/dom.js and src/question.js loaded first (it throws a clear error otherwise). It exposes
 * `globalThis.__jf.scanForm`. See the header of dom.js for how the files are injected and tested.
 *
 * scanForm returns plain, JSON-safe data: [{ id, label, widget, required, options, context? }] and tags each field's element(s)
 * with data-jf-id="jf-N" (N counts from 1 in document order; every call clears old ids and numbers again, so ids from
 * the page or an earlier scan never leak through). Radio inputs of one group, and the segments of one date group, share
 * one id: fillable lookups go through that attribute only.
 *
 * Label order follows jobfinder/forms.py so the same form yields the same labels in the extension and in `jf form-inventory`:
 * aria-labelledby, <label for>, the question printed in the field's own block (question.js), wrapping <label>, aria-label, group
 * legend, placeholder, then the text just before the control, then name/id. Radio and date fields put the label of a group that holds
 * only them first, then that question, then the group label. Labels are whitespace-collapsed and lose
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
 * Widgets: text, textarea, select, radio (radio inputs, or a group of Yes / No style buttons: the id is then on the group), checkbox,
 * file, date, react-select (a dropdown that lists its options once it opens: a role=combobox wrapper around an input, or a button that
 * opens a listbox), typeahead (input that is itself role=combobox), unknown (a button that opens anything else). A nameless checkbox
 * inside a group of option buttons is that group's own hidden state (Ashby), not a field. `cut: true` marks a label longer than the 500
 * characters it keeps; fullQuestion(doc, id) gives the whole wording. Nothing here clicks, types or submits.
 */
(function (root) {
  "use strict";

  var dom = root.__jf && root.__jf.dom;
  if (!dom) throw new Error("jf: src/dom.js must be injected before src/labels.js");
  var questionOf = root.__jf.questionOf;
  if (!questionOf) throw new Error("jf: src/question.js must be injected before src/labels.js");

  var MAX_FIELDS = 500;
  var MAX_OPTIONS = 200;
  var MAX_OPTION_CHARS = 300;
  var MAX_CONTEXT = 300;
  var MAX_CONTEXT_RAW = 4000;
  var MAX_LABEL = 500; // what dom.clean keeps of a label
  var MAX_QUESTION = 4000; // a longer one is not shown in the panel: the applicant answers it on the page
  var MAX_NAME = 140; // one of several names in the context
  var MAX_NEARBY = 4;
  var MAX_CARRIED = 8;
  // The words the applicant-only checks look for, roughly (bank-save-actions.js decides): only which names come first in the context, and which part of a long one.
  var WATCHED = /salar|compensation|remunerat|\bpay\b|wage|bonus|\bequity\b|earning|income|\bote\b|\bc?tc\b|\brates?\b|expectation|gender|\bsex|pronoun|veteran|military|disab|ethnic|\brace\b|hispanic|religio|orientation|marital|consent|\bagree|acknowledg|certif|authori[sz]e|criminal|convict|arrest|felon|social security|\bssn\b|passport|bank account|birth|\bage\b|\bsms\b/gi;
  var CONSENT_ANSWER = new RegExp([
    "\\b(?:agree[ds]?|consents?|certify|acknowledged?|attest|authori[sz]e|opt[- ]?(?:in|out)|(?:text|sms) me|my permission|(?:me|my \\w+) on file|sign me up|job alerts)\\b",
    "\\b(?:read|reviewed|understand|understood|accept|declare|confirm)\\b.*\\b(?:polic(?:y|ies)|terms|notice|statement|conditions|agreement|privacy|true|accurate|correct)\\b",
    "^\\W*(?:yes\\W+)?(?:i )?(?:do not |don't )?(?:accept|confirm(?:ed)?|approve|subscribe|allow)(?: all)?\\W*$",
  ].join("|"));
  var REFUSAL = /^\W*(?:no|none|decline|i decline|later|not now|select|choose|skip)\b/;
  var SCALE_ANSWER = /^(?:(?:strongly|somewhat|slightly|mostly|completely|totally) (?:dis)?agree|neutral|neither agree nor disagree|undecided)$/;
  var SELF_ID_OPTIONS = [["Gender", /^(?:male|female|man|woman|non-?binary)(?:\s*\(.*\))?$/i], ["Veteran status", /\bveteran\b/i], ["Disability", /\bdisabilit(?:y|ies)\b/i], ["Race", /\b(?:hispanic|latino|african american|pacific islander)\b/i]];
  // A label made of these words only says nothing about the question: then the heading, the lines and the field just before say what it is.
  var GENERIC_WORD = /^(?:a|an|the|one|of|or|and|in|for|per|to|from|up|here|this|your|my|please|select|choose|pick|enter|type|typing|search|specify|explain|describe|give|options?|answers?|responses?|values?|amounts?|figures?|numbers?|digits?|sums?|status|min|max|minimum|maximum|low|lower|high|higher|upper|range|base|total|target|annual|annually|yearly|years?|monthly|months?|weekly|weeks?|daily|days?|hourly|hours?|yr|hr|periods?|frequency|currency|currencies|usd|eur|gbp|cad|aud|inr|gross|net|before|after|tax|other|others|if|any|details?|comments?|notes?|text|field|input|box|question|yes|no|not|only|numeric|numerical|current|currently|desired|preferred|ideal|acceptable|fixed|variable|lowest|highest|until|local|annum|p|pa|k|thousands?|lakhs?|lpa|dollars?|euros?|pounds?|chf|sgd|jpy|sek|nok|dkk|aed|choices?|selection|multiple|radio|group|list|items?|menu|dropdown|button|optional|required|\d+)$/;
  var TIME_WORD = /^(?:from|to|start|end|until|days?|months?|years?)$/; // "From" after "Ending salary" is a date; after "Expected salary" and a "From" box it is the other figure
  var REMARK_WORD = /^(?:comments?|notes?|details?|others?|explain|describe|specify)$/;
  var LOOSE_CONTROLS = "input:not([type=hidden]),select,textarea,[role=combobox]";
  var HEADINGS = "h1,h2,h3,h4,legend,[role=heading]";
  var INLINE = "a,b,strong,em,i,u,span,small,sup,sub,mark,abbr,font";
  var HEADING = /^(H1|H2|H3|H4|LEGEND)$/;
  var CONTEXT_SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TITLE: 1, SELECT: 1, OPTION: 1, TEXTAREA: 1, NOSCRIPT: 1 };
  var SKIP_INPUT_TYPES ={ hidden: 1, submit: 1, image: 1, button: 1, reset: 1, password: 1 };
  var DATE_INPUT_TYPES = { date: 1, month: 1, "datetime-local": 1, week: 1 };
  var POPUP_VALUES = { listbox: 1, menu: 1, "true": 1, dialog: 1, grid: 1, tree: 1 };
  var GENERIC_PLACEHOLDER = /^(type|start typing|enter|select|search|choose|please)\b/i;
  var DATE_PART = /^(mm|dd|yyyy|yy|m|d)$/i;
  var DATE_FULL = /^(mm|dd|yyyy)([/.-](mm|dd|yyyy))+$/i;
  var SUBMIT_TEXT = /\bsubmit\b|^apply\b|^send application|^(save (and|&) )?(continue|next)\b|^review\b/i;
  // What a button that acts on the form says, whole: no answer option, in any group (the same words as ACTION_TEXT_RE in jobfinder/forms.py).
  var ACTION_TEXT = /^(?:send|finish|done|save|save draft|save changes|cancel|close|back|go back|previous|delete|remove|reset|clear|add another|upload|attach|edit|senden|absenden|weiter|zurück|speichern|abbrechen|envoyer|suivant|précédent|annuler|enregistrer|enviar|siguiente|anterior|cancelar|guardar|invia|avanti|indietro|verzenden|volgende|terug)[.!…>›»→\s]*$/i;
  var CHECK_ROLES = { checkbox: 1, switch: 1 };
  var OPTION_ROLES = { "": 1, button: 1, radio: 1, option: 1 };
  var OTHER_FIELDS = "input:not([type=checkbox]):not([type=hidden]),select,textarea,[role=combobox],button[aria-haspopup]";
  var GROUP_SELECTOR = "fieldset,[role=group],[role=radiogroup]";
  var NO_PRELUDE_SELECTOR = "label,legend,button,select,option,textarea,script,style,title,noscript,[role=combobox],[role=checkbox]";
  var NOT_TEXT_SELECTOR = "button,select,option,textarea,script,style,title,noscript,[role=combobox],[role=checkbox],[role=listbox]";
  var MAX_RECENT = 12;
  var ORDER_DEFAULT = ["by", "for", "question", "wrap", "aria", "group", "hint", "before", "name"];
  var ORDER_GROUPED = ["own-group", "question", "group", "by", "aria", "before", "for", "wrap", "name"];
  var ORDER_CHECKBOX = ["by", "aria", "for", "wrap", "text", "question", "before", "name"];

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

  function ownGroupLabel(group) {
    return attr(group, "aria-label") || dom.labelledByText(group) || (group.tagName === "FIELDSET" ? legendText(group) : "");
  }

  /** aria-label, aria-labelledby or <legend> of the nearest group, falling back to enclosing groups (a fieldset around a role=group). */
  function groupLabel(group) {
    var g = group;
    for (var depth = 0; g && depth < 4; depth++) {
      var text = ownGroupLabel(g);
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

  /** One label candidate by source name; `spec` = { els, group, all, first }: `all` is every control of the field, `first` the one its question stands before. */
  function candidate(ctx, source, spec) {
    var els = spec.els;
    switch (source) {
      case "by": return firstFrom(els, dom.labelledByText);
      case "aria": return firstFrom(els, function (el) { return attr(el, "aria-label"); });
      case "for": return firstFrom(els, function (el) { return el.id ? ctx.forMap.get(el.id) || "" : ""; });
      case "wrap": return firstFrom(els, function (el) { var l = el.closest("label"); return l ? dom.textOf(l) : ""; });
      case "group": return spec.group ? groupLabel(spec.group) : "";
      case "own-group": return spec.group && root.__jf.holdsOnly(spec.group, spec.all || els, hiddenIn(ctx)) ? ownGroupLabel(spec.group) : "";
      case "question": // a page that names a single control itself (aria-label) is believed over the layout
        if (!spec.all && !spec.first && dom.clean(attr(els[0], "aria-label")).text) return "";
        return questionOf(spec.all || els, spec.first || els[0], { hidden: hiddenIn(ctx), before: ctx.preludeNode, isAction: isUploadAction, upload: !!spec.upload, forMap: ctx.forMap, isOption: function (b) { return isActionButton(ctx, b); } });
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
      if (result.text && !(spec.upload && order[i] !== "name" && isUploadAction(result.text))) return { text: result.text, marked: result.marked, source: order[i], raw: candidate(ctx, order[i], spec) };
    }
    return { text: "", marked: false, source: "", raw: "" };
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
  function sectionHeading(ctx, el, generic) {
    var heading = ctx.heading;
    if (!heading) return "";
    return inFormOf(ctx, el, heading.el, generic) ? heading.text : "";
  }

  /**
   * `node` belongs to the form `el` is in, not to the job ad above it (a "Compensation" heading there says nothing about the Email box). A page with no
   * <form> (Ashby): inside the lowest element that holds every loose control. A field with a generic label (`generic`) takes what stands above it all the same.
   */
  function inFormOf(ctx, el, node, generic) {
    var form = el.closest("form");
    if (form) return form.contains(node);
    if (node.closest("form")) return false;
    return generic || !ctx.area || ctx.area.contains(node);
  }

  function looseArea(ctx, doc) { // without hidden ones (a captcha at the end of the page) and uploads (Ashby puts "Autofill from resume" beside the form)
    var loose = Array.prototype.filter.call(doc.querySelectorAll(LOOSE_CONTROLS), function (control) { return !control.closest("form") && inputType(control) !== "file" && !unusable(ctx, control); });
    if (loose.length < 2) return null; // one box alone: whatever stands above it is all there is
    var area = loose[0].parentElement;
    while (area && !area.contains(loose[loose.length - 1])) area = area.parentElement;
    return area;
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

  /** The texts printed just before the field, labels included: the last few since the field before it, without headings and those about another control. */
  function nearbyTexts(ctx, spec, generic) {
    var first = spec.first || spec.els[0];
    var nodes = ctx.recent.filter(function (node) {
      var label = node.parentElement.closest("label");
      if (label && label.control && !label.control.contains(first) && (spec.all || spec.els).indexOf(label.control) === -1) return false;
      for (var el = node.parentElement; el; el = el.parentElement) if (el.id && ctx.described.has(el.id)) return false; // the help text of an earlier field
      return inFormOf(ctx, first, node.parentElement, generic) && !node.parentElement.closest(HEADINGS) && !root.__jf.belongsElsewhere(node, first) && !isHiddenText(ctx, node.parentElement);
    });
    var texts = [];
    var last = null;
    nodes.forEach(function (node) { // "What is your <b>gender</b>?" is one text
      var block = node.parentElement.closest(":not(" + INLINE + ")");
      if (last === block && texts.length) texts[texts.length - 1] += " " + node.data;
      else texts.push(node.data);
      last = block;
    });
    if (!generic) texts = texts.filter(function (text) { return text.indexOf("?") !== -1 || !/[.!]\s*$/.test(text); }); // a statement is a notice or the help of the field before, unless nothing else names this one
    texts = texts.filter(function (text, i) { return i >= texts.length - MAX_NEARBY || isWatched(text); });
    return generic && continues(ctx, spec, texts, generic) ? ctx.carried.texts.concat(texts) : texts;
  }

  /** This field is one more part of the question the field before it belongs to: "Expected salary", a currency, "per year", "Amount". */
  function continues(ctx, spec, texts, generic) {
    var last = ctx.carried;
    if (!last || !last.box.contains(spec.first || spec.els[0]) || !texts.every(isGeneric)) return false;
    var words = wordsIn(generic);
    return !words.some(function (word) { return REMARK_WORD.test(word); }) && (last.generic || !words.some(function (word) { return TIME_WORD.test(word); }));
  }

  function groupNames(group) {
    var names = [];
    for (var g = group, depth = 0; g && depth < 4; depth++) {
      names.push(ownGroupLabel(g));
      g = g.parentElement ? g.parentElement.closest(GROUP_SELECTOR) : null;
    }
    return names;
  }

  /**
   * Everything else the page calls this field. Only one name can be the label, and a page may call a pay, consent or self-identification question
   * "Amount" or "Choose one": the checks that keep such a question with the applicant read the context too.
   * Those with a word the checks look for come first, so nothing pushes them out.
   */
  function otherNames(ctx, spec, around) {
    var sources = spec.all ? ["question"] : ["by", "aria", "for", "wrap", "question"]; // what names one radio is an option, not the question
    return sources.map(function (source) { return candidate(ctx, source, spec); }).concat(around)
      .map(function (raw) { return dom.clean(aroundWatched(raw), MAX_NAME).text; })
      .filter(function (text) { return text && !(spec.upload && isUploadAction(text)); })
      .sort(function (a, b) { return isWatched(b) - isWatched(a) || a.length - b.length; });
  }

  function isWatched(text) {
    return text.search(WATCHED) !== -1;
  }

  /** "Amount", "Min", "Choose one", "Yes", or nothing: a label that leaves open what is asked. */
  function isGeneric(label) {
    return wordsIn(label).every(function (word) { return GENERIC_WORD.test(word); });
  }

  function wordsIn(label) {
    return dom.fold(label).replace(/\bstart typing\b/, "").split(/[^\p{L}\d]+/u).filter(Boolean);
  }

  /** A long name is cut for the context: the parts around the words the checks look for are the parts to keep. */
  function aroundWatched(raw) {
    var text = dom.collapse(raw);
    if (text.length <= MAX_NAME) return text;
    var hits = Array.from(text.matchAll(WATCHED), function (hit) { return hit.index; });
    if (hits.length === 0 || hits[hits.length - 1] < MAX_NAME / 2) return text;
    var words = hits.filter(function (at, i) { return hits.indexOf(at) === i; }).slice(-3);
    return words.map(function (at) { return text.slice(Math.max(0, at - 15), at + 25); }).join(" … ");
  }

  /** Giving (or refusing) a consent, in the words of an answer: "I agree", "Yes, I have read the policy", "Opt in". A scale ("Strongly agree" among `all`) asks for an opinion. */
  function givesConsent(text, all) {
    var said = dom.fold(text).replace(/[\u2018\u2019]/g, "'");
    return CONSENT_ANSWER.test(said) && !(all || []).some(function (one) { return SCALE_ANSWER.test(dom.fold(one)); });
  }

  /**
   * What the answers say about the question: "I consent", Male / Female. A page may call such a question "Please choose" (`generic`) or "Talent pool".
   * A question with a name of its own is a consent only when every answer but a refusal gives one: "Veteran job board" is one source among others.
   */
  function toldByAnswers(texts, generic) {
    var gives = texts.filter(function (text) { return text.length < 200 && givesConsent(text, texts); });
    var rest = texts.filter(function (text) { return gives.indexOf(text) === -1 && !REFUSAL.test(dom.fold(text)); });
    var told = gives.length && (generic || rest.length === 0) ? ["I consent"] : [];
    if (!generic) return told;
    return told.concat(SELF_ID_OPTIONS.filter(function (kind) { return texts.some(function (text) { return kind[1].test(text); }); }).map(function (kind) { return kind[0]; }));
  }

  /** One line (at most MAX_CONTEXT characters): the other names of the field, the section heading, the help text and the placeholder, minus what is already said. */
  function fieldContext(ctx, spec, label, names, generic) {
    var said = [dom.fold(label)];
    var pieces = [];
    names.concat(sectionHeading(ctx, spec.els[0], generic), helpText(ctx, spec.els.concat(spec.group ? [spec.group] : [])), placeholder(spec.els)).forEach(function (raw) {
      var text = dom.clean(raw, MAX_CONTEXT).text;
      var key = dom.fold(text);
      if (!text || said.indexOf(key) >= 0 || said[0].indexOf(key) === 0) return; // a long label comes back cut
      said.push(key);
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

  /** The block the parts of one question share (a currency and its amount): up to three levels around a control, never the whole form or page. */
  function sharedBox(el) {
    var box = null;
    for (var up = el.parentElement, depth = 0; up && depth < 3 && !up.matches("form,main,body,html"); up = up.parentElement, depth++) box = up;
    return box;
  }

  /** Records what the page calls the field beside its label: for the checks, for the record, and for the fill. */
  function nameField(ctx, entry, spec, generic, answers) {
    var label = entry.field.label;
    var nearby = nearbyTexts(ctx, spec, generic ? label || " " : "");
    var own = otherNames(ctx, spec, []);
    var names = otherNames(ctx, spec, groupNames(spec.group).concat(nearby)).concat(toldByAnswers(answers, generic));
    var context = fieldContext(ctx, spec, label, names, generic);
    if (context) entry.field.context = context;
    // For the record, which stays in the panel: its own other names, whether the label says anything, and the question of the field just before.
    var others = own.filter(function (name) { return dom.fold(name) !== dom.fold(label); });
    if (others.length) entry.field.names = dom.clean(others.join(" | "), MAX_CONTEXT).text;
    if (generic) entry.field.generic = true;
    var last = ctx.carried;
    if (last && last.box.contains(entry.els[0]) && nearby.length === 0) entry.field.after = dom.clean(last.texts.join(" | "), MAX_CONTEXT).text;
    var sure = names.filter(function (name) { return own.indexOf(name) !== -1 || name.indexOf("?") !== -1 || nearby.map(dom.fold).indexOf(dom.fold(name)) === -1; }); // a text printed near it may be its answer
    entry.els.forEach(function (el) { root.__jf.labelOf.set(el, label); root.__jf.namesOf.set(el, sure); });
    var box = sharedBox(entry.els[0]);
    ctx.carried = box ? { box: box, generic: generic, texts: nearby.concat(label).filter(Boolean).slice(-MAX_CARRIED) } : null;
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
    var answers = spec.all ? spec.all.map(function (el) { return dom.radioLabel(el, ctx.forMap); }) : options || [];
    if (label.text.length >= MAX_LABEL && dom.collapse(label.raw).length > MAX_LABEL) entry.field.cut = true;
    if (ctx.whole) entry.whole = wholeQuestion(ctx, spec, label.raw);
    nameField(ctx, entry, spec, isGeneric(label.text) || (label.source === "name" && /\d/.test(label.text)), answers); // "cards[4f1c][field0]" says nothing, "linkedin_url" does
    ctx.entries.push(entry);
    ctx.prelude = "";
    ctx.preludeNode = null;
    ctx.recent = [];
    els.forEach(function (el) { attr(el, "aria-describedby").split(/\s+/).forEach(function (id) { if (id) ctx.described.add(id); }); });
    return entry;
  }

  /** Everything a reader has to read to answer: the label uncut, what is printed just above the field, and its help text, one per line. "" when one of them is too long to read whole. */
  function wholeQuestion(ctx, spec, label) {
    var help = spec.els.concat(spec.group ? [spec.group] : []).map(function (el) {
      return attr(el, "aria-describedby").split(/\s+/).map(function (id) { var target = id && el.ownerDocument.getElementById(id); return target && !isHiddenText(ctx, target) ? visibleText(ctx, target) : ""; });
    }).reduce(function (all, some) { return all.concat(some); }, []);
    var raw = [label].concat(nearbyTexts(ctx, spec, " "), help).map(dom.collapse).filter(Boolean);
    if (raw.some(function (text) { return text.length >= MAX_QUESTION; })) return "";
    var lines = [];
    raw.map(function (text) { return dom.clean(text, MAX_QUESTION).text; }).forEach(function (text) {
      if (text && !lines.some(function (line) { return line.indexOf(text) !== -1; })) lines.push(text);
    });
    var whole = lines.join("\n");
    return whole.length >= MAX_QUESTION ? "" : whole;
  }

  function unusable(ctx, el) {
    return dom.unusableReason(el, ctx.cache) !== "";
  }

  /** Not shown to the reader. A disabled or read-only control is shown: its question is still its own. */
  function hiddenIn(ctx) {
    return function (el) { var reason = dom.unusableReason(el, ctx.cache); return reason === "hidden" || reason === "aria-hidden"; };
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
    var name = attr(el, "name");
    var all = name ? Array.prototype.filter.call((form || el.ownerDocument).querySelectorAll("input[type=radio]"), function (r) { return attr(r, "name") === name && (r.form || null) === form; }) : [el];
    var entry = addField(ctx, [el], "radio", { els: [el], group: group, all: all }, ORDER_GROUPED, isRequired(el) || groupRequired(group), option ? [option] : []);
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
    var all = group ? Array.prototype.filter.call(group.querySelectorAll("input"), function (i) { return DATE_PART.test(attr(i, "placeholder").trim()); }) : [el];
    var entry = addField(ctx, [el], "date", { els: [el], group: group, all: all }, ORDER_GROUPED, isRequired(el) || groupRequired(group), null);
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
    var lists = lower(el, "aria-haspopup") === "listbox" || lower(el, "role") === "combobox";
    addField(ctx, [el], lists ? "react-select" : "unknown", { els: [el], group: el.closest(GROUP_SELECTOR) }, ORDER_DEFAULT, isRequired(el), null);
  }

  function isActionButton(ctx, button) {
    if (/^\s*submit\s*$/i.test(attr(button, "type")) || !OPTION_ROLES[lower(button, "role")]) return false; // reads the type to leave a submit button alone
    if ([dom.collapse(dom.textOf(button)), dom.collapse(attr(button, "aria-label"))].some(saysAction)) return false;
    return !isPopupButton(button) && !unusable(ctx, button);
  }

  function saysAction(text) {
    return SUBMIT_TEXT.test(text) || ACTION_TEXT.test(text);
  }

  /** The option buttons of a group (Yes / No), or [] when it is not a group of two or more of them, or holds another field too. press.js presses one of these and nothing else. */
  function optionButtons(ctx, group) {
    if (Array.prototype.some.call(group.querySelectorAll(OTHER_FIELDS), function (el) { return inputType(el) === "file" || !unusable(ctx, el); })) return [];
    var buttons = Array.prototype.filter.call(group.querySelectorAll("button"), function (button) {
      return button.closest(GROUP_SELECTOR) === group && isActionButton(ctx, button);
    });
    return buttons.length < 2 ? [] : buttons;
  }

  function buttonText(button) {
    return dom.clean(dom.textOf(button) || attr(button, "aria-label"), MAX_OPTION_CHARS).text;
  }

  /** The checkbox Ashby keeps its Yes / No answer in: inside the group, with no label of its own. */
  function isGroupState(ctx, box) {
    return !candidate(ctx, "by", { els: [box] }) && !candidate(ctx, "aria", { els: [box] }) && !candidate(ctx, "for", { els: [box] }) && !candidate(ctx, "wrap", { els: [box] });
  }

  /** A group of option buttons is a radio field: tagged on the group, never the buttons. */
  function onGroup(ctx, group) {
    if (unusable(ctx, group)) return;
    var buttons = optionButtons(ctx, group);
    if (buttons.length === 0) return;
    Array.prototype.forEach.call(group.querySelectorAll("input[type=checkbox]"), function (box) { if (isGroupState(ctx, box)) ctx.claimed.add(box); });
    var options = buttons.slice(0, MAX_OPTIONS).map(buttonText).filter(Boolean);
    addField(ctx, [group], "radio", { els: [group], group: group, first: buttons[0] }, ORDER_GROUPED, dom.isTrue(group, "aria-required"), options);
  }

  function visit(ctx, el) {
    if (ctx.claimed.has(el)) return;
    var tag = el.tagName.toLowerCase();
    var role = lower(el, "role");
    if (tag === "input") return onInput(ctx, el);
    if (tag === "textarea") return onSimple(ctx, el, "textarea");
    if (tag === "select") return onSelect(ctx, el);
    if (CHECK_ROLES[role]) return onCustomCheckbox(ctx, el);
    if (tag === "button") return onButton(ctx, el);
    if (role === "combobox") return onComboWrapper(ctx, el);
    if (tag === "fieldset" || role === "group" || role === "radiogroup") return onGroup(ctx, el);
  }

  /** The nearest text before a control, when nothing else names it (reset after each field, as in forms.py). */
  function onText(ctx, node) {
    var parent = node.parentElement;
    var text = dom.collapse(node.data);
    if (parent && text && !parent.closest(NOT_TEXT_SELECTOR)) ctx.recent = ctx.recent.concat(node).slice(-MAX_RECENT);
    if (!parent || parent.closest(NO_PRELUDE_SELECTOR)) return;
    if (text) { ctx.prelude = text; ctx.preludeNode = node; }
  }

  function runScan(doc, wantAssign, whole) {
    var assign = wantAssign && !dom.isLinkedInPage(doc); // nothing is ever written on LinkedIn, so the scan does not even tag the page
    if (assign) {
      var old = doc.querySelectorAll("[" + dom.ID_ATTR + "]");
      for (var i = 0; i < old.length; i++) old[i].removeAttribute(dom.ID_ATTR);
    }
    var top = doc.body || doc.documentElement;
    if (!top) return [];
    var ctx = {
      assign: assign, whole: whole === true, entries: [], claimed: new Set(), cache: new Map(), forMap: dom.labelForMap(doc),
      radios: new Map(), dateGroups: new Map(), prelude: "", preludeNode: null, recent: [], carried: null, described: new Set(), area: null, heading: null,
    };
    ctx.area = looseArea(ctx, doc);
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

  /** The whole wording of the scanned field `id`, for the applicant to read before they confirm an answer; "" when it cannot be shown whole. */
  function fullQuestion(doc, id) {
    var els = dom.JF_ID.test(String(id)) ? dom.elementsFor(doc, String(id)) : [];
    var entry = els.length ? runScan(doc, false, true).filter(function (one) { return one.els.indexOf(els[0]) !== -1; })[0] : null;
    return entry ? entry.whole : "";
  }

  root.__jf.namesOf = root.__jf.namesOf || new WeakMap(); // control -> what else the page called it then
  root.__jf.labelOf = root.__jf.labelOf || new WeakMap(); // control -> its label at the last scan (fill.js tells "Select country" from an answer by it)
  root.__jf.scanForm = scanForm;
  root.__jf.saysSubmit = saysAction;
  root.__jf.givesConsent = givesConsent;
  root.__jf.toldByAnswers = toldByAnswers;
  root.__jf.isGeneric = isGeneric;
  /** [{ el, text }] for the option buttons of a tagged group, by the scan's own rule. */
  root.__jf.optionButtonsOf = function (group) {
    return optionButtons({ cache: new Map() }, group).map(function (button) { return { el: button, text: buttonText(button) }; });
  };
  root.__jf.describeFields = describeFields;
  root.__jf.fullQuestion = fullQuestion;
})(typeof globalThis !== "undefined" ? globalThis : this);
