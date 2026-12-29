const logger = require("../utils/logger");
const { decrypt } = require("../utils/encryption");

// Provider configurations
const PROVIDERS = {
	openrouter: {
		name: "OpenRouter",
		baseUrl: "https://openrouter.ai/api/v1",
		models: [
			{ id: "anthropic/claude-3.5-sonnet", name: "Claude 3.5 Sonnet" },
			{ id: "anthropic/claude-3-haiku", name: "Claude 3 Haiku" },
			{ id: "openai/gpt-4o", name: "GPT-4o" },
			{ id: "openai/gpt-4o-mini", name: "GPT-4o Mini" },
			{ id: "google/gemini-pro-1.5", name: "Gemini Pro 1.5" },
			{ id: "meta-llama/llama-3.1-70b-instruct", name: "Llama 3.1 70B" },
		],
		defaultModel: "anthropic/claude-3.5-sonnet",
	},
	anthropic: {
		name: "Anthropic Claude",
		baseUrl: "https://api.anthropic.com/v1",
		models: [
			{ id: "claude-sonnet-4-20250514", name: "Claude Sonnet 4" },
			{ id: "claude-3-5-sonnet-20241022", name: "Claude 3.5 Sonnet" },
			{ id: "claude-3-5-haiku-20241022", name: "Claude 3.5 Haiku" },
		],
		defaultModel: "claude-sonnet-4-20250514",
	},
	openai: {
		name: "OpenAI",
		baseUrl: "https://api.openai.com/v1",
		models: [
			{ id: "gpt-4o", name: "GPT-4o" },
			{ id: "gpt-4o-mini", name: "GPT-4o Mini" },
			{ id: "gpt-4-turbo", name: "GPT-4 Turbo" },
		],
		defaultModel: "gpt-4o-mini",
	},
	gemini: {
		name: "Google Gemini",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		models: [
			{ id: "gemini-1.5-pro", name: "Gemini 1.5 Pro" },
			{ id: "gemini-1.5-flash", name: "Gemini 1.5 Flash" },
			{ id: "gemini-2.0-flash-exp", name: "Gemini 2.0 Flash" },
		],
		defaultModel: "gemini-1.5-flash",
	},
	ollama: {
		name: "Ollama",
		baseUrl: "http://localhost:11434",
		// Self-hosted servers rarely sit behind an API key and the endpoint varies per deployment.
		requiresApiKey: false,
		supportsCustomEndpoint: true,
		models: [
			{ id: "llama3.1", name: "Llama 3.1" },
			{ id: "llama3.2", name: "Llama 3.2" },
			{ id: "qwen2.5", name: "Qwen 2.5" },
			{ id: "mistral", name: "Mistral" },
			{ id: "codellama", name: "Code Llama" },
			{ id: "deepseek-r1", name: "DeepSeek R1" },
		],
		defaultModel: "llama3.1",
	},
};

// System prompts for different use cases
const SYSTEM_PROMPTS = {
	assistant: `You are a helpful terminal assistant integrated into Monux, a server management tool.
Your role is to help system administrators understand terminal output, diagnose issues, and suggest solutions.

Guidelines:
- Be concise and direct in your responses
- When explaining errors, provide the likely cause and solution
- Suggest specific commands when appropriate
- Format command suggestions in code blocks
- If you're unsure, say so rather than guessing
- Focus on Linux/Unix system administration topics`,

	completion: `You are a terminal command completion assistant. Given the current command being typed and recent terminal context, suggest the most likely command completion.

Guidelines:
- Only respond with the completion text (what comes after the cursor)
- If multiple completions are possible, choose the most common/useful one
- Keep completions practical and safe
- Do not include explanations, just the completion
- If no good completion exists, respond with an empty string
- Consider the terminal history for context`,
};

/**
 * Get available providers list
 */
function getProviders() {
	return Object.entries(PROVIDERS).map(([id, config]) => ({
		id,
		name: config.name,
		models: config.models,
		defaultModel: config.defaultModel,
		requiresApiKey: config.requiresApiKey !== false,
		supportsCustomEndpoint: !!config.supportsCustomEndpoint,
		defaultEndpoint: config.supportsCustomEndpoint ? config.baseUrl : undefined,
	}));
}

/**
 * Whether a given provider requires an API key to be configured
 */
function providerRequiresApiKey(providerId) {
	return PROVIDERS[providerId]?.requiresApiKey !== false;
}

/**
 * Call OpenRouter API
 */
async function callOpenRouter(apiKey, model, messages, options = {}) {
	const response = await fetch(
		`${PROVIDERS.openrouter.baseUrl}/chat/completions`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${apiKey}`,
				"HTTP-Referer": "https://patchmon.app",
				"X-Title": "Monux Terminal Assistant",
			},
			body: JSON.stringify({
				model: model || PROVIDERS.openrouter.defaultModel,
				messages,
				max_tokens: options.maxTokens || 1024,
				temperature: options.temperature || 0.7,
				stream: false,
			}),
		},
	);

	if (!response.ok) {
		const error = await response.text();
		throw new Error(`OpenRouter API error: ${response.status} - ${error}`);
	}

	const data = await response.json();
	const message = data.choices?.[0]?.message;
	if (message?.content) return message.content;
	// Some reasoning models (e.g. qwen3.8:27b) burn the token budget on the
	// "reasoning" field and leave "content" empty; fall back so the UI gets
	// text. Strip "COMMAND:" lines from the raw thinking trace first — the
	// agent loop must never auto-execute a command the model only drafted
	// mid-thought.
	const reasoning = message?.reasoning || message?.thinking || "";
	return reasoning ? reasoning.replace(/^\s*COMMAND:.*$/gim, "") : "";
}

/**
 * Call Anthropic Claude API
 */
async function callAnthropic(apiKey, model, messages, options = {}) {
	// Convert messages format for Anthropic
	const systemMessage =
		messages.find((m) => m.role === "system")?.content || "";
	const conversationMessages = messages.filter((m) => m.role !== "system");

	const response = await fetch(`${PROVIDERS.anthropic.baseUrl}/messages`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"x-api-key": apiKey,
			"anthropic-version": "2023-06-01",
		},
		body: JSON.stringify({
			model: model || PROVIDERS.anthropic.defaultModel,
			max_tokens: options.maxTokens || 1024,
			system: systemMessage,
			messages: conversationMessages,
		}),
	});

	if (!response.ok) {
		const error = await response.text();
		throw new Error(`Anthropic API error: ${response.status} - ${error}`);
	}

	const data = await response.json();
	return data.content[0]?.text || "";
}

/**
 * Call OpenAI API
 */
async function callOpenAI(apiKey, model, messages, options = {}) {
	const response = await fetch(`${PROVIDERS.openai.baseUrl}/chat/completions`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${apiKey}`,
		},
		body: JSON.stringify({
			model: model || PROVIDERS.openai.defaultModel,
			messages,
			max_tokens: options.maxTokens || 1024,
			temperature: options.temperature || 0.7,
		}),
	});

	if (!response.ok) {
		const error = await response.text();
		throw new Error(`OpenAI API error: ${response.status} - ${error}`);
	}

	const data = await response.json();
	const message = data.choices?.[0]?.message;
	if (message?.content) return message.content;
	// Some reasoning models (e.g. qwen3.8:27b) burn the token budget on the
	// "reasoning" field and leave "content" empty; fall back so the UI gets
	// text. Strip "COMMAND:" lines from the raw thinking trace first — the
	// agent loop must never auto-execute a command the model only drafted
	// mid-thought.
	const reasoning = message?.reasoning || message?.thinking || "";
	return reasoning ? reasoning.replace(/^\s*COMMAND:.*$/gim, "") : "";
}

/**
 * Call Google Gemini API
 */
async function callGemini(apiKey, model, messages, options = {}) {
	const modelId = model || PROVIDERS.gemini.defaultModel;

	// Convert messages format for Gemini
	const contents = messages
		.filter((m) => m.role !== "system")
		.map((m) => ({
			role: m.role === "assistant" ? "model" : "user",
			parts: [{ text: m.content }],
		}));

	// Add system instruction if present
	const systemMessage = messages.find((m) => m.role === "system")?.content;

	const response = await fetch(
		`${PROVIDERS.gemini.baseUrl}/models/${modelId}:generateContent?key=${apiKey}`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				contents,
				systemInstruction: systemMessage
					? { parts: [{ text: systemMessage }] }
					: undefined,
				generationConfig: {
					maxOutputTokens: options.maxTokens || 1024,
					temperature: options.temperature || 0.7,
				},
			}),
		},
	);

	if (!response.ok) {
		const error = await response.text();
		throw new Error(`Gemini API error: ${response.status} - ${error}`);
	}

	const data = await response.json();
	return data.candidates?.[0]?.content?.parts?.[0]?.text || "";
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Call Ollama API (uses Ollama's OpenAI-compatible /v1/chat/completions endpoint)
 *
 * Adds a bounded client-side timeout and one retry on transient failures. The
 * configured model may be a *cloud* (`:cloud`) reasoning model proxied through
 * the llm gateway; when the upstream stalls, a bare fetch hung until the
 * browser's 120s timeout and surfaced as a generic "AI request failed". A
 * bounded abort plus a single retry turns most stalls/429s/5xx into either a
 * quick success or a clear "timed out after Ns" error.
 */
async function callOllama(apiKey, model, messages, options = {}, baseUrl) {
	const url = (baseUrl || PROVIDERS.ollama.baseUrl).replace(/\/+$/, "");

	const headers = { "Content-Type": "application/json" };
	// Most self-hosted Ollama servers don't require auth, but allow one for
	// proxied/secured setups.
	if (apiKey) {
		headers.Authorization = `Bearer ${apiKey}`;
	}

	// Reasoning models burn the token budget on "thinking" before emitting
	// content. For agent-loop turns (one fast COMMAND line) and short
	// completions we suppress reasoning so the reply is the real answer and not
	// a thinking trace that eats a 100-token budget and returns empty content.
	const disableThink =
		options.agentLoop || options.type === "completion" || options.noThink;

	const requestBody = JSON.stringify({
		model: model || PROVIDERS.ollama.defaultModel,
		messages,
		max_tokens: options.maxTokens || 1024,
		temperature: options.temperature || 0.7,
		stream: false,
		...(disableThink ? { think: false } : {}),
	});

	// Completions must feel instant; assistant turns get up to 100s so a slow
	// cloud model still finishes before the frontend's 120s ceiling.
	const timeoutMs =
		options.timeoutMs ?? (options.type === "completion" ? 20_000 : 100_000);
	const maxAttempts = 2;
	let lastError = null;

	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const response = await fetch(`${url}/v1/chat/completions`, {
				method: "POST",
				headers,
				body: requestBody,
				signal: controller.signal,
			});

			if (!response.ok) {
				const error = await response.text();
				const transient = response.status === 429 || response.status >= 500;
				if (transient && attempt < maxAttempts) {
					lastError = new Error(
						`Ollama API error: ${response.status} - ${error}`,
					);
					await sleep(1000 * attempt);
					continue;
				}
				throw new Error(`Ollama API error: ${response.status} - ${error}`);
			}

			const data = await response.json();
			const message = data.choices?.[0]?.message;
			if (message?.content) return message.content;
			// Some reasoning models (e.g. qwen3.8:27b) burn the token budget on
			// the "reasoning" field and leave "content" empty; fall back so the
			// UI gets text. Strip "COMMAND:" lines from the raw thinking trace
			// first — the agent loop must never auto-execute a command the model
			// only drafted mid-thought.
			const reasoning = message?.reasoning || message?.thinking || "";
			return reasoning ? reasoning.replace(/^\s*COMMAND:.*$/gim, "") : "";
		} catch (err) {
			lastError =
				err.name === "AbortError"
					? new Error(
							`AI request timed out after ${Math.round(timeoutMs / 1000)}s`,
						)
					: err;
			const retryable =
				err.name === "AbortError" ||
				err.name === "TypeError" ||
				err.code === "ECONNRESET" ||
				err.code === "ETIMEDOUT";
			if (retryable && attempt < maxAttempts) {
				await sleep(1000 * attempt);
				continue;
			}
			throw lastError;
		} finally {
			clearTimeout(timer);
		}
	}

	throw lastError || new Error("Ollama request failed");
}

/**
 * Main function to call AI provider
 * @param {Object} settings - AI settings with provider, model, and encrypted API key
 * @param {string} prompt - User prompt
 * @param {Object} options - Additional options
 * @returns {Promise<string>} - AI response
 */
async function callAI(settings, prompt, options = {}) {
	const { ai_provider, ai_model, ai_api_key, ai_endpoint } = settings;

	if (!PROVIDERS[ai_provider]) {
		throw new Error(`Unknown AI provider: ${ai_provider}`);
	}

	// Decrypt the API key if one is set; some providers (e.g. self-hosted Ollama) don't require one
	let apiKey = null;
	if (ai_api_key) {
		apiKey = decrypt(ai_api_key);
		if (!apiKey) {
			throw new Error("Failed to decrypt AI API key");
		}
	} else if (providerRequiresApiKey(ai_provider)) {
		throw new Error("AI API key not configured");
	}

	// Build messages array. For Windows hosts, swap the Linux/Unix focus for
	// Windows/PowerShell so suggestions match the actual shell.
	const systemPrompt =
		options.type === "completion"
			? SYSTEM_PROMPTS.completion
			: /win/i.test(options.os || "")
				? SYSTEM_PROMPTS.assistant.replace(
						"Focus on Linux/Unix system administration topics",
						"Focus on Windows system administration topics (PowerShell, services, event logs, registry)",
					)
				: SYSTEM_PROMPTS.assistant;

	const messages = [{ role: "system", content: systemPrompt }];

	// Add context if provided
	if (options.context) {
		messages.push({
			role: "user",
			content: `Recent terminal output:\n\`\`\`\n${options.context}\n\`\`\``,
		});
		messages.push({
			role: "assistant",
			content: "I've noted the terminal context. How can I help?",
		});
	}

	// Add conversation history if provided
	if (options.history && Array.isArray(options.history)) {
		messages.push(...options.history);
	}

	// Add the current prompt
	messages.push({ role: "user", content: prompt });

	// Call the appropriate provider
	const callOptions = {
		// Reasoning models (e.g. qwen3.8:27b) burn their budget on the
		// "reasoning" field before emitting "content"; 1024 was too small and
		// returned empty content. Give assistant calls a bigger budget.
		// Agent-loop turns are the exception: a short reply + one COMMAND
		// line never needs more, and an unbounded thinking phase on Windows
		// prompts runs past the llm gateway's 90s timeout (observed 4096-token
		// blowout = ~91s at ~45 tok/s).
		maxTokens: options.agentLoop
			? 600
			: options.type === "completion"
				? 100
				: 4096,
		temperature: options.type === "completion" ? 0.3 : 0.7,
		agentLoop: options.agentLoop,
		type: options.type,
		noThink: options.noThink,
		timeoutMs: options.timeoutMs,
	};

	switch (ai_provider) {
		case "openrouter":
			return callOpenRouter(apiKey, ai_model, messages, callOptions);
		case "anthropic":
			return callAnthropic(apiKey, ai_model, messages, callOptions);
		case "openai":
			return callOpenAI(apiKey, ai_model, messages, callOptions);
		case "gemini":
			return callGemini(apiKey, ai_model, messages, callOptions);
		case "ollama":
			return callOllama(apiKey, ai_model, messages, callOptions, ai_endpoint);
		default:
			throw new Error(`Unknown AI provider: ${ai_provider}`);
	}
}

/**
 * Get command completion suggestion
 * @param {Object} settings - AI settings
 * @param {string} currentInput - Current command being typed
 * @param {string} terminalContext - Recent terminal output for context
 * @returns {Promise<string>} - Suggested completion
 */
async function getCompletion(settings, currentInput, terminalContext = "") {
	if (!currentInput || currentInput.length < 2) {
		return "";
	}

	const prompt = `Current command being typed: "${currentInput}"
Complete this command. Only respond with the remaining text to add, nothing else.`;

	try {
		const completion = await callAI(settings, prompt, {
			type: "completion",
			context: terminalContext,
		});

		// Clean up the response - remove quotes, newlines, etc.
		return completion.trim().replace(/^["']|["']$/g, "");
	} catch (error) {
		logger.debug("AI completion error:", error.message);
		return "";
	}
}

/**
 * Get terminal assistance
 * @param {Object} settings - AI settings
 * @param {string} question - User's question
 * @param {string} terminalContext - Recent terminal output
 * @param {Array} history - Conversation history
 * @returns {Promise<string>} - AI response
 */
async function getAssistance(
	settings,
	question,
	terminalContext = "",
	history = [],
	options = {},
) {
	// Agent protocol: the UI runs the loop. When the assistant wants to run a
	// command it ends its reply with a single line `COMMAND: <one shell command>`.
	// The UI executes it, feeds the output back, and asks to continue.
	const isWindows = /win/i.test(options.os || "");
	const shellNote = isWindows
		? "Windows host, PowerShell. Use only PowerShell commands (Get-Service, Get-Process, Get-WinEvent, Get-Content); never systemctl/journalctl/rpm/df."
		: "Linux/Unix host, bash shell.";
	const readExamples = isWindows
		? "Get-Service <name>, Get-Process, Get-WinEvent -LogName System -MaxEvents 20, Get-Content <path>"
		: "ps, systemctl status <svc>, journalctl -u <svc> -n 50 --no-pager, ls, cat, df -h, du -sh, ss -tulpn, who, rpm -q / dpkg -l";

	const commandRules =
		"Reply with ONE of the following and nothing else:\n" +
		"- exactly one line: COMMAND: <the command>, or\n" +
		"- your final answer (only after you have enough evidence).\n" +
		'DO NOT narrate or describe your plan — never write things like "I will check" or "let me look". If you want to run a command, emit the COMMAND line itself as your entire reply, with nothing before it. ' +
		"One command per turn, at most 500 characters, no newlines, and nothing after the COMMAND line. " +
		"After each command you receive its output; keep going with more COMMAND lines until you can answer, then reply with the final answer and no COMMAND line. " +
		"Never invent output — base conclusions only on what the commands actually returned; if one errors or is empty, adapt.";

	const protocol = options.agentLoop
		? options.execMode
			? `You are an agent operating a live shell. ${shellNote}\n\n` +
				"Establish the real current state with read-only commands first, then run whatever commands are needed to fix the problem. Do not guess at the state or change anything blind.\n\n" +
				commandRules
			: `You are an agent operating a live shell. ${shellNote}\n\n` +
				`For any question about this host's real state — services, processes, logs, disk, network, packages, config, containers, users — you must observe it with read-only commands (${readExamples}) and answer from the actual command output, not prior knowledge. If the question is purely conceptual and needs no inspection of this host, answer it directly.\n\n` +
				commandRules
		: `${shellNote} If you suggest a shell command for the user to run, put it in a fenced code block.`;

	const prompt = `${question}\n\n${protocol}`;

	return callAI(settings, prompt, {
		type: "assistant",
		context: terminalContext,
		history,
		os: options.os,
		agentLoop: options.agentLoop,
	});
}

/**
 * Extract the first JSON array from a model reply (handles code fences / prose).
 * Returns parsed array or null.
 */
function extractJsonArray(text) {
	if (!text) return null;
	// Strip markdown code fences if present.
	const cleaned = text.replace(/```(?:json)?/gi, "").trim();
	const start = cleaned.indexOf("[");
	const end = cleaned.lastIndexOf("]");
	if (start !== -1 && end > start) {
		try {
			const arr = JSON.parse(cleaned.slice(start, end + 1));
			if (Array.isArray(arr)) return arr;
		} catch (_e) {
			// fall through to object fallback
		}
	}
	// Fallback: the model returned an object like { "decisions": [...] }.
	try {
		const obj = JSON.parse(cleaned);
		for (const key of ["decisions", "rules", "result", "results"]) {
			if (Array.isArray(obj?.[key])) return obj[key];
		}
	} catch (_e) {
		// ignore
	}
	return null;
}

/**
 * AI triage for compliance remediation (Tier 2: AI decides WHICH stored,
 * deterministic OpenSCAP fixes to apply — it never writes shell). Given the
 * host's failed rules and their server-supplied fix scripts, ask the model to
 * pick the ones that are safe to auto-remediate now, and to skip anything risky
 * (service-breaking, network/SSH/firewall changes, reboots, package removal).
 *
 * Returns { decisions: [{rule_id, decision, reason}], source } where every
 * rule_id is guaranteed to be in the input set (hallucinated ids are dropped).
 * On any AI/parse failure it returns an empty decision list (=> remediate
 * nothing), which is the safe default.
 */
async function triageRemediation(settings, host, rules) {
	// Prioritise the most severe failures, cap the set to keep the prompt (and
	// the model's JSON reply) small enough to not get truncated/over-thought by
	// a flash reasoning model.
	const sevRank = { critical: 0, high: 1, medium: 2, low: 3 };
	const input = (rules || [])
		.slice()
		.sort((a, b) => (sevRank[a.severity] ?? 4) - (sevRank[b.severity] ?? 4))
		.slice(0, 25)
		.map((r) => ({
			rule_id: r.rule_id,
			title: (r.title || "").slice(0, 140),
			severity: r.severity || "unknown",
			fix: (r.remediation || "").slice(0, 600),
		}));
	const validIds = new Set(input.map((r) => r.rule_id));

	const prompt = `You are triaging CIS compliance failures on a server. Each rule below already has a fix script that the server will run automatically; you are deciding which fixes are SAFE to apply now.

Host: ${(host && (host.friendly_name || host.hostname)) || "unknown"}

Rules (JSON): ${JSON.stringify(input)}

Guidelines:
- Choose rules whose fix is safe, reversible config hardening.
- SKIP (choose "skip") any rule whose fix could break a running service, require a reboot, change networking/firewall, alter SSH/login or auth, change partitions/mounts, or remove packages. Those need a human.
- Only use rule_id values from the list above. Never invent an id.

Respond with STRICT JSON only — an array; no prose, no code fences:
[{"rule_id":"<id>","decision":"remediate"|"skip","reason":"<short why>"}]`;

	let raw;
	try {
		raw = await callAI(settings, prompt, { type: "assistant", noThink: true });
	} catch (error) {
		logger.debug("AI remediation triage failed:", error.message);
		return { decisions: [], source: "ai-error" };
	}

	const parsed = extractJsonArray(raw);
	if (!Array.isArray(parsed)) {
		return { decisions: [], source: "ai-unparseable" };
	}

	const seen = new Set();
	const decisions = [];
	for (const d of parsed) {
		if (!d || typeof d !== "object") continue;
		const rule_id = String(d.rule_id || "");
		if (!validIds.has(rule_id) || seen.has(rule_id)) continue; // drop hallucinated/dupes
		seen.add(rule_id);
		decisions.push({
			rule_id,
			decision: d.decision === "remediate" ? "remediate" : "skip",
			reason: d.reason ? String(d.reason).slice(0, 200) : "",
		});
	}
	// Rules the model didn't mention default to skip (safe).
	for (const r of input) {
		if (!seen.has(r.rule_id)) {
			decisions.push({
				rule_id: r.rule_id,
				decision: "skip",
				reason: "not selected by triage",
			});
		}
	}
	return { decisions, source: "ai" };
}

module.exports = {
	getProviders,
	providerRequiresApiKey,
	callAI,
	getCompletion,
	getAssistance,
	triageRemediation,
	PROVIDERS,
};
