import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { atomicWriteFileSync } from "../src/utils/atomic-write.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-atomic-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("atomicWriteFileSync", () => {
	it("写入并覆盖，且不残留临时文件", () => {
		const file = join(dir, "state.json");
		atomicWriteFileSync(file, "one");
		expect(readFileSync(file, "utf-8")).toBe("one");

		atomicWriteFileSync(file, "two");
		expect(readFileSync(file, "utf-8")).toBe("two");
		expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
	});

	it("自动创建父目录", () => {
		const file = join(dir, "a", "b", "state.json");
		atomicWriteFileSync(file, "x");
		expect(existsSync(file)).toBe(true);
	});
});
