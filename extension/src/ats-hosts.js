// ats-hosts.js: the application-form hosts a posting page may embed in an iframe. The panel asks Chrome for access to such a
// frame's origin in the same click as Fill and attach; a large frame on any other host needs the applicant's own Allow press.
// The list mirrors EMBEDDED_ATS_HOSTS in jobfinder/platforms.py (safety.test.js fails when they drift). Host suffix match.

export const EMBEDDED_ATS_HOSTS = [
  "comeet.co", "greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com", "icims.com", "smartrecruiters.com",
  "jobvite.com", "bamboohr.com", "workable.com", "recruitee.com", "breezy.hr", "jazzhr.com", "applytojob.com",
];

/** The host is a listed suffix or a subdomain of one. Case-insensitive; one trailing dot is the same host. Never true for a look-alike. */
export function isKnownAtsHost(hostname) {
  if (typeof hostname !== "string") return false;
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") return false;
  return EMBEDDED_ATS_HOSTS.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}
