// release: what is under "Unreleased" becomes the version now in package.json (run by npm version).
// notes: prints what is written about that version (for the release on GitHub).
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const text = readFileSync("CHANGELOG.md", "utf8").replaceAll("\r\n", "\n");
/** The text under the heading that starts like this, up to the next one. */
const under = (heading) => text.split(/^## /m).find((part) => part.startsWith(heading))?.replace(/^.*\n/, "").trim();

if (process.argv[2] === "release") {
	if (!under("Unreleased")) throw new Error('CHANGELOG.md: write under "Unreleased" what changed first');
	writeFileSync("CHANGELOG.md", text.replace(/^## Unreleased$/m, `## Unreleased\n\n## ${version} (${new Date().toISOString().slice(0, 10)})`));
} else {
	const notes = under(`${version} (`);
	if (!notes) throw new Error(`CHANGELOG.md says nothing about ${version}`);
	console.log(notes);
}
