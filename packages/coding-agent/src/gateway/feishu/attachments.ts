/**
 * 出站附件：识别图片/文件、检查大小，并给出飞书上传所需的 file_type。
 *
 * 飞书限制：图片 ≤ 10MB，文件 ≤ 30MB，且不允许空文件。
 * 路径支持绝对路径、相对项目根目录、以及 ~ 开头的主目录。
 */

import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";

export type AttachmentKind = "image" | "file";
export type FeishuFileType = "opus" | "mp4" | "pdf" | "doc" | "xls" | "ppt" | "stream";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const FILE_TYPE_BY_EXTENSION: Record<string, FeishuFileType> = {
	".pdf": "pdf",
	".doc": "doc",
	".docx": "doc",
	".xls": "xls",
	".xlsx": "xls",
	".ppt": "ppt",
	".pptx": "ppt",
	".mp4": "mp4",
	".opus": "opus",
};

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const FILE_MAX_BYTES = 30 * 1024 * 1024;

export interface AttachmentInfo {
	/** 解析后的绝对路径。 */
	path: string;
	/** 发送时显示的文件名。 */
	name: string;
	size: number;
	kind: AttachmentKind;
	/** 非图片文件上传时需要。 */
	fileType: FeishuFileType;
}

export interface AttachmentLimits {
	maxImageBytes?: number;
	maxFileBytes?: number;
}

function extensionOf(path: string): string {
	const index = path.lastIndexOf(".");
	return index === -1 ? "" : path.slice(index).toLowerCase();
}

export function attachmentKind(path: string): AttachmentKind {
	return IMAGE_EXTENSIONS.has(extensionOf(path)) ? "image" : "file";
}

export function feishuFileType(path: string): FeishuFileType {
	return FILE_TYPE_BY_EXTENSION[extensionOf(path)] ?? "stream";
}

/**
 * 校验并解析一个即将发送的附件。不存在、目录、空文件、超限都会抛出可读错误。
 */
export function inspectAttachment(
	inputPath: string,
	cwd = process.cwd(),
	nameOverride?: string,
	limits: AttachmentLimits = {},
): AttachmentInfo {
	const expanded = inputPath.startsWith("~") ? inputPath.replace(/^~/, homedir()) : inputPath;
	const path = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);

	if (!existsSync(path)) {
		throw new Error(`文件不存在：${path}`);
	}
	const stats = statSync(path);
	if (!stats.isFile()) {
		throw new Error(`不是文件：${path}`);
	}
	if (stats.size === 0) {
		throw new Error(`不能发送空文件：${path}`);
	}

	const kind = attachmentKind(path);
	const maxImageBytes = limits.maxImageBytes ?? IMAGE_MAX_BYTES;
	const maxFileBytes = limits.maxFileBytes ?? FILE_MAX_BYTES;
	const limit = kind === "image" ? maxImageBytes : maxFileBytes;
	if (stats.size > limit) {
		const mb = (limit / 1024 / 1024).toFixed(0);
		throw new Error(`${kind === "image" ? "图片" : "文件"}超过飞书上限（${mb}MB）：${path}`);
	}

	return {
		path,
		name: nameOverride?.trim() || basename(path),
		size: stats.size,
		kind,
		fileType: feishuFileType(path),
	};
}
