import { existsSync, readFileSync } from "node:fs";

const readmePath = "README.md";
const text = readFileSync(readmePath, "utf8");

/** GitHub heading slug: drop punctuation, spaces become hyphens, keep Unicode letters/numbers. */
function slug(heading) {
	return heading
		.trim()
		.replace(/`/g, "")
		.replace(/<[^>]+>/g, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, "")
		.replace(/\s+/g, "-");
}

const anchors = new Set(
	text
		.split("\n")
		.filter((line) => /^##\s/.test(line))
		.map((line) => slug(line.replace(/^##\s+/, ""))),
);

const failures = [];
let checked = 0;
for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
	const target = match[1];
	if (/^(https?:|mailto:)/.test(target)) continue;
	checked++;
	const [path, hash] = target.split("#");
	if (path && !existsSync(path)) {
		failures.push(`missing file: ${target}`);
		continue;
	}
	if (hash && !anchors.has(hash)) {
		failures.push(`missing anchor: ${target}`);
	}
}

if (failures.length > 0) {
	console.error(`${readmePath} has ${failures.length} broken link(s):`);
	for (const failure of failures) console.error(`  ${failure}`);
	process.exit(1);
}
console.log(`README links ok (${checked} local link(s)).`);
