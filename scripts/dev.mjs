// Runs the coding agent from source (`npm run dev`): same as pi-test.sh/ps1, but
// as a plain Node wrapper so it works on every platform without a shell script.
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// Load .env from the project root so `npm run dev` inherits EMBEDDING_* etc.
try {
	process.loadEnvFile(`${root}/.env`);
} catch {
	// No .env file: fine.
}

const resolver = pathToFileURL(`${root}/packages/coding-agent/src/experimental/source-resolver.ts`).href;
const cli = `${root}/packages/coding-agent/src/cli.ts`;

const child = spawn(process.execPath, ["--import", resolver, cli, ...process.argv.slice(2)], {
	stdio: "inherit",
});

child.on("exit", (code, signal) => {
	process.exit(code ?? (signal ? 1 : 0));
});
