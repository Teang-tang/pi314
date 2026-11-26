import { describe, expect, it } from "vitest";
import { cosineSimilarity } from "../src/core/memory/embedding.ts";

describe("cosineSimilarity", () => {
	it("returns 1 for identical vectors", () => {
		expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
	});

	it("returns 0 for orthogonal vectors", () => {
		expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
	});

	it("returns a negative value for opposite vectors", () => {
		expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1);
	});

	it("returns 0 when a vector is all zeros", () => {
		expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
	});
});
