/**
 * Single-instance lock for the Feishu gateway. Two processes would both hold a
 * long connection to the same app and could answer the same message twice.
 *
 * PID 读写与探活逻辑与 `utils/pid-lock.ts` 共用；这里保留“任何异常都视为拿不到锁”
 * 的网关语义，避免锁文件不可写时把整个网关进程打挂。
 */

import { acquirePidLock, type PidLock } from "../../utils/pid-lock.ts";

export type GatewayLock = PidLock;

/** Take the lock, or return undefined when another live process holds it. */
export function acquireGatewayLock(file: string): GatewayLock | undefined {
	try {
		return acquirePidLock(file);
	} catch {
		return undefined;
	}
}
