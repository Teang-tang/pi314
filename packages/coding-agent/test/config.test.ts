import { afterEach, describe, expect, it, vi } from "vitest";
import { loadFeishuGatewayConfig } from "../src/gateway/feishu/config.ts";

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("loadFeishuGatewayConfig", () => {
	it("throws when app id or secret is missing", () => {
		vi.stubEnv("FEISHU_APP_ID", "");
		vi.stubEnv("FEISHU_APP_SECRET", "");
		expect(() => loadFeishuGatewayConfig()).toThrow(/FEISHU_APP_ID/);
	});

	it("applies defaults", () => {
		vi.stubEnv("FEISHU_APP_ID", "app");
		vi.stubEnv("FEISHU_APP_SECRET", "secret");
		const config = loadFeishuGatewayConfig();
		// send_file 默认也在确认门内，防止本机文件被注入外发。
		expect(config.confirmTools).toEqual(new Set(["bash", "powershell", "send_file"]));
		expect(config.approvalTimeoutMs).toBe(120_000);
		expect(config.imageMode).toBe("auto");
		expect(config.visionApiUrl).toContain("siliconflow");
		expect(config.ocrLangs).toBe("chi_sim+eng");
		expect(config.allowedOpenIds.size).toBe(0);
	});

	it("parses the allowlist and confirm tools", () => {
		vi.stubEnv("FEISHU_APP_ID", "app");
		vi.stubEnv("FEISHU_APP_SECRET", "secret");
		vi.stubEnv("FEISHU_ALLOWED_OPEN_IDS", "ou_1, ou_2");
		vi.stubEnv("FEISHU_CONFIRM_TOOLS", "bash,write,edit");
		const config = loadFeishuGatewayConfig();
		expect([...config.allowedOpenIds]).toEqual(["ou_1", "ou_2"]);
		expect(config.confirmTools).toEqual(new Set(["bash", "write", "edit"]));
	});

	it("falls back to the default timeout for invalid values", () => {
		vi.stubEnv("FEISHU_APP_ID", "app");
		vi.stubEnv("FEISHU_APP_SECRET", "secret");
		vi.stubEnv("FEISHU_APPROVAL_TIMEOUT_MS", "not-a-number");
		expect(loadFeishuGatewayConfig().approvalTimeoutMs).toBe(120_000);
	});

	it("accepts a custom timeout", () => {
		vi.stubEnv("FEISHU_APP_ID", "app");
		vi.stubEnv("FEISHU_APP_SECRET", "secret");
		vi.stubEnv("FEISHU_APPROVAL_TIMEOUT_MS", "30000");
		expect(loadFeishuGatewayConfig().approvalTimeoutMs).toBe(30_000);
	});

	it("parses the image mode", () => {
		vi.stubEnv("FEISHU_APP_ID", "app");
		vi.stubEnv("FEISHU_APP_SECRET", "secret");
		vi.stubEnv("FEISHU_IMAGE_MODE", "vlm");
		expect(loadFeishuGatewayConfig().imageMode).toBe("vlm");
	});
});
