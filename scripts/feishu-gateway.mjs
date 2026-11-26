// Runs the Feishu gateway from source (`npm run dev:feishu`).
// Loads .env from the project root, then starts the gateway entry with the
// same tsconfig path aliases the TUI uses.
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

try {
	process.loadEnvFile(`${root}/.env`);
} catch {
	// No .env file: config validation reports missing variables.
}

const resolver = pathToFileURL(`${root}/packages/coding-agent/src/experimental/source-resolver.ts`).href;
const entry = `${root}/packages/coding-agent/src/gateway/feishu/main.ts`;

const child = spawn(process.execPath, ["--import", resolver, entry, ...process.argv.slice(2)], {
	cwd: root,
	stdio: "inherit",
	env: process.env,
});

child.on("exit", (code, signal) => {
	process.exit(code ?? (signal ? 1 : 0));
});
