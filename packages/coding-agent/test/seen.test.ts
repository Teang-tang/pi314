import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SeenMessageIds } from "../src/gateway/feishu/seen.ts";

describe("SeenMessageIds", () => {
	let dir: string;
	let file: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "seen-test-"));
		file = join(dir, "seen.json");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("claims a new id once", () => {
		const seen = new SeenMessageIds(file);
		expect(seen.claim("m1")).toBe(true);
		expect(seen.claim("m1")).toBe(false);
		expect(seen.claim("m2")).toBe(true);
	});

	it("persists across instances", () => {
		const first = new SeenMessageIds(file);
		first.claim("m1");
		const second = new SeenMessageIds(file);
		expect(second.claim("m1")).toBe(false);
		expect(second.claim("m2")).toBe(true);
	});

	it("evicts the oldest id beyond the cap", () => {
		const seen = new SeenMessageIds(file);
		for (let i = 0; i < 1001; i++) seen.claim(`m${i}`);
		const reloaded = new SeenMessageIds(file);
		expect(reloaded.claim("m1")).toBe(false);
		expect(reloaded.claim("m1000")).toBe(false);
		expect(reloaded.claim("m0")).toBe(true);
	});

	it("treats a corrupt file as empty", () => {
		writeFileSync(file, "not json", "utf-8");
		const seen = new SeenMessageIds(file);
		expect(seen.claim("m1")).toBe(true);
	});
});
