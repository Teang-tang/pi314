/**
 * 统一错误文案提取。
 *
 * 仓库里散落着 100+ 处 `err instanceof Error ? err.message : String(err)`，
 * 写法一致但各自复制，容易在某个分支漏掉非 Error 的取值。这里提供唯一实现。
 */
export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
