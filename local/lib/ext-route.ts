import { forbidden } from "./auth";
import { localConfig, type LocalConfig } from "./config";

/** Binds a handler to the launcher's config; an unconfigured server fails closed with the bare 403. */
export function withConfig(handler: (req: Request, cfg: LocalConfig) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    try {
      return await handler(req, localConfig());
    } catch {
      return forbidden();
    }
  };
}
