/**
 * Persistent, self-evolving memory for the personal agent.
 *
 * Two layers live under the project's .pi/memory/:
 * - core.md: small, always-injected identity and preferences (markdown)
 * - long-term.jsonl: cross-session facts, preferences, lessons and episodes
 *
 * 向量不再内联在 JSONL 里：内容与向量分开存（见 embedding-store.ts），
 * 让 remember() 只重写纯文本，避免「加一条记忆重写整份带大数组的文件」。
 * Episodic (session) memory stays in the existing session JSONL files and is not duplicated here.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { uuidv7 } from "@earendil-works/pi-ai";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { atomicWriteFileSync } from "../../utils/atomic-write.ts";
import { withFileLockSync } from "../../utils/file-lock.ts";
import { cosineSimilarity, embed } from "./embedding.ts";
import { loadEmbeddings, saveEmbedding } from "./embedding-store.ts";

export type MemoryType = "fact" | "preference" | "lesson" | "episode";

export interface MemoryEntry {
	id: string;
	type: MemoryType;
	content: string;
	tags: string[];
	createdAt: number;
	updatedAt: number;
	/**
	 * 旧格式的内联向量。仅在读取历史文件时出现；下次写入会剥离并迁移到 embedding-store。
	 * 新代码不要写这个字段。
	 */
	embedding?: number[];
}

export type RecallMode = "keyword" | "embedding";

export interface RecallResult {
	entries: MemoryEntry[];
	mode: RecallMode;
}

function memoryDir(): string {
	return join(process.cwd(), CONFIG_DIR_NAME, "memory");
}

function corePath(): string {
	return join(memoryDir(), "core.md");
}

function longTermPath(): string {
	return join(memoryDir(), "long-term.jsonl");
}

function ensureDir(): string {
	const dir = memoryDir();
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}
	return dir;
}

function readLongTerm(): MemoryEntry[] {
	const path = longTermPath();
	if (!existsSync(path)) return [];
	const lines = readFileSync(path, "utf-8").split("\n");
	const entries: MemoryEntry[] = [];
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			entries.push(JSON.parse(trimmed) as MemoryEntry);
		} catch {
			// Skip a corrupt line; the rest of the file stays usable.
		}
	}
	return entries;
}

/** 写回长期记忆：剥离旧内联向量，原子替换整个文件。调用方负责加锁。 */
function writeLongTerm(entries: MemoryEntry[]): void {
	ensureDir();
	const lines = entries.map((entry) => {
		const { embedding: _legacyVector, ...persisted } = entry;
		return JSON.stringify(persisted);
	});
	atomicWriteFileSync(longTermPath(), `${lines.join("\n")}\n`);
}

/** Read the core memory as plain text. Empty string when none exists. */
export function getCoreMemory(): string {
	const path = corePath();
	if (!existsSync(path)) return "";
	return readFileSync(path, "utf-8").trim();
}

/** Replace the core memory wholesale. */
export function setCoreMemory(text: string): void {
	ensureDir();
	atomicWriteFileSync(corePath(), `${text.trimEnd()}\n`);
}

/** Append one long-term memory entry. */
export function remember(content: string, type: MemoryType = "fact", tags: string[] = []): MemoryEntry {
	const entry: MemoryEntry = {
		id: uuidv7(),
		type,
		content,
		tags,
		createdAt: Date.now(),
		updatedAt: Date.now(),
	};
	withFileLockSync(longTermPath(), () => {
		const entries = readLongTerm();
		entries.push(entry);
		writeLongTerm(entries);
	});
	return entry;
}

const EMBED_THRESHOLD = Number(process.env.PI_EMBED_THRESHOLD ?? 50);
const EMBED_TOP_K = 10;

function keywordRecall(entries: MemoryEntry[], keyword: string): MemoryEntry[] {
	const needle = keyword.toLowerCase();
	return entries
		.filter((entry) => {
			const haystack = `${entry.content}\n${entry.tags.join("\n")}`.toLowerCase();
			return haystack.includes(needle);
		})
		.sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * 确保每条记忆都有向量：先读旁路存储，再把旧内联向量迁移过去，
 * 最后为缺失的条目调用 embedding 接口。返回 id → 向量。
 */
async function ensureEmbeddings(entries: MemoryEntry[]): Promise<Map<string, Float32Array>> {
	const dir = memoryDir();
	const vectors = loadEmbeddings(
		dir,
		entries.map((entry) => entry.id),
	);
	let migratedLegacy = false;

	for (const entry of entries) {
		if (vectors.has(entry.id)) continue;

		// 旧格式：向量内联在 JSONL 里，迁移到旁路存储并从内存对象剥离。
		if (entry.embedding && entry.embedding.length > 0) {
			const legacyVector = entry.embedding;
			saveEmbedding(entry.id, legacyVector, dir);
			vectors.set(entry.id, new Float32Array(legacyVector));
			delete entry.embedding;
			migratedLegacy = true;
			continue;
		}

		const vector = await embed(entry.content);
		if (vector) {
			saveEmbedding(entry.id, vector, dir);
			vectors.set(entry.id, new Float32Array(vector));
		}
	}

	if (migratedLegacy) {
		withFileLockSync(longTermPath(), () => writeLongTerm(entries));
	}
	return vectors;
}

/** Return matching entries: keyword while memory is small, embedding similarity once it grows. */
export async function recall(keyword: string): Promise<RecallResult> {
	const entries = readLongTerm();
	if (entries.length < EMBED_THRESHOLD) return { entries: keywordRecall(entries, keyword), mode: "keyword" };

	const queryEmbedding = await embed(keyword);
	if (!queryEmbedding) return { entries: keywordRecall(entries, keyword), mode: "keyword" };

	const vectors = await ensureEmbeddings(entries);
	const query = new Float32Array(queryEmbedding);
	const matches = entries
		.map((entry) => {
			const vector = vectors.get(entry.id);
			return { entry, score: vector ? cosineSimilarity(query, vector) : 0 };
		})
		.sort((a, b) => b.score - a.score)
		.slice(0, EMBED_TOP_K)
		.map((item) => item.entry);
	return { entries: matches, mode: "embedding" };
}

/** Return every long-term entry, most recently updated first. */
export function listMemories(): MemoryEntry[] {
	return readLongTerm().sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Replace an entry's content/type/tags by id. Returns the updated entry, or undefined when absent. */
export function updateMemory(
	id: string,
	patch: Partial<Pick<MemoryEntry, "content" | "type" | "tags">>,
): MemoryEntry | undefined {
	return withFileLockSync(longTermPath(), () => {
		const entries = readLongTerm();
		const index = entries.findIndex((entry) => entry.id === id);
		if (index === -1) return undefined;
		entries[index] = { ...entries[index], ...patch, updatedAt: Date.now() };
		writeLongTerm(entries);
		return entries[index];
	});
}

/** Remove an entry by id. Returns true when it was found and removed. */
export function forget(id: string): boolean {
	return withFileLockSync(longTermPath(), () => {
		const entries = readLongTerm();
		const next = entries.filter((entry) => entry.id !== id);
		if (next.length === entries.length) return false;
		writeLongTerm(next);
		return true;
	});
}
