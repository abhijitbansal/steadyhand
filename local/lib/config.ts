type Env = Readonly<Record<string, string | undefined>>;

export interface LocalConfig {
  root: string;
  python: string;
  port: number;
  uiToken: string;
  pairTokenFile: string;
  repo: string;
}

const REQUIRED = {
  root: "JF_ROOT",
  python: "JF_PYTHON",
  uiToken: "JF_LOCAL_UI_TOKEN",
  pairTokenFile: "JF_LOCAL_PAIR_TOKEN_FILE",
  repo: "JF_LOCAL_REPO",
} as const;

const PORT_VAR = "JF_LOCAL_PORT";
const MAX_PORT = 65_535;

function need(env: Env, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set; start the local manager with \`jf local\``);
  return value;
}

const BRANCH_VAR = "JF_LOCAL_BRANCH";
const BRANCH_NAME = /^[A-Za-z0-9._/-]{1,100}$/;

/** The branch `jf local` put the session on, for the header badge only. Anything that is not a plain branch name is ignored. */
export function sessionBranch(env: Env = process.env): string | null {
  const value = env[BRANCH_VAR];
  if (!value || !BRANCH_NAME.test(value) || value.startsWith("-") || value.includes("..")) return null;
  return value;
}

/** The launcher (`jf local`) hands its settings over as environment variables. Errors name the variable, never its value. */
export function localConfig(env: Env = process.env): LocalConfig {
  const portText = need(env, PORT_VAR);
  const port = /^\d{1,5}$/.test(portText) ? Number(portText) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) throw new Error(`${PORT_VAR} must be a port number`);
  return {
    root: need(env, REQUIRED.root),
    python: need(env, REQUIRED.python),
    port,
    uiToken: need(env, REQUIRED.uiToken),
    pairTokenFile: need(env, REQUIRED.pairTokenFile),
    repo: need(env, REQUIRED.repo),
  };
}
