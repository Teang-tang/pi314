/**
 * Text embeddings for semantic recall.
 *
 * Backend is configured by environment variables:
 * - EMBEDDING_API_URL: OpenAI-compatible endpoint (default: SiliconFlow)
 * - EMBEDDING_MODEL: embedding model id (default: BAAI/bge-m3)
 * - EMBEDDING_API_KEY: bearer token for the endpoint
 * - EMBEDDING_DIM: "auto" to omit dimensions, or a number to request a size
 *
 * Also tolerates Ollama's /api/embed response shape, so a local Ollama stays a valid fallback.
 * Returns null on any failure so recall falls back to keyword matching.
 */

const EMBEDDING_API_URL = process.env.EMBEDDING_API_URL ?? "https://api.siliconflow.cn/v1/embeddings";
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL ?? "BAAI/bge-m3";
const EMBEDDING_API_KEY = process.env.EMBEDDING_API_KEY;
const EMBEDDING_DIM = process.env.EMBEDDING_DIM ?? "auto";

/** Embed one string. Returns null when the backend is unavailable or the call fails. */
export async function embed(text: string): Promise<number[] | null> {
	try {
		const body: Record<string, unknown> = { model: EMBEDDING_MODEL, input: text };
		const dim = Number(EMBEDDING_DIM);
		if (EMBEDDING_DIM !== "auto" && !Number.isNaN(dim)) body.dimensions = dim;

		const headers: Record<string, string> = { "Content-Type": "application/json" };
		if (EMBEDDING_API_KEY) headers.Authorization = `Bearer ${EMBEDDING_API_KEY}`;

		const response = await fetch(EMBEDDING_API_URL, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(15_000),
		});
		if (!response.ok) return null;

		const data = (await response.json()) as { data?: { embedding?: number[] }[]; embeddings?: number[][] };
		const vector = data.data?.[0]?.embedding ?? data.embeddings?.[0];
		return vector && vector.length > 0 ? vector : null;
	} catch {
		return null;
	}
}

/** Cosine similarity between two equal-length vectors（支持 Float32Array）。 */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
	let dot = 0;
	let normA = 0;
	let normB = 0;
	for (let i = 0; i < a.length; i++) {
		dot += a[i] * b[i];
		normA += a[i] * a[i];
		normB += b[i] * b[i];
	}
	const denominator = Math.sqrt(normA) * Math.sqrt(normB);
	return denominator === 0 ? 0 : dot / denominator;
}
