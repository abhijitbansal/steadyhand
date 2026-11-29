/**
 * Process-wide state that more than one module copy must see. The Next build can bundle a module into the page and
 * into each API route separately, so a plain module-level variable would be one value per copy (a page that always
 * reads an idle runner, a shutdown hook registered twice, two write queues that do not exclude each other). State kept
 * under a `Symbol.for` key on `globalThis` is one value for the whole server process.
 */
export function sharedState<T>(name: string, init: () => T): T {
  const registry = globalThis as unknown as Record<symbol, T | undefined>;
  const key = Symbol.for(`jf.${name}`);
  registry[key] ??= init();
  return registry[key] as T;
}
