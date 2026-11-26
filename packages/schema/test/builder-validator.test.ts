import { describe, expect, it } from "vitest";
import { arr, bool, compile, int, obj, str } from "../src/index.ts";

describe("pi-schema builder + validator", () => {
	it("compiles an object schema and checks values", () => {
		const schema = obj({ name: str(), age: int() });
		const v = compile(schema);
		expect(v.check({ name: "a", age: 1 })).toBe(true);
		expect(v.check({ name: "a", age: "x" })).toBe(false);
		expect(v.check({ age: 1 })).toBe(false); // missing required
	});

	it("validate() returns a discriminated result", () => {
		const v = compile(obj({ name: str() }));
		const ok = v.validate({ name: "x" });
		expect(ok.ok).toBe(true);

		const bad = v.validate({ name: 123 });
		expect(bad.ok).toBe(false);
		if (!bad.ok) expect(bad.errors.length).toBeGreaterThan(0);
	});

	it("supports arrays and booleans", () => {
		const v = compile(obj({ tags: arr(str()), active: bool() }));
		expect(v.check({ tags: ["a", "b"], active: true })).toBe(true);
		expect(v.check({ tags: [], active: false })).toBe(true);
		expect(v.check({ tags: [1], active: true })).toBe(false);
	});
});
