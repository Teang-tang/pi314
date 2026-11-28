import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { CHAT_UI_HTML } from "../src/server/ui.ts";

const script = /<script>([\s\S]*)<\/script>/.exec(CHAT_UI_HTML)?.[1] ?? "";

class El {
	className = "";
	textContent = "";
	style: Record<string, string> = {};
	children: El[] = [];
	value = "";
	disabled = false;
	onclick: (() => void) | undefined;
	scrollHeight = 0;

	appendChild(child: El): El {
		this.children.push(child);
		return child;
	}

	querySelector(selector: string): El | null {
		const cls = selector.startsWith(".") ? selector.slice(1) : "";
		const walk = (nodes: El[]): El | null => {
			for (const node of nodes) {
				if (cls && node.className.split(/\s+/).includes(cls)) return node;
				const found = walk(node.children);
				if (found) return found;
			}
			return null;
		};
		return walk(this.children);
	}

	addEventListener(): void {}
	focus(): void {}
}

function tick(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 10));
}

function streamResponse(chunks: string[]) {
	let index = 0;
	const encoder = new TextEncoder();
	return {
		ok: true,
		status: 200,
		body: {
			getReader: () => ({
				read: async () =>
					index < chunks.length ? { done: false, value: encoder.encode(chunks[index++]) } : { done: true },
			}),
		},
		text: async () => "",
	};
}

describe("聊天页运行时", () => {
	it("收到 delta 时不再抛 textContent 错误，文本正确拼接", async () => {
		const ids = new Map<string, El>();
		const getById = (id: string): El => {
			let element = ids.get(id);
			if (!element) {
				element = new El();
				ids.set(id, element);
			}
			return element;
		};

		const sandbox = {
			document: {
				getElementById: getById,
				createElement: () => new El(),
				body: new El(),
			},
			window: { scrollTo: () => {} },
			localStorage: { getItem: () => null, setItem: () => {} },
			fetch: async (url: string) => {
				if (url === "/v1/sessions") {
					return { ok: true, status: 200, json: async () => ({ id: "s1", model: "demo" }) };
				}
				return streamResponse([
					'event: delta\ndata: {"text":"你"}\n\n',
					'event: delta\ndata: {"text":"好"}\n\n',
					'event: done\ndata: {"tokens":15,"cost":0.001}\n\n',
				]);
			},
			TextDecoder,
			setTimeout,
			console,
		};

		vm.runInNewContext(script, sandbox);
		await tick(); // 等 newSession() 完成

		const input = getById("input");
		input.value = "你好";
		const sendButton = getById("sendBtn");
		expect(sendButton.onclick).toBeTypeOf("function");
		sendButton.onclick?.();
		await tick();
		await tick();

		const log = getById("log");
		const assistant = log.children.find((child) => child.className === "msg agent");
		expect(assistant?.querySelector(".bubble")?.textContent).toBe("你好");
		const errors = log.children
			.filter((child) => child.className === "msg sys")
			.map((child) => child.querySelector(".bubble")?.textContent ?? "");
		expect(errors.join("\n")).not.toContain("Cannot read properties");
	});
});
