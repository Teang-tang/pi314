/**
 * Persistent, self-evolving memory for the personal agent.
 *
 * Two layers live under the project's .pi/memory/:
 * - core.md: small, always-injected identity and preferences (markdown)
 * - long-term.jsonl: cross-session facts, preferences, lessons and episodes (append-only JSONL)
 *
 * Episodic (session) memory stays in the existing session JSONL files and is not duplicated here.
 * Retrieval is keyword-based for now; an embedding recall path replaces `query` once memory grows.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uuidv7 } from "@earendil-works/pi-ai";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { cosineSimilarity, embed } from "./embedding.ts";

export type MemoryType = "fact" | "preference" | "lesson" | "episode";

export interface MemoryEntry {
	id: string;
	type: MemoryType;
	content: string;
	tags: string[];
	createdAt: number;
	updatedAt: number;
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

function writeLongTerm(entries: MemoryEntry[]): void {
	ensureDir();
	writeFileSync(longTermPath(), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf-8");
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
	writeFileSync(corePath(), `${text.trimEnd()}\n`, "utf-8");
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
	const entries = readLongTerm();
	entries.push(entry);
	writeLongTerm(entries);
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

/** Compute embeddings for entries that lack one, caching them back to disk. */
async function ensureEmbeddings(entries: MemoryEntry[]): Promise<MemoryEntry[]> {
	const missing = entries.filter((entry) => !entry.embedding);
	if (missing.length === 0) return entries;
	let changed = false;
	for (const entry of missing) {
		const vector = await embed(entry.content);
		if (vector) {
			entry.embedding = vector;
			changed = true;
		}
	}
	if (changed) writeLongTerm(entries);
	return entries;
}

/** Return matching entries: keyword while memory is small, embedding similarity once it grows. */
export async function recall(keyword: string): Promise<RecallResult> {
	const entries = readLongTerm();
	if (entries.length < EMBED_THRESHOLD) return { entries: keywordRecall(entries, keyword), mode: "keyword" };

	const queryEmbedding = await embed(keyword);
	if (!queryEmbedding) return { entries: keywordRecall(entries, keyword), mode: "keyword" };

	const embedded = await ensureEmbeddings(entries);
	const matches = embedded
		.map((entry) => ({ entry, score: entry.embedding ? cosineSimilarity(queryEmbedding, entry.embedding) : 0 }))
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
	const entries = readLongTerm();
	const index = entries.findIndex((entry) => entry.id === id);
	if (index === -1) return undefined;
	entries[index] = { ...entries[index], ...patch, updatedAt: Date.now() };
	writeLongTerm(entries);
	return entries[index];
}

/** Remove an entry by id. Returns true when it was found and removed. */
export function forget(id: string): boolean {
	const entries = readLongTerm();
	const next = entries.filter((entry) => entry.id !== id);
	if (next.length === entries.length) return false;
	writeLongTerm(next);
	return true;
}
