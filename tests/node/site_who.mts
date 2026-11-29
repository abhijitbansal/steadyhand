// Prints what the hosted site renders for one identity bundle (`jf export`'s identity.json): the contact links, the page title and
// the download names. tests/test_site_identity.py runs it for the workspace owner's own values. Plain type stripping, no build step.
import { readFileSync } from "node:fs";
import { contactLinks, titleFor, whoFrom } from "../../site/lib/contact.ts";
import { downloadName } from "../../site/lib/download-name.ts";

const who = whoFrom(JSON.parse(readFileSync(process.argv[2], "utf8")));
console.log(JSON.stringify({
  name: who.displayName,
  title: titleFor(who.displayName),
  links: contactLinks(who),
  generalResume: downloadName("resume", null, null, who.fileStem),
  companyResume: downloadName("resume", "Acme Corp", "VP Engineering", who.fileStem),
  companyCover: downloadName("cover", "Acme Corp", "VP Engineering", who.fileStem),
}));
