/** 解析 `provider/model` 或裸模型 id，供 print / serve / eval 共用。 */

import type { Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "../core/model-runtime.ts";

export function resolveModelSpec(runtime: ModelRuntime, spec: string): Model<any> | undefined {
	const slash = spec.indexOf("/");
	if (slash > 0 && slash < spec.length - 1) {
		return runtime.getModel(spec.slice(0, slash), spec.slice(slash + 1));
	}
	return runtime.getModels().find((model) => model.id === spec || model.name === spec);
}

/** 列出可用模型，用于错误提示。 */
export function listAvailableModels(runtime: ModelRuntime, limit = 12): string {
	return runtime
		.getModels()
		.slice(0, limit)
		.map((model) => `${model.provider}/${model.id}`)
		.join(", ");
}
