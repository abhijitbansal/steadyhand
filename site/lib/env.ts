import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";

export function siteEnv() {
  const { env, ctx, cf } = getCloudflareContext();
  return {
    db: env.DB,
    docs: env.DOCS,
    accessTeamDomain: env.ACCESS_TEAM_DOMAIN,
    accessAud: env.ACCESS_AUD,
    ownerEmail: env.OWNER_EMAIL,
    ctx,
    cf,
  };
}
