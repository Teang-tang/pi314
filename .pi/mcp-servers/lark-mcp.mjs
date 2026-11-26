// Launches the Lark MCP server with credentials from the environment, so the
// project's mcp.json never holds the app secret. Extra args are passed through.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const appId = process.env.FEISHU_APP_ID;
const appSecret = process.env.FEISHU_APP_SECRET;
if (!appId || !appSecret) {
	console.error("lark-mcp: FEISHU_APP_ID / FEISHU_APP_SECRET missing");
	process.exit(1);
}

const cli = fileURLToPath(new URL("./node_modules/@larksuiteoapi/lark-mcp/dist/cli.js", import.meta.url));
const child = spawn(process.execPath, [cli, "mcp", "-a", appId, "-s", appSecret, ...process.argv.slice(2)], {
	stdio: "inherit",
});

child.on("exit", (code, signal) => {
	process.exit(code ?? (signal ? 1 : 0));
});
