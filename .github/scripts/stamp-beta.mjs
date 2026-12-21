// Writes the manifest.json for a beta release: the stable manifest with the beta tag's version,
// and mobile allowed so betas can be tried on phones. Fails unless the tag is x.y.z-something
// with x.y.z above the stable version, so BRAT ranks the beta above the current release.
// Usage: node stamp-beta.mjs <tag> <stable manifest.json> <output manifest.json>
import { readFileSync, writeFileSync } from "node:fs";

const [tag, from, to] = process.argv.slice(2);
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const beta = /^(\d+)\.(\d+)\.(\d+)-[0-9A-Za-z.-]+$/.exec(tag ?? "");
if (!beta) fail(`Beta tag ${tag} isn't x.y.z-something, such as 0.2.0-beta.1`);

const manifest = JSON.parse(readFileSync(from, "utf8"));
const stable = /^(\d+)\.(\d+)\.(\d+)$/.exec(manifest.version);
if (!stable) fail(`${from} version ${manifest.version} isn't x.y.z`);

const diff = [1, 2, 3].map((i) => Number(beta[i]) - Number(stable[i])).find((d) => d !== 0) ?? 0;
if (diff <= 0) fail(`Beta ${tag} must be above the stable version ${manifest.version}`);

manifest.version = tag;
// Every beta allows mobile while betas exist to test it; once main's manifest.json allows mobile
// this line does nothing. Drop it if a beta should stay off phones.
manifest.isDesktopOnly = false;
writeFileSync(to, JSON.stringify(manifest, null, 2) + "\n");
console.log(`${to}: version ${tag}, isDesktopOnly false`);
