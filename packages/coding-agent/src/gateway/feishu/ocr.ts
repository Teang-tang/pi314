/**
 * Local OCR fallback for the Feishu gateway: tesseract.js, no API key.
 * The worker is created once per process; language data is cached under .pi/ocr/.
 */

import { mkdirSync } from "node:fs";
import { createWorker, type Worker } from "tesseract.js";

let workerPromise: Promise<Worker> | undefined;
let workerLangs: string | undefined;

function getWorker(langs: string, cachePath: string): Promise<Worker> {
	if (!workerPromise || workerLangs !== langs) {
		mkdirSync(cachePath, { recursive: true });
		workerLangs = langs;
		const created = createWorker(langs, undefined, { cachePath });
		workerPromise = created.catch((error: unknown) => {
			workerPromise = undefined;
			workerLangs = undefined;
			throw error;
		});
	}
	return workerPromise;
}

/** Transcribe text from the image. Returns an empty string when nothing was recognized. */
export async function localOcr(image: Buffer, langs: string, cachePath: string): Promise<string> {
	const worker = await getWorker(langs, cachePath);
	const result = await worker.recognize(image);
	return result.data.text.trim();
}

/** Release the OCR worker, for shutdown. */
export async function terminateOcr(): Promise<void> {
	const worker = await workerPromise?.catch(() => undefined);
	workerPromise = undefined;
	workerLangs = undefined;
	if (worker) await worker.terminate();
}
