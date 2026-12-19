// A react-select stand-in for the tests of combo.js and of Fill with plan (shared; not a test file).
// It behaves like the Greenhouse job board's react-select: typing filters the options (substring), the first shown option is the focused one,
// ArrowDown moves the focus, Enter picks the focused option, Escape closes the menu.

export const LABEL = "If offered the role, what country would you be working from?";

export function comboHtml({ id = "q1", label = LABEL, wrapper = false } = {}) {
  const input = `<input id="${id}" class="select__input" ${wrapper ? "" : 'role="combobox" aria-expanded="false"'} aria-labelledby="${id}-label" type="text" value="">`;
  const control = wrapper
    ? `<div class="select__control" role="combobox" aria-labelledby="${id}-label"><div class="select__value-container"><div class="select__placeholder">Select...</div><div class="select__input-container">${input}</div></div></div>`
    : `<div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div><div class="select__input-container">${input}</div></div></div>`;
  return `<div class="select__container"><label id="${id}-label" for="${id}">${label}<span>*</span></label><div class="select-shell">${control}</div></div>`;
}

/**
 * A react-select stand-in on the input with this id. opts: delayMs (render the menu that long after typing), focusMark
 * ("both" | "class" | "aria" | "none": how the focused option is shown), held (an option already committed).
 */
export function fakeSelect(win, doc, id, options, opts = {}) {
  const input = doc.getElementById(id);
  const shell = input.closest(".select-shell");
  const valueBox = input.closest(".select__value-container");
  const mark = opts.focusMark ?? "both";
  const keys = [];
  let shown = [];
  let focus = -1;
  let menu = null;
  let committed = opts.held ?? null;

  function paintValue() {
    valueBox.querySelector(".select__single-value")?.remove();
    valueBox.querySelector(".select__placeholder").hidden = committed !== null;
    if (committed !== null) {
      const single = doc.createElement("div");
      single.className = "select__single-value";
      single.textContent = committed;
      valueBox.insertBefore(single, valueBox.firstChild);
    }
  }
  function close() {
    menu?.remove();
    menu = null;
    shown = [];
    focus = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-controls");
    input.setAttribute("aria-activedescendant", "");
  }
  function paintMenu() {
    menu?.remove();
    menu = doc.createElement("div");
    menu.className = "select__menu";
    const list = doc.createElement("div");
    list.setAttribute("role", "listbox");
    list.id = `${id}-listbox`;
    shown.forEach((text, i) => {
      const option = doc.createElement("div");
      option.setAttribute("role", "option");
      option.id = `${id}-option-${i}`;
      option.className = `select__option${opts.extraClass ? ` ${opts.extraClass}` : ""}${i === focus && (mark === "both" || mark === "class") ? " select__option--is-focused" : ""}`;
      option.textContent = text;
      list.appendChild(option);
    });
    menu.appendChild(list);
    shell.appendChild(menu);
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", list.id);
    input.setAttribute("aria-activedescendant", focus >= 0 && (mark === "both" || mark === "aria") ? `${id}-option-${focus}` : "");
  }
  input.addEventListener("input", () => {
    const typed = input.value.toLowerCase();
    const render = () => {
      if (input.value === "") return close();
      shown = options.filter((text) => text.toLowerCase().includes(typed));
      focus = shown.length ? 0 : -1;
      paintMenu();
    };
    if (opts.delayMs) win.setTimeout(render, opts.delayMs);
    else win.setTimeout(render, 0); // React renders after the event, not inside it
  });
  input.addEventListener("keydown", (event) => {
    keys.push(event.key);
    if (event.key === "ArrowDown" && shown.length) {
      focus = (focus + 1) % shown.length;
      paintMenu();
    } else if (event.key === "Enter" && focus >= 0 && !opts.ignoreEnter) {
      committed = shown[focus];
      input.value = "";
      close();
      paintValue();
    } else if (event.key === "Escape") close();
  });
  paintValue();
  return { keys, committed: () => committed, input };
}
