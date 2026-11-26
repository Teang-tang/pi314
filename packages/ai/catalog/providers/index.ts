// Every built-in provider catalog. Add new providers here.

import type { ProviderDefinition } from "../define.ts";
import amazonBedrock from "./amazon-bedrock.ts";
import anthropic from "./anthropic.ts";
import azure from "./azure.ts";
import deepseek from "./deepseek.ts";
import google from "./google.ts";
import googleVertex from "./google-vertex.ts";
import groq from "./groq.ts";
import meta from "./meta.ts";
import mistral from "./mistral.ts";
import openai from "./openai.ts";
import openaiCodex from "./openai-codex.ts";
import openrouter from "./openrouter.ts";
import together from "./together.ts";
import xai from "./xai.ts";

export const PROVIDERS: readonly ProviderDefinition[] = [
	amazonBedrock,
	anthropic,
	azure,
	deepseek,
	googleVertex,
	google,
	groq,
	meta,
	mistral,
	openaiCodex,
	openai,
	openrouter,
	together,
	xai,
];
