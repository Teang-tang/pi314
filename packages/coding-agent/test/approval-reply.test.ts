import { describe, expect, it } from "vitest";
import { parseApprovalReply } from "../src/gateway/feishu/approval-reply.ts";

describe("parseApprovalReply", () => {
	it("recognizes confirm words", () => {
		expect(parseApprovalReply("确认")).toEqual({ kind: "confirm" });
		expect(parseApprovalReply("同意")).toEqual({ kind: "confirm" });
		expect(parseApprovalReply("ok")).toEqual({ kind: "confirm" });
		expect(parseApprovalReply("确认执行")).toEqual({ kind: "confirm" });
	});

	it("recognizes deny words", () => {
		expect(parseApprovalReply("取消")).toEqual({ kind: "deny" });
		expect(parseApprovalReply("no")).toEqual({ kind: "deny" });
		expect(parseApprovalReply("拒绝")).toEqual({ kind: "deny" });
	});

	it("recognizes allow-one", () => {
		expect(parseApprovalReply("本次运行允许")).toEqual({ kind: "allow-one" });
		expect(parseApprovalReply("本会话允许")).toEqual({ kind: "allow-one" });
	});

	it("recognizes allow-all", () => {
		expect(parseApprovalReply("本次运行允许全部")).toEqual({ kind: "allow-all" });
		expect(parseApprovalReply("本会话全部允许")).toEqual({ kind: "allow-all" });
	});

	it("returns none for anything else", () => {
		expect(parseApprovalReply("帮我查一下天气")).toEqual({ kind: "none" });
		expect(parseApprovalReply("")).toEqual({ kind: "none" });
	});
});
