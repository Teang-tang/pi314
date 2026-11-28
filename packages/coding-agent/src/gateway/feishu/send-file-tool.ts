/**
 * send_file：把本机文件作为附件发到当前飞书会话。
 *
 * 只在网关会话里注册（customTools），并绑定 chatId；工具本身不做网络请求，
 * 由适配层传入的 sendFile 负责上传与发送，便于测试与替换。
 * 默认需要飞书里回复“确认”（见 config 的 confirmTools），避免被注入后偷偷外发文件。
 */

import { Type } from "typebox";
import type { ToolDefinition } from "../../core/extensions/types.ts";
import { type AttachmentInfo, inspectAttachment } from "./attachments.ts";

export type SendFileHandler = (chatId: string, attachment: AttachmentInfo) => Promise<void>;

export interface SendFileToolOptions {
	cwd: string;
	chatId: string;
	sendFile: SendFileHandler;
}

const sendFileSchema = Type.Object({
	path: Type.String({
		description: "要发送的文件路径。支持绝对路径、相对项目根目录、以及 ~ 开头的主目录。",
	}),
	name: Type.Optional(Type.String({ description: "发送时显示的文件名；缺省用原文件名。" })),
});

export function createSendFileToolDefinition(
	options: SendFileToolOptions,
): ToolDefinition<typeof sendFileSchema, AttachmentInfo> {
	return {
		name: "send_file",
		label: "Send file",
		description:
			"把本机文件作为附件发到当前飞书会话。图片（png/jpg/jpeg/gif/webp/bmp）以图片消息发送，其余以文件消息发送。上限：图片 10MB、其它 30MB。只在用户明确要求发送文件时使用；不要主动发送用户没提到的文件。",
		parameters: sendFileSchema,
		execute: async (_toolCallId, params) => {
			const attachment = inspectAttachment(params.path, options.cwd, params.name);
			await options.sendFile(options.chatId, attachment);
			const mb = (attachment.size / 1024 / 1024).toFixed(2);
			return {
				content: [
					{
						type: "text",
						text: `已发送${attachment.kind === "image" ? "图片" : "文件"}：${attachment.name}（${mb}MB）`,
					},
				],
				details: attachment,
			};
		},
	};
}
