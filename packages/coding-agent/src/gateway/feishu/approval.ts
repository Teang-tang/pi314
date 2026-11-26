/**
 * Pending tool approvals per Feishu chat. One approval per chat at a time;
 * a new request denies the previous one, and a timeout denies by default.
 */

interface PendingApproval {
	toolName: string;
	resolve: (approved: boolean) => void;
	timer: NodeJS.Timeout;
}

export class ApprovalRegistry {
	private readonly timeoutMs: number;
	private readonly pending = new Map<string, PendingApproval>();

	constructor(timeoutMs: number) {
		this.timeoutMs = timeoutMs;
	}

	/** Whether the chat is waiting for a decision reply. */
	has(chatId: string): boolean {
		return this.pending.has(chatId);
	}

	/** Tool the chat is currently asked about, if any. */
	pendingTool(chatId: string): string | undefined {
		return this.pending.get(chatId)?.toolName;
	}

	/** Settle the pending approval. Returns false when there was none. */
	settle(chatId: string, approved: boolean): boolean {
		const pending = this.pending.get(chatId);
		if (!pending) return false;
		clearTimeout(pending.timer);
		this.pending.delete(chatId);
		pending.resolve(approved);
		return true;
	}

	/** Wait for the user's decision. Resolves false on timeout or replacement. */
	request(chatId: string, toolName: string): Promise<boolean> {
		this.settle(chatId, false);
		return new Promise((resolve) => {
			const timer = setTimeout(() => this.settle(chatId, false), this.timeoutMs);
			timer.unref();
			this.pending.set(chatId, { toolName, resolve, timer });
		});
	}

	/** Deny everything pending, for shutdown. */
	clearAll(): void {
		for (const chatId of [...this.pending.keys()]) this.settle(chatId, false);
	}
}
