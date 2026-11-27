import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withFileLockSync } from "../src/utils/file-lock.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-lock-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("withFileLockSync", () => {
	it("在锁内执行并返回值，结束后释放锁", () => {
		const file = join(dir, "state.json");
		const result = withFileLockSync(file, () => {
			writeFileSync(file, "x", "utf-8");
			return 42;
		});

		expect(result).toBe(42);
		expect(readFileSync(file, "utf-8")).toBe("x");
		expect(existsSync(`${file}.lock`)).toBe(false);
	});

	it("异常时也会释放锁", () => {
		const file = join(dir, "state.json");
		expect(() =>
			withFileLockSync(file, () => {
				throw new Error("boom");
			}),
		).toThrow("boom");
		expect(existsSync(`${file}.lock`)).toBe(false);
	});

	it("目标文件不存在时也能加锁", () => {
		const file = join(dir, "nested", "missing.json");
		expect(withFileLockSync(file, () => "ok")).toBe("ok");
	});
});
