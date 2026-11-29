// view-connect.js: connection status and the pairing form. The token field is a masked input that is emptied after
// saving; the stored token is never put back into the page. The status sits in the panel header; the form is the first
// thing in the flow until the panel is connected, then it moves into the collapsed More area.

import { serverPort } from "./api.js";
import { el, button, withInfo } from "./ui.js";

const STATUS_TEXT = {
  loading: "Connecting…",
  unpaired: "Not paired. Paste the pairing token that `uv run jf local` prints.",
  rejected: "Token rejected: re-pair. Paste the current token from `uv run jf local`.",
  offline: "jf local is not running: start it with `uv run jf local`",
  ok: "Connected.",
};

export function statusText(state) {
  if (state.phase === "error") return `The server answered with an error (status ${state.httpStatus}).`;
  return STATUS_TEXT[state.phase] ?? STATUS_TEXT.loading;
}

/** The one line in the header: a dot and what is going on with the connection. */
export function renderConnect(app) {
  const { state } = app;
  return el("p", { "data-role": "status", class: `status status-${state.phase}` }, statusText(state));
}

/**
 * The /pair page's pairing request: asked here, in the panel, because only the applicant may pair. The prompt names the
 * port and never shows the token (it is not in the panel's state: it is read from the pending entry when Pair is pressed).
 * After a refused or expired pairing the reason stays until the next request.
 */
export function renderPair(app) {
  const { pending, pairError, settings } = app.state;
  if (pending === null && pairError === "") return null;
  const pairedPort = pending !== null && settings.token !== "" && settings.server !== pending.base ? serverPort(settings.server) : null;
  return el("section", { class: "banner", "data-role": "pair", "aria-label": "Pair with the manager" },
    pending === null ? null : el("div", { "data-role": "pair-prompt" },
      withInfo(el("h2", { class: "banner-title" }, `Pair with 127.0.0.1:${pending.port}?`), "pair", "pairing"),
      el("p", { class: "muted" }, `A page at 127.0.0.1:${pending.port}/pair sent this. Pair only if that was you.`),
      pairedPort === null ? null : el("p", { class: "muted", "data-role": "pair-different" }, `This is a different server than the one you are paired with (127.0.0.1:${pairedPort}).`),
      el("div", { class: "row" },
        button("Pair", "pair-accept", () => app.actions.acceptPendingPair(), { class: "primary" }),
        button("Not now", "pair-decline", () => app.actions.declinePendingPair()))),
    pairError === "" ? null : el("p", { "data-role": "pair-error", class: "error", role: "alert" }, pairError));
}

function connectionForm(app, open) {
  const { state } = app;
  const server = el("input", { name: "server", type: "text", value: state.settings.server, autocomplete: "off", spellcheck: "false" });
  const token = el("input", { name: "token", type: "password", value: "", autocomplete: "off", spellcheck: "false", placeholder: "Pairing token" });
  const error = el("p", { "data-role": "connection-error", class: "error", role: "alert", hidden: true });
  const save = async () => {
    const result = await app.actions.savePairing(server.value, token.value);
    token.value = "";
    if (!result.ok) {
      error.textContent = result.error;
      error.hidden = false;
    }
  };
  return el("details", { "data-role": "connection", class: "connection", open },
    el("summary", {}, open ? "Connect to the manager" : "Connection"),
    el("div", { class: "form" },
      el("label", {}, "Server", server),
      el("label", {}, "Token", token),
      error,
      el("div", { class: "row" }, button("Save and test", "save", save, { class: open ? "primary" : undefined }), state.settings.token ? button("Test connection", "test", () => app.actions.load()) : null)));
}

/** Until the panel is connected the form leads the flow, open. */
export function renderSetup(app) {
  return app.state.phase === "ok" ? null : connectionForm(app, true);
}

/** Once connected the form is tucked away under More, closed. */
export function renderConnection(app) {
  return app.state.phase === "ok" ? connectionForm(app, false) : null;
}
