/**
 * 视觉扩展：把 describe_image 作为内置能力注册，任何入口都能用。
 * 没有配置视觉密钥时工具仍在，但调用会返回明确的配置提示。
 */

import type { ExtensionFactory } from "../../core/extensions/types.ts";
import { createVisionToolDefinition } from "./tool.ts";

export function createVisionExtension(): ExtensionFactory {
	return (pi) => {
		pi.registerTool(createVisionToolDefinition({}));
	};
}

export default createVisionExtension();
