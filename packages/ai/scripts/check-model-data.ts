#!/usr/bin/env node

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateGeneratedModelData } from "./model-data.ts";
import { errorMessage } from "../src/utils/error.ts";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

try {
	validateGeneratedModelData(packageRoot);
	console.log("Generated model data is valid.");
} catch (error) {
	console.error(errorMessage(error));
	console.error("\nModel data is missing or stale. Run `npm run hydrate:model-data` from the repository root.");
	process.exitCode = 1;
}
