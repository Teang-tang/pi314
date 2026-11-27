/**
 * 向量旁路存储：`.pi/memory/embeddings.bin` + `.pi/memory/embeddings-index.json`。
 *
 * 向量以 Float32 追加写入 bin，索引记录 `id → (offset, dim)`，索引本身原子写。
 * 这样 `remember()` 只重写纯文本 JSONL，不会因为一条记忆重写整份带大数组的文件；
 * 追加写也避免了「改一条向量就重排整个文件」。
 */

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "../../utils/atomic-write.ts";
import { withFileLockSync } from "../../utils/file-lock.ts";

interface EmbeddingIndexEntry {
	offset: number;
	dim: number;
}

interface EmbeddingIndexFile {
	version: 1;
	entries: Record<string, EmbeddingIndexEntry>;
}

function indexPaths(memoryDir: string): { bin: string; index: string } {
	return {
		bin: join(memoryDir, "embeddings.bin"),
		index: join(memoryDir, "embeddings-index.json"),
	};
}

function readIndex(indexPath: string): EmbeddingIndexFile {
	if (!existsSync(indexPath)) return { version: 1, entries: {} };
	try {
		const parsed = JSON.parse(readFileSync(indexPath, "utf-8")) as Partial<EmbeddingIndexFile> | null;
		const entries = parsed?.entries;
		return {
			version: 1,
			entries: typeof entries === "object" && entries !== null ? entries : {},
		};
	} catch {
		return { version: 1, entries: {} };
	}
}

/** 追加一条向量并更新索引。相同 id 再次保存会追加新副本并覆盖索引指向。 */
export function saveEmbedding(id: string, vector: number[], memoryDir: string): void {
	if (vector.length === 0) return;
	const { bin, index } = indexPaths(memoryDir);
	mkdirSync(memoryDir, { recursive: true });

	withFileLockSync(index, () => {
		const indexFile = readIndex(index);
		const offset = existsSync(bin) ? statSync(bin).size : 0;

		const floats = new Float32Array(vector);
		const fd = openSync(bin, "a");
		try {
			writeSync(fd, Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength));
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}

		indexFile.entries[id] = { offset, dim: vector.length };
		atomicWriteFileSync(index, `${JSON.stringify(indexFile)}\n`);
	});
}

/** 读取指定 id 的向量；缺失或越界的 id 直接跳过。 */
export function loadEmbeddings(memoryDir: string, ids: readonly string[]): Map<string, Float32Array> {
	const { bin, index } = indexPaths(memoryDir);
	const result = new Map<string, Float32Array>();
	if (!existsSync(bin) || !existsSync(index)) return result;

	const indexFile = readIndex(index);
	const buffer = readFileSync(bin);
	for (const id of ids) {
		const entry = indexFile.entries[id];
		if (!entry) continue;
		const bytes = entry.dim * 4;
		if (entry.offset < 0 || entry.offset + bytes > buffer.length) continue;
		const vector = new Float32Array(entry.dim);
		for (let i = 0; i < entry.dim; i++) vector[i] = buffer.readFloatLE(entry.offset + i * 4);
		result.set(id, vector);
	}
	return result;
}
