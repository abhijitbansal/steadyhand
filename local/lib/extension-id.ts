/**
 * The Chrome extension's id: a fixed constant, the only extension origin the local server trusts.
 * It is derived from the public `key` in extension/manifest.json by `node extension/scripts/extension-id.mjs`, which
 * rewrites the line below; extension-id.test.ts fails when the two drift. Never compute it at run time and never read
 * it from the environment: a stand-in id would let any other extension talk to the local API.
 */
export const EXTENSION_ID = "jneidhmajmifnaibcpkpmnnkkdfknlmo";
