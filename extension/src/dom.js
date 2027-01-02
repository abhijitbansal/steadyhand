/*
 * dom.js: shared DOM helpers for the scripts injected into an application page.
 *
 * LOADING: a classic script, no exports, no build step. chrome.scripting injects the files in this order:
 *   dom.js, question.js, labels.js, fill.js, press.js, combo.js, attach.js
 * Each attaches to `globalThis.__jf` (dom.js as `__jf.dom`, labels.js as `__jf.scanForm`, fill.js as
 * `__jf.applyPlan` and `__jf.readBack`) and nothing else leaks. The panel then calls them with
 * chrome.scripting.executeScript({ func: () => globalThis.__jf.scanForm(document) }). The tests evaluate the same
 * files as classic scripts inside a jsdom window (extension/test/helpers.js), so the code that ships is the code tested.
 *
 * Everything takes the `doc` it works on and reaches the window through `doc.defaultView`: no ambient globals.
 * This file never clicks, submits or navigates anything; it only reads.
 */
(function (root) {
  "use strict";

  var ns = root.__jf || (root.__jf = {});

  /** A global character class from code point ranges, built at run time so the source stays plain ASCII. */
  function charClass(ranges) {
    var body = ranges.map(function (r) { return String.fromCharCode(r[0]) + (r[1] > r[0] ? "-" + String.fromCharCode(r[1]) : ""); }).join("");
    return new RegExp("[" + body + "]", "g");
  }

  var JF_ID = /^jf-[1-9][0-9]{0,5}$/;
  var ID_ATTR = "data-jf-id";
  var SUPPRESS_TAGS = { SCRIPT: 1, STYLE: 1, TITLE: 1, SELECT: 1, OPTION: 1, TEXTAREA: 1, NOSCRIPT: 1 };
  var REQUIRED_MARK = new RegExp("\\s*(\\(required\\)|\\*|" + String.fromCharCode(0x2731) + ")\\s*$", "i");
  var CONTROL_OR_BIDI = charClass([[0, 31], [127, 159], [0x200b, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2060, 0x2069], [0xfeff, 0xfeff]]);
  var LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
  var MAX_RAW_TEXT = 4000;
  var MAX_WALK_DEPTH = 60;

  /** Every run of whitespace (including NBSP and NEL) becomes one space; the ends are trimmed. */
  function collapse(text) {
    return String(text).replace(/[\s\u0085]+/g, " ").trim();
  }

  /** Cut to `max` characters without leaving half a surrogate pair. */
  function cap(text, max) {
    var out = text.length > max ? text.slice(0, max) : text;
    return out.replace(LONE_SURROGATE, "");
  }

  /** A label as the server and the record will see it: collapsed, control and bidi characters gone, `*` and "(required)" stripped. */
  function clean(raw, max) {
    var text = collapse(collapse(String(raw).slice(0, MAX_RAW_TEXT)).replace(CONTROL_OR_BIDI, "").replace(LONE_SURROGATE, ""));
    var marked = false;
    while (REQUIRED_MARK.test(text)) {
      text = text.replace(REQUIRED_MARK, "").trim();
      marked = true;
    }
    return { text: cap(text, max || 500), marked: marked };
  }

  /** Case, whitespace and compatibility-form (NBSP, full-width) insensitive text for comparing option labels. */
  function fold(text) {
    return collapse(String(text).normalize("NFKC")).toLowerCase();
  }

  /** The visible text of a node, leaving out form-control internals (select options, textarea, script). */
  function textOf(node) {
    var parts = [];
    var size = 0;
    function walk(n, depth) {
      if (size > MAX_RAW_TEXT || depth > MAX_WALK_DEPTH) return;
      if (n.nodeType === 3) {
        parts.push(n.data);
        size += n.data.length;
      } else if (n.nodeType === 1 && !SUPPRESS_TAGS[n.tagName.toUpperCase()]) {
        for (var c = n.firstChild; c; c = c.nextSibling) walk(c, depth + 1);
      }
    }
    walk(node, 0);
    return parts.join("");
  }

  function attr(el, name) {
    var value = el.getAttribute(name);
    return value === null ? "" : value;
  }
  function isTrue(el, name) {
    return attr(el, name).trim().toLowerCase() === "true";
  }

  /**
   * Why the element cannot be used right now, or "" when it can: disabled, readonly, aria-hidden (on it or an ancestor)
   * or not rendered (hidden attribute, display:none or visibility:hidden by inline style or stylesheet).
   * `cache` (a Map) lets one scan share the stylesheet lookups between neighbours.
   */
  function unusableReason(el, cache) {
    var win = el.ownerDocument.defaultView;
    if (el.disabled === true || isTrue(el, "aria-disabled")) return "disabled";
    if (el.readOnly === true || el.hasAttribute("readonly") || isTrue(el, "aria-readonly")) return "readonly";
    var visibility = "";
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.tagName === "FIELDSET" && n.hasAttribute("disabled")) return "disabled";
      if (isTrue(n, "aria-hidden")) return "aria-hidden";
      if (n.hasAttribute("hidden")) return "hidden";
      var inline = n.style || {};
      if (inline.display === "none") return "hidden";
      if (!visibility && (inline.visibility === "hidden" || inline.visibility === "collapse" || inline.visibility === "visible")) visibility = inline.visibility;
      var computed = cache && cache.get(n);
      if (computed === undefined && win && win.getComputedStyle) {
        try {
          var style = win.getComputedStyle(n);
          computed = { display: style.display, visibility: style.visibility };
        } catch (error) {
          computed = null;
        }
        if (cache) cache.set(n, computed);
      }
      if (computed && computed.display === "none") return "hidden";
      if (n === el && !visibility && computed && (computed.visibility === "hidden" || computed.visibility === "collapse")) visibility = "hidden";
    }
    return visibility === "hidden" || visibility === "collapse" ? "hidden" : "";
  }

  /** Disabled by attribute, aria-disabled or a disabled fieldset ancestor (the only gate file inputs get: they are often hidden on purpose). */
  function isDisabled(el) {
    if (el.disabled === true || isTrue(el, "aria-disabled")) return true;
    return !!el.closest("fieldset[disabled]");
  }

  /** `label[for]` text by target id (first non-empty label wins), built once per call site. */
  function labelForMap(doc) {
    var map = new Map();
    var labels = doc.querySelectorAll("label[for]");
    for (var i = 0; i < labels.length; i++) {
      var target = labels[i].getAttribute("for");
      var text = collapse(textOf(labels[i]));
      if (target && text && !map.has(target)) map.set(target, text);
    }
    return map;
  }

  /** The text of the elements named by an aria-labelledby attribute, joined. */
  function labelledByText(el) {
    var ids = attr(el, "aria-labelledby").split(/\s+/).filter(Boolean).slice(0, 10);
    var doc = el.ownerDocument;
    var parts = [];
    for (var i = 0; i < ids.length; i++) {
      var target = doc.getElementById(ids[i]);
      var text = target ? collapse(textOf(target)) : "";
      if (text) parts.push(text);
    }
    return parts.join(" ");
  }

  /** The label of one radio option: aria-labelledby, label[for], wrapping label, aria-label, then its value. */
  function radioLabel(radio, forMap) {
    var wrapping = radio.closest("label");
    var sources = [
      labelledByText(radio),
      radio.id && forMap ? forMap.get(radio.id) || "" : "",
      wrapping ? textOf(wrapping) : "",
      attr(radio, "aria-label"),
      attr(radio, "value"),
    ];
    for (var i = 0; i < sources.length; i++) {
      var text = clean(sources[i], 300).text;
      if (text) return text;
    }
    return "";
  }

  /**
   * True for a LinkedIn host: the registrable label is linkedin, licdn or lnkd under any top-level name, subdomains included, one trailing dot
   * being the same host. The page scripts refuse to write on such a page (the owner applies on the company's own page; AGENTS.md). The panel has
   * its own copy of the rule in match.js (this file cannot be imported); tests/fixtures/linkedin-hosts.json drives both.
   */
  function isLinkedInHost(host) {
    return /^(?:.*\.)?(?:linkedin|licdn|lnkd)\.(?:[a-z0-9-]{2,63}|(?:co|com|org|net|ac|gov|edu|ne|or|go|gob)\.[a-z]{2})\.?$/i.test(typeof host === "string" ? host : "");
  }

  /** The document is a page on a LinkedIn host. */
  function isLinkedInPage(doc) {
    var where = doc && doc.location;
    return !!where && isLinkedInHost(where.hostname);
  }

  /** The elements carrying a field id, or [] for anything that is not exactly `jf-<number>` (no selector injection). */
  function elementsFor(doc, id) {
    if (typeof id !== "string" || !JF_ID.test(id)) return [];
    return Array.prototype.slice.call(doc.querySelectorAll("[" + ID_ATTR + '="' + id + '"]'));
  }

  ns.dom = {
    ID_ATTR: ID_ATTR,
    JF_ID: JF_ID,
    attr: attr,
    isTrue: isTrue,
    collapse: collapse,
    clean: clean,
    cap: cap,
    fold: fold,
    textOf: textOf,
    unusableReason: unusableReason,
    isDisabled: isDisabled,
    labelForMap: labelForMap,
    labelledByText: labelledByText,
    radioLabel: radioLabel,
    elementsFor: elementsFor,
    isLinkedInHost: isLinkedInHost,
    isLinkedInPage: isLinkedInPage,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
