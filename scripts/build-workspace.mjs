#!/usr/bin/env node
/**
 * 按依赖关系构建 workspace 包。
 *
 * 根 package.json 原本把构建顺序硬编码成两串 `cd packages/x && npm run build`，
 * 新增包或调整依赖时必须同步改两处，漏改会在干净环境下构建失败。
 * 这里从各包 package.json 的 dependencies 计算拓扑顺序；同层按包名排序保证可复现。
 *
 * 用法：node scripts/build-workspace.mjs [--offline]
 * --offline 时对有 build:offline 脚本的包改用 build:offline。
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(repoRoot, "packages");
const offline = process.argv.includes("--offline");

function readJson(path) {
	return JSON.parse(readFileSync(path, "utf-8"));
}

const packages = readdirSync(packagesDir, { withFileTypes: true })
	.filter((entry) => entry.isDirectory())
	.map((entry) => {
		const dir = join(packagesDir, entry.name);
		const manifestPath = join(dir, "package.json");
		if (!existsSync(manifestPath)) return undefined;
		const manifest = readJson(manifestPath);
		const script = offline && manifest.scripts?.["build:offline"] ? "build:offline" : "build";
		if (!manifest.scripts?.[script]) return undefined;
		return {
			name: manifest.name,
			dir,
			script,
			// workspace 依赖：包名相同且在 packages 下真实存在。
			deps: Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }),
		};
	})
	.filter(Boolean);

const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
for (const pkg of packages) {
	pkg.deps = pkg.deps.filter((dep) => byName.has(dep) && dep !== pkg.name);
}

const order = [];
const pending = new Set(packages.map((pkg) => pkg.name));
while (pending.size > 0) {
	const ready = [...pending]
		.map((name) => byName.get(name))
		.filter((pkg) => pkg.deps.every((dep) => !pending.has(dep)))
		.sort((a, b) => a.name.localeCompare(b.name));
	if (ready.length === 0) {
		throw new Error(`包依赖存在环：${[...pending].join(", ")}`);
	}
	for (const pkg of ready) {
		order.push(pkg);
		pending.delete(pkg.name);
	}
}

for (const pkg of order) {
	console.log(`\n> ${pkg.name}: npm run ${pkg.script}`);
	const result = spawnSync("npm", ["--prefix", pkg.dir, "run", pkg.script], {
		stdio: "inherit",
		shell: process.platform === "win32",
	});
	if (result.status !== 0) {
		process.exit(result.status ?? 1);
	}
}
