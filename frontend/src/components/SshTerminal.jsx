import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "xterm";
import { FitAddon } from "xterm-addon-fit";
import "xterm/css/xterm.css";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
	Bot,
	ChevronDown,
	Copy,
	Download,
	Info,
	Key,
	Loader2,
	OctagonX,
	PanelRightClose,
	PanelRightOpen,
	Play,
	Send,
	TerminalSquare,
	X,
} from "lucide-react";
// Note: Auth is handled via httpOnly cookies - no need for useAuth token
import { useAuth } from "../contexts/AuthContext";
import { useSidebar } from "../contexts/SidebarContext";
import { adminHostsAPI, aiAPI, settingsAPI } from "../utils/api";

const SshTerminal = ({ host, isOpen, onClose, embedded = false }) => {
	const { setSidebarCollapsed, sidebarCollapsed } = useSidebar();
	const { permissions } = useAuth();
	const previousSidebarStateRef = useRef(null);
	const terminalRef = useRef(null);
	const terminalInstanceRef = useRef(null);
	const fitAddonRef = useRef(null);
	const wsRef = useRef(null);
	const reconnectTimeoutRef = useRef(null);
	const idleTimeoutRef = useRef(null);
	const idleWarningTimeoutRef = useRef(null);

	const [isConnecting, setIsConnecting] = useState(false);
	const [isConnected, setIsConnected] = useState(false);
	const [error, setError] = useState(null);
	const [idleWarning, setIdleWarning] = useState(false);
	const IDLE_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes
	const IDLE_WARNING_MS = 1 * 60 * 1000; // 1 minute warning before disconnect
	const [showInstallCommands, setShowInstallCommands] = useState(false);

	// Saved SSH credentials state
	const [showSaveCredentials, setShowSaveCredentials] = useState(false);
	const [credentialMessage, setCredentialMessage] = useState(null);
	const [useSavedCredentials, setUseSavedCredentials] = useState(false);
	const autoConnectAttemptedRef = useRef(false);
	const canManageHosts = permissions?.can_manage_hosts === true;

	// Load saved SSH credentials for this host
	const { data: savedCredentials, refetch: refetchCredentials } = useQuery({
		queryKey: ["sshCredentials", host?.id],
		queryFn: () =>
			adminHostsAPI.getSshCredentials(host.id).then((res) => res.data),
		enabled: !!host?.id,
		staleTime: 30000,
	});

	const saveCredentialsMutation = useMutation({
		mutationFn: (credentials) =>
			adminHostsAPI.saveSshCredentials(host.id, credentials),
		onSuccess: () => {
			setCredentialMessage({
				type: "success",
				text: "SSH credentials saved. Terminal will auto-connect next time.",
			});
			refetchCredentials();
			setTimeout(() => setCredentialMessage(null), 5000);
		},
		onError: (err) => {
			setCredentialMessage({
				type: "error",
				text: err.response?.data?.error || "Failed to save SSH credentials.",
			});
			setTimeout(() => setCredentialMessage(null), 5000);
		},
	});

	const deleteCredentialsMutation = useMutation({
		mutationFn: () => adminHostsAPI.deleteSshCredentials(host.id),
		onSuccess: () => {
			setCredentialMessage({
				type: "success",
				text: "Saved credentials removed.",
			});
			refetchCredentials();
			setUseSavedCredentials(false);
			setTimeout(() => setCredentialMessage(null), 5000);
		},
		onError: (err) => {
			setCredentialMessage({
				type: "error",
				text: err.response?.data?.error || "Failed to remove credentials.",
			});
			setTimeout(() => setCredentialMessage(null), 5000);
		},
	});

	// AI Assistant state
	const [aiPanelOpen, setAiPanelOpen] = useState(false);
	const [aiMessages, setAiMessages] = useState([]);
	const [aiInput, setAiInput] = useState("");
	const [aiLoading, setAiLoading] = useState(false);
	const [aiExecMode, setAiExecMode] = useState(false);
	const terminalBufferRef = useRef("");
	const aiInputRef = useRef(null);
	const aiAgentStopRef = useRef(false);
	const aiChatScrollRef = useRef(null);
	const currentLineRef = useRef(""); // Track current line for AI context

	// Keep the AI chat pinned to the bottom as new messages arrive
	// biome-ignore lint/correctness/useExhaustiveDependencies: intentionally re-scroll whenever new messages arrive or loading state changes
	useEffect(() => {
		const el = aiChatScrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [aiMessages, aiLoading]);

	// Load cached username from localStorage, keyed by host ID for per-host caching
	const _getCachedUsername = () => {
		if (!host?.id) return "root";
		try {
			const cached = localStorage.getItem(`ssh_username_${host.id}`);
			return cached || "root";
		} catch {
			return "root";
		}
	};

	const [sshConfig, setSshConfig] = useState({
		username: "root", // Will be updated in useEffect when host is available
		password: "",
		privateKey: "",
		passphrase: "",
		port: 22,
		authMethod: "password", // "password" or "key"
		connectionMode: "agent", // "agent" (shell via agent WS), "direct", or "proxy"
		proxyHost: "localhost",
		proxyPort: 22,
	});

	// Load cached username when host changes
	useEffect(() => {
		if (host?.id) {
			// Get cached username directly to avoid dependency issues
			let cachedUsername = "root";
			try {
				const cached = localStorage.getItem(`ssh_username_${host.id}`);
				cachedUsername = cached || "root";
			} catch {
				// localStorage might be disabled
			}
			setSshConfig((prev) => ({ ...prev, username: cachedUsername }));
		}
	}, [host?.id]);

	// Save username to localStorage when it changes (debounced on blur/connect)
	const saveUsername = (username) => {
		if (host?.id && username) {
			try {
				localStorage.setItem(`ssh_username_${host.id}`, username);
			} catch {
				// localStorage might be full or disabled
			}
		}
	};

	// Auto-connect when saved credentials are available and terminal opens.
	// NOTE: agent shell mode intentionally does NOT auto-connect — the
	// embedded terminal is mounted on every host-detail page load, and
	// auto-connecting would silently open a root shell on the host.
	const connectSshRef = useRef(null);
	useEffect(() => {
		if (
			savedCredentials?.has_saved_credentials &&
			!isConnected &&
			!isConnecting &&
			!autoConnectAttemptedRef.current &&
			(embedded || isOpen)
		) {
			autoConnectAttemptedRef.current = true;
			// Pre-fill config from saved credentials
			setSshConfig((prev) => ({
				...prev,
				username: savedCredentials.username || prev.username,
				port: savedCredentials.port || prev.port,
				authMethod: savedCredentials.auth_method || prev.authMethod,
			}));
			setUseSavedCredentials(true);
			// Small delay to let state settle before connecting
			const timer = setTimeout(() => {
				if (connectSshRef.current) {
					connectSshRef.current(true);
				}
			}, 200);
			return () => clearTimeout(timer);
		}
	}, [savedCredentials, isOpen, embedded, isConnected, isConnecting]);

	// Reset auto-connect flag when host changes
	// biome-ignore lint/correctness/useExhaustiveDependencies: intentionally re-run when host changes
	useEffect(() => {
		autoConnectAttemptedRef.current = false;
	}, [host?.id]);

	// Fetch server URL and settings for agent install command
	const { data: serverUrlData } = useQuery({
		queryKey: ["serverUrl"],
		queryFn: () => settingsAPI.getServerUrl().then((res) => res.data),
	});

	const { data: settings } = useQuery({
		queryKey: ["settings"],
		queryFn: () => settingsAPI.get().then((res) => res.data),
	});

	// Use configured server URL, or derive from current page URL in production
	const serverUrl =
		serverUrlData?.server_url ||
		(import.meta.env.PROD
			? `${window.location.protocol}//${window.location.host}`
			: "http://localhost:3001");
	const getCurlFlags = () => {
		return settings?.ignore_ssl_self_signed ? "-sk" : "-s";
	};

	// Fetch AI status (available to all authenticated users)
	const { data: aiStatus } = useQuery({
		queryKey: ["aiStatus"],
		queryFn: () => aiAPI.getStatus().then((res) => res.data),
		staleTime: 60000, // Cache for 1 minute
	});

	const aiEnabled = aiStatus?.ai_enabled && aiStatus?.ai_api_key_set;

	// Get recent terminal output for AI context
	// Strip ANSI escapes (colors, cursor moves, bracketed-paste markers, OSC
	// titles) so the AI gets plain text instead of \x1b[... noise
	const stripAnsi = useCallback((text) => {
		return text
			.replace(/\r\n/g, "\n")
			.replace(
				// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI escapes inherently requires matching ESC/BEL control chars
				/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b./g,
				"",
			)
			.replace(/\r/g, "\n");
	}, []);

	const getTerminalContext = useCallback(() => {
		return stripAnsi(terminalBufferRef.current).slice(-3000); // Last ~3000 chars
	}, [stripAnsi]);

	// Parse the trailing `COMMAND: <cmd>` protocol line from an AI reply
	const parseAgentCommand = (text) => {
		const match = text
			.split("\n")
			.reverse()
			.find((line) => /^\s*COMMAND:\s*(.+)$/i.test(line));
		if (!match) return null;
		const cmd = match
			.replace(/^\s*COMMAND:\s*/i, "")
			.trim()
			.slice(0, 500);
		return cmd || null;
	};

	const stripCommandLine = (text) =>
		text.replace(/^\s*COMMAND:.*$/gim, "").trim();

	// Commands that would block the terminal forever (interactive/streaming)
	const INTERACTIVE_CMD_RE =
		/^\s*(top|htop|less|more|vim|vi|nano|watch|ssh|telnet|man)\b|^\s*(tail|journalctl|dmesg)\b.*\s-[fF]\b/;

	// Tools that open an interactive pager on a real TTY and accept --no-pager.
	// NOTE: only systemd tools take this flag. docker/podman/npm/ip/man do NOT
	// — appending --no-pager to them made every diagnostic error out.
	const SYSTEMD_PAGER_TOOLS = new Set([
		"systemctl",
		"journalctl",
		"loginctl",
		"machinectl",
		"networkctl",
		"timedatectl",
		"hostnamectl",
		"localectl",
		"resolvectl",
		"busctl",
	]);

	// Make AI-proposed commands safe on an interactive PTY: block pagers and
	// follow-mode, and suppress paging for the tools that page by default.
	// The flag is inserted right after the tool (not tacked onto the end of the
	// string) so compound/piped commands aren't corrupted, and it is only
	// added for single, unpiped commands (a pipe already disables the pager).
	const sanitizeAgentCommand = (cmd) => {
		const trimmed = cmd.trim();
		if (!trimmed) return null;
		if (INTERACTIVE_CMD_RE.test(trimmed)) return null;
		if (trimmed.includes("--no-pager")) return trimmed;
		if (/[|;&]/.test(trimmed)) return trimmed;
		const first = trimmed.split(/\s+/)[0];
		if (SYSTEMD_PAGER_TOOLS.has(first)) {
			const rest = trimmed.slice(first.length).trim();
			return `${first} --no-pager${rest ? ` ${rest}` : ""}`;
		}
		if (first === "git") {
			return `git --no-pager ${trimmed.slice(3).trim()}`.trim();
		}
		return trimmed;
	};

	// Wait until terminal output stops changing, then return the new output
	const waitForTerminalOutput = async (before, timeoutMs = 15000) => {
		const start = Date.now();
		let last = terminalBufferRef.current;
		let stable = 0;
		while (Date.now() - start < timeoutMs) {
			await new Promise((r) => setTimeout(r, 400));
			if (aiAgentStopRef.current) break;
			const cur = terminalBufferRef.current;
			if (cur === last) {
				stable += 1;
				if (stable >= 2 && cur !== before) break;
			} else {
				stable = 0;
				last = cur;
			}
		}
		const buf = terminalBufferRef.current;
		const fresh =
			buf === before
				? ""
				: buf.startsWith(before)
					? buf.slice(before.length)
					: buf.slice(-3000);
		return stripAnsi(fresh).trim().slice(-3000);
	};

	// Agent loop: AI replies with `COMMAND: <cmd>` to run it on this session;
	// we execute it, feed the output back, and continue until it answers.
	const MAX_AGENT_TURNS = 10;

	const sendAiMessage = async () => {
		if (!aiInput.trim() || aiLoading || !aiEnabled) return;

		const userMessage = aiInput.trim();
		setAiInput("");
		aiAgentStopRef.current = false;
		setAiMessages((prev) => [...prev, { role: "user", content: userMessage }]);
		setAiLoading(true);

		const execMode = aiExecMode;
		// Running conversation that GROWS with each command + its output, so the
		// model remembers what it already ran. (Previously `history` was captured
		// once and each turn's `question` was overwritten with only the latest
		// output — so multi-step tasks "forgot" earlier results fast.)
		const conversation = [
			...aiMessages
				.slice(-8)
				.map((m) => ({ role: m.role, content: String(m.content) })),
			{ role: "user", content: userMessage },
		];
		let question = userMessage;

		try {
			let finalAnswered = false;
			for (let turn = 0; turn < MAX_AGENT_TURNS; turn++) {
				if (aiAgentStopRef.current) break;

				const response = await aiAPI.assist({
					question,
					context: getTerminalContext(),
					history: conversation,
					mode: execMode ? "execute" : "chat",
					agentLoop: true,
					os: host?.os_type || null,
				});
				const raw = response.data.response || "";
				const rawCommand = parseAgentCommand(raw);

				if (!rawCommand) {
					setAiMessages((prev) => [
						...prev,
						{ role: "assistant", content: raw.trim() || "(empty response)" },
					]);
					finalAnswered = true;
					break;
				}

				const command = sanitizeAgentCommand(rawCommand);
				// AI wants to run a command: show the step, run it, feed output back
				const stepText = stripCommandLine(raw) || "Running command…";
				setAiMessages((prev) => [
					...prev,
					{
						role: "assistant",
						content: stepText,
						ranCommand: command || rawCommand,
						blockedCommand: !command,
					},
				]);

				if (!command) {
					setAiMessages((prev) => [
						...prev,
						{
							role: "assistant",
							content:
								"Not running that command automatically — it opens an interactive session (top/vim/follow-mode/ssh) that would hang the terminal. Run it manually if you really need it.",
							isError: true,
						},
					]);
					finalAnswered = true;
					break;
				}

				const before = terminalBufferRef.current;
				execCommandToTerminal(command);
				const output = await waitForTerminalOutput(before);

				// Persist this step AND its output into the running conversation so
				// later turns can recall every command run so far.
				conversation.push({
					role: "assistant",
					content: stepText.trim() ? stepText.trim() : `Running: ${command}`,
				});
				conversation.push({
					role: "user",
					content: `$ ${command}\n${output || "(no output yet)"}`,
				});
				question =
					"Continue based on everything so far — the terminal context and all the command outputs above. Reply with one COMMAND line if you need another check, or give your final answer if you're done.";
			}
			if (!finalAnswered && !aiAgentStopRef.current) {
				// Turn cap reached: force a final answer instead of giving up
				try {
					const summary = await aiAPI.assist({
						question:
							"You've reached the command-turn limit. Based on everything you've seen so far, give your FINAL ANSWER now: your conclusion and the recommended next steps. Do not request any more commands.",
						context: getTerminalContext(),
						history: conversation,
						mode: execMode ? "execute" : "chat",
						os: host?.os_type || null,
					});
					setAiMessages((prev) => [
						...prev,
						{
							role: "assistant",
							content: summary.data.response || "(empty response)",
						},
					]);
				} catch {
					setAiMessages((prev) => [
						...prev,
						{
							role: "assistant",
							content: `Stopped after ${MAX_AGENT_TURNS} command turns without a final answer. Ask me to summarize what we found, or continue manually.`,
							isError: true,
						},
					]);
				}
			}
		} catch (err) {
			setAiMessages((prev) => [
				...prev,
				{
					role: "assistant",
					content: `Error: ${err.response?.data?.error || "Failed to get AI response"}`,
					isError: true,
				},
			]);
		} finally {
			setAiLoading(false);
		}
	};

	const stopAiAgent = () => {
		aiAgentStopRef.current = true;
	};

	// Send a command from AI to terminal (without pressing Enter)
	const sendCommandToTerminal = useCallback((command) => {
		if (wsRef.current?.readyState === WebSocket.OPEN) {
			wsRef.current.send(
				JSON.stringify({
					type: "input",
					data: command,
				}),
			);
		}
	}, []);

	// Execute a command from AI: paste it and press Enter
	const execCommandToTerminal = useCallback((command) => {
		if (wsRef.current?.readyState === WebSocket.OPEN) {
			wsRef.current.send(
				JSON.stringify({
					type: "input",
					data: `${command}\r`,
				}),
			);
		}
	}, []);

	// Remove fenced code blocks from content for display (buttons show them)
	const stripCodeBlocks = useCallback((content) => {
		return content.replace(/```(?:\w*\n)?[\s\S]*?```/g, "").trim();
	}, []);

	// Extract code blocks from AI message content
	const extractCodeBlocks = useCallback((content) => {
		const codeBlockRegex = /```(?:\w*\n)?([\s\S]*?)```/g;
		const inlineCodeRegex = /`([^`\n]+)`/g;
		const blocks = [];

		// Extract fenced code blocks
		let match;
		while ((match = codeBlockRegex.exec(content)) !== null) {
			const code = match[1].trim();
			if (code && code.length < 500) {
				// Reasonable command length
				blocks.push(code);
			}
		}

		// If no fenced blocks, look for inline code that looks like commands
		if (blocks.length === 0) {
			while ((match = inlineCodeRegex.exec(content)) !== null) {
				const code = match[1].trim();
				// Only include if it looks like a command (starts with common commands or has no spaces for short ones)
				if (
					code &&
					code.length < 200 &&
					/^(sudo|apt|yum|dnf|systemctl|docker|kubectl|npm|pip|cd|ls|cat|grep|find|chmod|chown|mkdir|rm|cp|mv|curl|wget|git|ssh|scp|tar|zip|unzip|nano|vim|vi|echo|export|source|\.\/|\/)/.test(
						code,
					)
				) {
					blocks.push(code);
				}
			}
		}

		return blocks;
	}, []);

	// Build agent install command (OS-specific URL and shell: no sudo on FreeBSD)
	const getInstallCommand = () => {
		if (!host?.api_id || !host?.api_key) return "";
		const curlFlags = getCurlFlags();
		const base = `${serverUrl}/api/v1/hosts/install`;
		const params = new URLSearchParams();
		if (host?.expected_platform === "freebsd") params.set("os", "freebsd");
		const installUrl = params.toString() ? `${base}?${params}` : base;
		const shell_cmd = host?.expected_platform === "freebsd" ? "sh" : "sudo sh";
		return `curl ${curlFlags} "${installUrl}" -H "X-API-ID: ${host.api_id}" -H "X-API-KEY: ${host.api_key}" | ${shell_cmd}`;
	};

	// Paste command to terminal
	const pasteToTerminal = (command) => {
		if (
			wsRef.current?.readyState === WebSocket.OPEN &&
			terminalInstanceRef.current
		) {
			// Send the command followed by Enter
			wsRef.current.send(
				JSON.stringify({
					type: "input",
					data: `${command}\r`,
				}),
			);
			setShowInstallCommands(false);
		}
	};

	// Copy command to clipboard
	const copyCommand = async (command) => {
		try {
			if (navigator.clipboard && window.isSecureContext) {
				await navigator.clipboard.writeText(command);
			} else {
				const textArea = document.createElement("textarea");
				textArea.value = command;
				textArea.style.position = "fixed";
				textArea.style.left = "-999999px";
				document.body.appendChild(textArea);
				textArea.select();
				document.execCommand("copy");
				document.body.removeChild(textArea);
			}
		} catch (err) {
			console.error("Failed to copy:", err);
		}
	};

	// Send current terminal dimensions to the SSH server
	const sendResizeToServer = useCallback(() => {
		if (fitAddonRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
			const dimensions = fitAddonRef.current.proposeDimensions();
			wsRef.current.send(
				JSON.stringify({
					type: "resize",
					cols: dimensions?.cols || 80,
					rows: dimensions?.rows || 24,
				}),
			);
		}
	}, []);

	// Refs for cleanup that survives across dep changes
	const resizeObserverRef = useRef(null);
	const windowResizeHandlerRef = useRef(null);

	// Initialize terminal once and keep it alive across connection state changes.
	// A ResizeObserver re-fits the terminal whenever its container size changes
	// (e.g. connection form disappearing, AI panel toggling, window resize).
	// isConnecting/isConnected are in deps so the effect re-runs when the
	// terminal container div first mounts, but the guard below prevents
	// re-creating the terminal on subsequent state changes.
	// biome-ignore lint/correctness/useExhaustiveDependencies: intentionally skipping re-init
	useEffect(() => {
		if ((!embedded && !isOpen) || !terminalRef.current) return;
		// Already initialised – nothing to do
		if (terminalInstanceRef.current) return;

		// Create terminal instance
		const term = new Terminal({
			cursorBlink: false,
			cursorStyle: "block",
			fontFamily: '"Courier New", monospace',
			fontSize: 14,
			theme: {
				background: "#1e1e1e",
				foreground: "#d4d4d4",
				cursor: "#aeafad",
				cursorAccent: "#1e1e1e",
				selection: "#264f78",
				black: "#000000",
				red: "#cd3131",
				green: "#0dbc79",
				yellow: "#e5e510",
				blue: "#2472c8",
				magenta: "#bc3fbc",
				cyan: "#11a8cd",
				white: "#e5e5e5",
				brightBlack: "#666666",
				brightRed: "#f14c4c",
				brightGreen: "#23d18b",
				brightYellow: "#f5f543",
				brightBlue: "#3b8eea",
				brightMagenta: "#d670d6",
				brightCyan: "#29b8db",
				brightWhite: "#e5e5e5",
			},
		});

		const fitAddon = new FitAddon();
		term.loadAddon(fitAddon);
		term.open(terminalRef.current);
		fitAddon.fit();

		terminalInstanceRef.current = term;
		fitAddonRef.current = fitAddon;

		// Use ResizeObserver to refit whenever the container dimensions change
		// (handles layout shifts when connection form disappears, AI panel toggle, etc.)
		const ro = new ResizeObserver(() => {
			if (fitAddonRef.current) {
				fitAddonRef.current.fit();
				sendResizeToServer();
			}
		});
		ro.observe(terminalRef.current);
		resizeObserverRef.current = ro;

		// Also listen to window resize as a fallback
		const handleResize = () => {
			if (fitAddonRef.current) {
				fitAddonRef.current.fit();
				sendResizeToServer();
			}
		};
		window.addEventListener("resize", handleResize);
		windowResizeHandlerRef.current = handleResize;

		// No cleanup here — the terminal must survive dep changes.
		// Teardown is handled by the unmount-only effect below.
	}, [isOpen, embedded, isConnecting, isConnected, sendResizeToServer]);

	// Unmount-only cleanup: dispose terminal and observers when the
	// component is removed from the tree (not on dep changes).
	useEffect(() => {
		return () => {
			resizeObserverRef.current?.disconnect();
			if (windowResizeHandlerRef.current) {
				window.removeEventListener("resize", windowResizeHandlerRef.current);
			}
			terminalInstanceRef.current?.dispose();
			terminalInstanceRef.current = null;
			fitAddonRef.current = null;
		};
	}, []);

	// Connect to SSH via WebSocket
	const connectSsh = async (useSavedArg = false) => {
		// Button onClick handlers pass the click event as the first arg;
		// only an explicit boolean true means "use saved credentials".
		const useSaved = useSavedArg === true;
		if (!host) return;

		// Close existing WebSocket connection if any
		if (wsRef.current) {
			console.log("[SSH Terminal] Closing existing WebSocket connection");
			wsRef.current.close();
			wsRef.current = null;
		}

		// Validate credentials based on auth method (skip if using saved
		// credentials or agent shell mode, which needs no credentials)
		if (!useSaved && sshConfig.connectionMode !== "agent") {
			if (sshConfig.authMethod === "password" && !sshConfig.password) {
				setError("Password is required");
				return;
			}
			if (sshConfig.authMethod === "key" && !sshConfig.privateKey) {
				setError("Private key is required");
				return;
			}
		}

		setIsConnecting(true);
		setError(null);

		// SECURITY: Use one-time ticket authentication instead of tokens in URLs
		// Tickets are single-use, short-lived, and host-specific
		// This prevents token exposure in server logs and browser history
		let sshTicket;
		try {
			const response = await fetch("/api/v1/auth/ssh-ticket", {
				method: "POST",
				credentials: "include", // Include httpOnly cookies for auth
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ hostId: host.id }),
			});
			if (!response.ok) {
				const errorData = await response.json().catch(() => ({}));
				throw new Error(errorData.error || "Failed to get SSH ticket");
			}
			const data = await response.json();
			sshTicket = data.ticket;
		} catch (err) {
			console.error("[SSH Terminal] Failed to get SSH ticket:", err);
			setError("Authentication required. Please log in again.");
			if (terminalInstanceRef.current) {
				terminalInstanceRef.current.writeln(
					"\r\n\x1b[31m✗ Error: Authentication required\x1b[0m",
				);
				terminalInstanceRef.current.writeln(
					"\x1b[33mPlease log in again and try connecting.\x1b[0m",
				);
			}
			setIsConnecting(false);
			return;
		}

		// Determine WebSocket URL - using ticket instead of token for security
		const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
		const hostname = window.location.hostname;
		const port = window.location.port ? `:${window.location.port}` : "";
		const wsUrl = `${protocol}//${hostname}${port}/api/v1/ssh-terminal/${host.id}?ticket=${encodeURIComponent(sshTicket)}`;

		// Tracked per socket: the isConnected state captured by these handlers
		// is stale (always false at connect time), which disabled reconnects.
		let sessionEstablished = false;

		try {
			const ws = new WebSocket(wsUrl);

			ws.onopen = () => {
				console.log("[SSH Terminal] WebSocket connected");
				if (terminalInstanceRef.current) {
					terminalInstanceRef.current.writeln(
						"\x1b[32m✓ WebSocket connected\x1b[0m",
					);
					terminalInstanceRef.current.writeln(
						"\x1b[33mEstablishing SSH connection...\x1b[0m",
					);
				}

				// Ensure WebSocket is ready before sending (Firefox may need this)
				if (ws.readyState === WebSocket.OPEN) {
					// Send connect message with SSH credentials
					const connectData = {
						type: "connect",
						connection_mode: sshConfig.connectionMode || "direct",
						username: sshConfig.username,
						port: sshConfig.port || 22,
						terminal: "xterm-256color",
						cols: fitAddonRef.current?.proposeDimensions()?.cols || 80,
						rows: fitAddonRef.current?.proposeDimensions()?.rows || 24,
					};

					// If using saved credentials, tell the backend to load them
					if (useSaved) {
						connectData.use_saved_credentials = true;
					}

					// Add proxy configuration if proxy mode
					if (sshConfig.connectionMode === "proxy") {
						connectData.proxy_host = sshConfig.proxyHost || "localhost";
						connectData.proxy_port = sshConfig.proxyPort || 22;
					}

					// Add authentication data based on selected method (only if not using saved)
					if (!useSaved) {
						if (sshConfig.authMethod === "password") {
							connectData.password = sshConfig.password;
						} else if (sshConfig.authMethod === "key") {
							connectData.privateKey = sshConfig.privateKey;
							if (sshConfig.passphrase) {
								connectData.passphrase = sshConfig.passphrase;
							}
						}
					}

					try {
						ws.send(JSON.stringify(connectData));
						console.log("[SSH Terminal] Connect message sent");
					} catch (err) {
						console.error("[SSH Terminal] Error sending connect message:", err);
						setError(`Failed to send connection request: ${err.message}`);
					}
				} else {
					console.error(
						"[SSH Terminal] WebSocket not ready, state:",
						ws.readyState,
					);
					setError("WebSocket connection not ready");
				}
			};

			ws.onmessage = (event) => {
				try {
					const message = JSON.parse(event.data);

					switch (message.type) {
						case "connected":
							console.log("[SSH Terminal] SSH connection established");
							if (terminalInstanceRef.current) {
								terminalInstanceRef.current.write("\x1b[?25h"); // Show cursor when connected
								terminalInstanceRef.current.writeln(
									"\x1b[32m✓ SSH connection established\x1b[0m",
								);
								terminalInstanceRef.current.writeln("");
							}
							sessionEstablished = true;
							setIsConnecting(false);
							setIsConnected(true);
							setError(null);
							// Cache the username for future connections
							saveUsername(sshConfig.username);
							// Safety-net resize: the ResizeObserver handles layout
							// changes automatically, but we also schedule a delayed fit
							// to ensure dimensions are correct after React re-renders.
							setTimeout(() => {
								if (fitAddonRef.current) {
									fitAddonRef.current.fit();
									sendResizeToServer();
								}
							}, 150);
							break;

						case "data":
							// Write data to terminal
							if (terminalInstanceRef.current) {
								terminalInstanceRef.current.write(message.data);
								// Capture terminal output for AI context (keep last 5000 chars)
								terminalBufferRef.current = (
									terminalBufferRef.current + message.data
								).slice(-5000);
								// Reset idle timeout on terminal activity
								resetIdleTimeout();
							}
							break;

						case "error":
							setError(message.message || "SSH connection error");
							setIsConnecting(false);
							setIsConnected(false);
							if (terminalInstanceRef.current) {
								terminalInstanceRef.current.writeln(
									`\r\n\x1b[31mError: ${message.message}\x1b[0m`,
								);
							}
							break;

						case "closed":
							setIsConnected(false);
							if (terminalInstanceRef.current) {
								terminalInstanceRef.current.writeln(
									"\r\n\x1b[33mSSH connection closed\x1b[0m",
								);
							}
							break;

						default:
							console.warn(
								"[SSH Terminal] Unknown message type:",
								message.type,
							);
					}
				} catch (err) {
					console.error("[SSH Terminal] Error parsing message:", err);
				}
			};

			ws.onerror = (err) => {
				console.error("[SSH Terminal] WebSocket error:", err);
				const errorMsg =
					"Failed to connect to terminal server. Check browser console and ensure backend is running.";
				setError(errorMsg);
				if (terminalInstanceRef.current) {
					terminalInstanceRef.current.writeln(
						`\r\n\x1b[31m✗ WebSocket Error:\x1b[0m ${errorMsg}`,
					);
					terminalInstanceRef.current.writeln(
						"\x1b[33mCheck browser console (F12) for details.\x1b[0m",
					);
				}
				setIsConnecting(false);
				setIsConnected(false);
			};

			ws.onclose = (event) => {
				console.log(
					"[SSH Terminal] WebSocket closed",
					event.code,
					event.reason,
				);
				const wasConnected = sessionEstablished;
				setIsConnected(false);
				setIsConnecting(false);
				wsRef.current = null;

				// Check for authentication errors (1006 = abnormal closure, often means auth failed)
				if (event.code === 1006 && !wasConnected) {
					const errorMsg =
						"Connection failed: Session may have expired. Please refresh the page or log in again.";
					setError(errorMsg);
					if (terminalInstanceRef.current) {
						terminalInstanceRef.current.writeln(
							`\r\n\x1b[31m✗ ${errorMsg}\x1b[0m`,
						);
					}
				} else if (terminalInstanceRef.current && wasConnected) {
					terminalInstanceRef.current.writeln(
						`\r\n\x1b[33m⚠ WebSocket closed (code: ${event.code})\x1b[0m`,
					);
				}

				// Attempt to reconnect if we were connected and not manually closed
				// Don't reconnect on auth errors (1006, 1008) unless we were already connected
				if (
					wasConnected &&
					isOpen &&
					event.code !== 1000 &&
					event.code !== 1006 &&
					event.code !== 1008
				) {
					reconnectTimeoutRef.current = setTimeout(() => {
						console.log("[SSH Terminal] Attempting to reconnect...");
						if (terminalInstanceRef.current) {
							terminalInstanceRef.current.writeln(
								"\x1b[33mAttempting to reconnect...\x1b[0m",
							);
						}
						connectSsh();
					}, 3000);
				}
			};

			wsRef.current = ws;
		} catch (err) {
			console.error("[SSH Terminal] Connection error:", err);
			const errorMsg = err.message || "Failed to establish connection";
			setError(errorMsg);
			if (terminalInstanceRef.current) {
				terminalInstanceRef.current.writeln(
					`\r\n\x1b[31m✗ Connection Error:\x1b[0m ${errorMsg}`,
				);
			}
			setIsConnecting(false);
		}
	};

	// Keep ref in sync for auto-connect useEffect
	connectSshRef.current = connectSsh;

	// Close install commands dropdown when clicking outside
	useEffect(() => {
		if (!showInstallCommands) return;

		const handleClickOutside = (event) => {
			// Check if click is outside the dropdown and button
			const target = event.target;
			const installCommandsEl = target.closest("[data-install-commands]");
			if (!installCommandsEl) {
				setShowInstallCommands(false);
			}
		};

		document.addEventListener("mousedown", handleClickOutside);
		return () => document.removeEventListener("mousedown", handleClickOutside);
	}, [showInstallCommands]);

	// Handle disconnect
	const handleDisconnect = useCallback(() => {
		// Clear idle timeouts
		if (idleTimeoutRef.current) {
			clearTimeout(idleTimeoutRef.current);
			idleTimeoutRef.current = null;
		}
		if (idleWarningTimeoutRef.current) {
			clearTimeout(idleWarningTimeoutRef.current);
			idleWarningTimeoutRef.current = null;
		}
		setIdleWarning(false);

		if (wsRef.current) {
			wsRef.current.send(JSON.stringify({ type: "disconnect" }));
			wsRef.current.close();
			wsRef.current = null;
		}
		setIsConnected(false);
		setIsConnecting(false);
		// Clear sensitive credentials from memory
		setSshConfig((prev) => ({
			...prev,
			password: "",
			privateKey: "",
			passphrase: "",
		}));
	}, []);

	// Reset idle timeout on activity
	const resetIdleTimeout = useCallback(() => {
		if (!isConnected) return;

		// Clear existing timeouts
		if (idleTimeoutRef.current) {
			clearTimeout(idleTimeoutRef.current);
			idleTimeoutRef.current = null;
		}
		if (idleWarningTimeoutRef.current) {
			clearTimeout(idleWarningTimeoutRef.current);
			idleWarningTimeoutRef.current = null;
		}

		// Clear warning state
		setIdleWarning(false);

		// Set warning timeout (1 minute before disconnect)
		idleWarningTimeoutRef.current = setTimeout(() => {
			setIdleWarning(true);
			if (terminalInstanceRef.current) {
				terminalInstanceRef.current.writeln(
					"\r\n\x1b[33m⚠ Warning: Connection will close in 1 minute due to inactivity.\x1b[0m",
				);
			}
		}, IDLE_TIMEOUT_MS - IDLE_WARNING_MS);

		// Set disconnect timeout
		idleTimeoutRef.current = setTimeout(() => {
			if (terminalInstanceRef.current) {
				terminalInstanceRef.current.writeln(
					"\r\n\x1b[31m✗ Connection closed due to 30 minutes of inactivity.\x1b[0m",
				);
			}
			handleDisconnect();
		}, IDLE_TIMEOUT_MS);
	}, [isConnected, handleDisconnect]);

	// Handle terminal input with AI completion support
	useEffect(() => {
		if (!terminalInstanceRef.current || !isConnected) return;

		const term = terminalInstanceRef.current;

		const handleData = (data) => {
			if (wsRef.current?.readyState === WebSocket.OPEN) {
				// Track current line for AI context (no automatic completion)
				if (data === "\r" || data === "\n") {
					// Enter pressed - clear current line
					currentLineRef.current = "";
				} else if (data === "\x7f" || data === "\b") {
					// Backspace - remove last char
					currentLineRef.current = currentLineRef.current.slice(0, -1);
				} else if (data.length === 1 && data.charCodeAt(0) >= 32) {
					// Printable character
					currentLineRef.current += data;
				}

				wsRef.current.send(
					JSON.stringify({
						type: "input",
						data: data,
					}),
				);
				// Reset idle timeout on input
				resetIdleTimeout();
			}
		};

		// onData returns a disposable that we can dispose to remove the listener
		const disposable = term.onData(handleData);

		return () => {
			if (disposable && typeof disposable.dispose === "function") {
				disposable.dispose();
			}
		};
	}, [isConnected, resetIdleTimeout]);

	// Set up idle timeout when connected, reset on terminal data
	useEffect(() => {
		if (isConnected) {
			resetIdleTimeout();
		} else {
			// Clear timeouts when disconnected
			if (idleTimeoutRef.current) {
				clearTimeout(idleTimeoutRef.current);
				idleTimeoutRef.current = null;
			}
			if (idleWarningTimeoutRef.current) {
				clearTimeout(idleWarningTimeoutRef.current);
				idleWarningTimeoutRef.current = null;
			}
			setIdleWarning(false);
		}

		return () => {
			if (idleTimeoutRef.current) {
				clearTimeout(idleTimeoutRef.current);
			}
			if (idleWarningTimeoutRef.current) {
				clearTimeout(idleWarningTimeoutRef.current);
			}
		};
	}, [isConnected, resetIdleTimeout]);

	// Reset timeout when receiving terminal data
	useEffect(() => {
		if (!isConnected || !terminalInstanceRef.current) return;

		const _term = terminalInstanceRef.current;
		// Monitor for any terminal activity to reset timeout
		const _handleActivity = () => {
			resetIdleTimeout();
		};

		// Reset timeout when receiving data
		// This is handled via the WebSocket message handler below
		// We'll call resetIdleTimeout from there

		return () => {
			// Cleanup if needed
		};
	}, [isConnected, resetIdleTimeout]);

	// Collapse sidebar when SSH terminal opens (only in modal mode), restore when it closes
	useEffect(() => {
		if (!embedded) {
			// Only collapse sidebar for modal mode
			if (isOpen) {
				// Store current sidebar state before collapsing
				previousSidebarStateRef.current = sidebarCollapsed;
				// Collapse sidebar if it's not already collapsed
				if (!sidebarCollapsed) {
					setSidebarCollapsed(true);
				}
			} else {
				// Restore previous sidebar state when terminal closes
				if (previousSidebarStateRef.current !== null) {
					setSidebarCollapsed(previousSidebarStateRef.current);
					previousSidebarStateRef.current = null;
				}
			}
		}
	}, [isOpen, sidebarCollapsed, setSidebarCollapsed, embedded]);

	// Cleanup on close - but preserve state when switching tabs in embedded mode
	useEffect(() => {
		if (!isOpen && !embedded) {
			// Only fully cleanup in modal mode when actually closed
			if (wsRef.current) {
				wsRef.current.close();
				wsRef.current = null;
			}
			if (reconnectTimeoutRef.current) {
				clearTimeout(reconnectTimeoutRef.current);
				reconnectTimeoutRef.current = null;
			}
			setIsConnected(false);
			setIsConnecting(false);
			setError(null);
		}
		// In embedded mode, we never cleanup - connection stays alive when tab is hidden
	}, [isOpen, embedded]);

	const handleClose = () => {
		handleDisconnect();
		onClose();
	};

	if (!isOpen) return null;

	// Embedded mode - render inline without modal overlay
	if (embedded) {
		return (
			<div
				className="bg-secondary-900 rounded-lg w-full flex flex-col overflow-hidden"
				style={{
					height: isConnected || isConnecting ? "calc(100vh - 200px)" : "auto",
					minHeight: isConnected || isConnecting ? "600px" : "auto",
				}}
			>
				{/* Compact Header */}
				<div className="flex items-center justify-between px-4 py-2 border-b border-secondary-700 flex-shrink-0">
					<div className="flex items-center gap-2">
						<TerminalSquare className="h-4 w-4 text-primary-400" />
						<span className="text-sm font-medium text-white">
							{host?.friendly_name || host?.ip || host?.hostname}
						</span>
						{host?.ip && (
							<span className="text-xs text-secondary-400">({host.ip})</span>
						)}
					</div>
					<div className="flex items-center gap-2 relative">
						{isConnected && (
							<>
								{idleWarning && (
									<span className="px-2 py-0.5 text-xs font-medium bg-yellow-900 text-yellow-200 rounded animate-pulse">
										Idle - Closing soon
									</span>
								)}
								<span className="px-2 py-0.5 text-xs font-medium bg-green-900 text-green-200 rounded">
									Connected
								</span>
								{host?.api_id && host?.api_key && (
									<div className="relative" data-install-commands>
										<button
											type="button"
											onClick={() =>
												setShowInstallCommands(!showInstallCommands)
											}
											className="px-2 py-0.5 text-xs font-medium text-secondary-300 hover:text-white hover:bg-secondary-700 rounded transition-colors flex items-center gap-1"
											title={
												host?.agent_version
													? "Reinstall Agent"
													: "Install Agent"
											}
										>
											<Download className="h-3 w-3" />
											{host?.agent_version
												? "Reinstall Agent"
												: "Install Agent"}
											<ChevronDown className="h-3 w-3" />
										</button>
										{showInstallCommands && (
											<div
												className="absolute right-0 top-full mt-1 bg-secondary-800 border border-secondary-600 rounded-lg shadow-lg z-50 w-96 p-3"
												data-install-commands
											>
												<div className="text-xs font-medium text-white mb-2">
													{host?.agent_version
														? "Reinstall Monux Agent"
														: "Install Monux Agent"}
												</div>
												<div className="flex gap-1">
													<code className="flex-1 px-2 py-1 text-xs bg-secondary-900 text-secondary-200 rounded border border-secondary-700 font-mono break-all">
														{getInstallCommand()}
													</code>
													<button
														type="button"
														onClick={() => {
															copyCommand(getInstallCommand());
															setShowInstallCommands(false);
														}}
														className="px-2 py-1 text-xs bg-primary-600 hover:bg-primary-700 text-white rounded flex items-center gap-1"
														title="Copy"
													>
														<Copy className="h-3 w-3" />
													</button>
													<button
														type="button"
														onClick={() => {
															pasteToTerminal(getInstallCommand());
														}}
														className="px-2 py-1 text-xs bg-secondary-700 hover:bg-secondary-600 text-white rounded"
														title="Paste to Terminal"
													>
														Paste
													</button>
												</div>
											</div>
										)}
									</div>
								)}
								<button
									type="button"
									onClick={handleDisconnect}
									className="px-2 py-0.5 text-xs font-medium text-secondary-300 hover:text-white hover:bg-secondary-700 rounded transition-colors"
									title="Disconnect"
								>
									Disconnect
								</button>
							</>
						)}
						{isConnecting && (
							<span className="px-2 py-0.5 text-xs font-medium bg-yellow-900 text-yellow-200 rounded flex items-center gap-1">
								<Loader2 className="h-3 w-3 animate-spin" />
								Connecting...
							</span>
						)}
						{error && (
							<span className="px-2 py-0.5 text-xs font-medium bg-red-900 text-red-200 rounded">
								Error
							</span>
						)}
					</div>
				</div>

				{/* Connection Form (shown when not connected) */}
				{!isConnected && !isConnecting && (
					<div
						className="border-b border-secondary-700 bg-secondary-800/50 flex-shrink-0 overflow-y-auto"
						style={{ maxHeight: "40%" }}
					>
						<div className="p-5 max-w-2xl mx-auto space-y-4">
							{error && (
								<div className="p-2 bg-red-900/50 border border-red-700 rounded text-red-200 text-xs">
									{error}
								</div>
							)}

							{/* Connection Mode Toggle */}
							<div className="flex gap-6 mb-1">
								<label className="flex items-center gap-2 cursor-pointer group">
									<input
										type="radio"
										name="connectionMode"
										value="agent"
										checked={sshConfig.connectionMode === "agent"}
										onChange={(e) =>
											setSshConfig({
												...sshConfig,
												connectionMode: e.target.value,
											})
										}
										className="text-primary-600 focus:ring-primary-500"
									/>
									<span className="text-xs font-medium text-secondary-300 group-hover:text-secondary-200 transition-colors">
										Agent Shell
									</span>
								</label>
								<label className="flex items-center gap-2 cursor-pointer group">
									<input
										type="radio"
										name="connectionMode"
										value="direct"
										checked={sshConfig.connectionMode === "direct"}
										onChange={(e) =>
											setSshConfig({
												...sshConfig,
												connectionMode: e.target.value,
											})
										}
										className="text-primary-600 focus:ring-primary-500"
									/>
									<span className="text-xs font-medium text-secondary-300 group-hover:text-secondary-200 transition-colors">
										Direct
									</span>
								</label>
								<label className="flex items-center gap-2 cursor-pointer group">
									<input
										type="radio"
										name="connectionMode"
										value="proxy"
										checked={sshConfig.connectionMode === "proxy"}
										onChange={(e) =>
											setSshConfig({
												...sshConfig,
												connectionMode: e.target.value,
											})
										}
										className="text-primary-600 focus:ring-primary-500"
									/>
									<span className="text-xs font-medium text-secondary-300 group-hover:text-secondary-200 transition-colors">
										Proxy via Agent
									</span>
									<a
										href="https://docs.patchmon.net/link/31#bkmrk-ssh-proxy-%28ssh-proxy"
										target="_blank"
										rel="noopener noreferrer"
										title="SSH Proxy documentation"
										className="text-secondary-500 hover:text-primary-400 transition-colors"
									>
										<Info className="h-3.5 w-3.5" />
									</a>
								</label>
							</div>

							{/* Agent Shell — no credentials; rides the agent's authenticated WebSocket */}
							{sshConfig.connectionMode === "agent" && (
								<div className="p-3 mb-3 bg-primary-900/20 border border-primary-700/30 rounded text-xs text-secondary-300 space-y-3">
									<p>
										The agent opens a shell on the host over its existing
										authenticated connection — no SSH server or credentials
										required. Runs as the agent&apos;s user (root on Linux,
										SYSTEM on Windows).
									</p>
									<button
										type="button"
										onClick={connectSsh}
										className="w-full px-4 py-2 text-sm bg-primary-600 hover:bg-primary-700 text-white font-medium rounded transition-all shadow-sm hover:shadow"
									>
										Connect
									</button>
								</div>
							)}

							{/* Proxy Configuration (only shown when proxy mode selected) */}
							{sshConfig.connectionMode === "proxy" && (
								<div className="flex gap-3 items-end mb-3 p-3 bg-secondary-700/50 rounded border border-secondary-600">
									<div className="flex-1">
										<label className="block text-xs font-medium text-secondary-300 mb-1">
											Proxy Target Host
										</label>
										<input
											type="text"
											value={sshConfig.proxyHost}
											onChange={(e) =>
												setSshConfig({
													...sshConfig,
													proxyHost: e.target.value,
												})
											}
											className="w-full px-3 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
											placeholder="localhost"
										/>
									</div>
									<div className="w-20">
										<label className="block text-xs font-medium text-secondary-300 mb-1">
											Port
										</label>
										<input
											type="number"
											value={sshConfig.proxyPort}
											onChange={(e) =>
												setSshConfig({
													...sshConfig,
													proxyPort: parseInt(e.target.value, 10) || 22,
												})
											}
											className="w-full px-3 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
											placeholder="22"
											min="1"
											max="65535"
										/>
									</div>
								</div>
							)}

							{/* Authentication Method Toggle (not needed in agent mode) */}
							{sshConfig.connectionMode !== "agent" && (
								<div className="flex gap-6 mb-1">
									<label className="flex items-center gap-2 cursor-pointer group">
										<input
											type="radio"
											name="authMethod"
											value="password"
											checked={sshConfig.authMethod === "password"}
											onChange={(e) =>
												setSshConfig({
													...sshConfig,
													authMethod: e.target.value,
												})
											}
											className="text-primary-600 focus:ring-primary-500"
										/>
										<span className="text-xs font-medium text-secondary-300 group-hover:text-secondary-200 transition-colors">
											Password
										</span>
									</label>
									<label className="flex items-center gap-2 cursor-pointer group">
										<input
											type="radio"
											name="authMethod"
											value="key"
											checked={sshConfig.authMethod === "key"}
											onChange={(e) =>
												setSshConfig({
													...sshConfig,
													authMethod: e.target.value,
												})
											}
											className="text-primary-600 focus:ring-primary-500"
										/>
										<span className="text-xs font-medium text-secondary-300 group-hover:text-secondary-200 transition-colors">
											SSH Key
										</span>
									</label>
								</div>
							)}

							{/* Credentials Row - Username, Password, Port, Connect */}
							{sshConfig.connectionMode !== "agent" &&
								sshConfig.authMethod === "password" && (
									<div className="flex gap-3 items-end">
										<div className="flex-1">
											<label className="block text-xs font-medium text-secondary-300 mb-1">
												Username
											</label>
											<input
												type="text"
												value={sshConfig.username}
												onChange={(e) =>
													setSshConfig({
														...sshConfig,
														username: e.target.value,
													})
												}
												onBlur={(e) => saveUsername(e.target.value)}
												autoComplete="username"
												className="w-full px-3 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
												placeholder="root"
												tabIndex="0"
											/>
										</div>
										<div className="flex-1">
											<label className="block text-xs font-medium text-secondary-300 mb-1">
												Password
											</label>
											<input
												type="password"
												value={sshConfig.password}
												onChange={(e) =>
													setSshConfig({
														...sshConfig,
														password: e.target.value,
													})
												}
												onKeyDown={(e) => {
													if (e.key === "Enter" && sshConfig.password) {
														connectSsh();
													}
												}}
												className="w-full px-3 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
												placeholder="Password"
												tabIndex="0"
											/>
										</div>
										<div className="w-20">
											<label className="block text-xs font-medium text-secondary-300 mb-1">
												Port
											</label>
											<input
												type="number"
												value={sshConfig.port}
												onChange={(e) =>
													setSshConfig({
														...sshConfig,
														port: parseInt(e.target.value, 10) || 22,
													})
												}
												className="w-full px-2 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
												placeholder="22"
												tabIndex="0"
											/>
										</div>
										<button
											type="button"
											onClick={connectSsh}
											disabled={!sshConfig.username || !sshConfig.password}
											className="px-4 py-2 text-sm bg-primary-600 hover:bg-primary-700 text-white font-medium rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shadow-sm hover:shadow disabled:shadow-none"
											tabIndex="0"
										>
											Connect
										</button>
									</div>
								)}

							{/* Username and Port Row for Key Auth */}
							{sshConfig.connectionMode !== "agent" &&
								sshConfig.authMethod === "key" && (
									<div className="flex gap-3">
										<div className="flex-1">
											<label className="block text-xs font-medium text-secondary-300 mb-1">
												Username
											</label>
											<input
												type="text"
												value={sshConfig.username}
												onChange={(e) =>
													setSshConfig({
														...sshConfig,
														username: e.target.value,
													})
												}
												onBlur={(e) => saveUsername(e.target.value)}
												autoComplete="username"
												className="w-full px-3 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
												placeholder="root"
												tabIndex="0"
											/>
										</div>
										<div className="w-20">
											<label className="block text-xs font-medium text-secondary-300 mb-1">
												Port
											</label>
											<input
												type="number"
												value={sshConfig.port}
												onChange={(e) =>
													setSshConfig({
														...sshConfig,
														port: parseInt(e.target.value, 10) || 22,
													})
												}
												className="w-full px-2 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
												placeholder="22"
												tabIndex="0"
											/>
										</div>
									</div>
								)}

							{/* SSH Key Authentication */}
							{sshConfig.connectionMode !== "agent" &&
								sshConfig.authMethod === "key" && (
									<>
										<div>
											<label className="block text-xs font-medium text-secondary-300 mb-1">
												Private Key
											</label>
											<textarea
												value={sshConfig.privateKey}
												onChange={(e) =>
													setSshConfig({
														...sshConfig,
														privateKey: e.target.value,
													})
												}
												className="w-full px-3 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500 font-mono resize-none"
												placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;...&#10;-----END OPENSSH PRIVATE KEY-----"
												rows={4}
												tabIndex="0"
											/>
											<div className="mt-1 space-y-0.5">
												<p className="text-xs text-secondary-400">
													Paste your private SSH key here (supports encrypted
													keys)
												</p>
												<p className="text-xs text-secondary-500 italic">
													🔒 Security: Your private key is never stored. It's
													only used in memory for the SSH connection and cleared
													when you disconnect.
												</p>
											</div>
										</div>
										<div>
											<label className="block text-xs font-medium text-secondary-300 mb-1">
												Passphrase (if key is encrypted)
											</label>
											<input
												type="password"
												value={sshConfig.passphrase}
												onChange={(e) =>
													setSshConfig({
														...sshConfig,
														passphrase: e.target.value,
													})
												}
												onKeyDown={(e) => {
													if (e.key === "Enter" && sshConfig.privateKey) {
														connectSsh();
													}
												}}
												className="w-full px-3 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
												placeholder="Passphrase (optional)"
												tabIndex="0"
											/>
										</div>
									</>
								)}

							{/* Connect Button for Key Auth */}
							{sshConfig.connectionMode !== "agent" &&
								sshConfig.authMethod === "key" && (
									<button
										type="button"
										onClick={connectSsh}
										disabled={!sshConfig.username || !sshConfig.privateKey}
										className="w-full px-4 py-2 text-sm bg-primary-600 hover:bg-primary-700 text-white font-medium rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-sm hover:shadow disabled:shadow-none"
										tabIndex="0"
									>
										Connect
									</button>
								)}

							{/* Save Credentials Section */}
							{canManageHosts && sshConfig.connectionMode !== "agent" && (
								<div className="border-t border-secondary-700 pt-4 mt-2">
									<button
										type="button"
										onClick={() => setShowSaveCredentials(!showSaveCredentials)}
										className="flex items-center gap-2 text-xs text-secondary-400 hover:text-secondary-200 transition-colors"
									>
										<Key className="h-3.5 w-3.5" />
										<span>
											{savedCredentials?.has_saved_credentials
												? "Saved Credentials (auto-connect enabled)"
												: "Save Credentials for Auto-Connect"}
										</span>
										<ChevronDown
											className={`h-3 w-3 transition-transform ${showSaveCredentials ? "rotate-180" : ""}`}
										/>
									</button>
									{showSaveCredentials && (
										<div className="mt-3 space-y-3">
											<p className="text-xs text-secondary-400">
												Save current credentials to auto-connect next time you
												open the terminal. Credentials are encrypted at rest.
											</p>
											{savedCredentials?.has_saved_credentials && (
												<div className="p-2 bg-secondary-700/50 rounded text-xs text-secondary-300 space-y-1">
													<div>
														<span className="text-secondary-400">User:</span>{" "}
														{savedCredentials.username || "root"}
													</div>
													<div>
														<span className="text-secondary-400">Port:</span>{" "}
														{savedCredentials.port || 22}
													</div>
													<div>
														<span className="text-secondary-400">Auth:</span>{" "}
														{savedCredentials.auth_method === "key"
															? "SSH Key"
															: "Password"}
													</div>
												</div>
											)}
											<div className="flex gap-2">
												<button
													type="button"
													onClick={() => {
														const creds = {
															username: sshConfig.username || "root",
															port: sshConfig.port || 22,
															authMethod: sshConfig.authMethod,
														};
														if (sshConfig.authMethod === "password") {
															creds.password = sshConfig.password;
														} else if (sshConfig.authMethod === "key") {
															creds.privateKey = sshConfig.privateKey;
														}
														saveCredentialsMutation.mutate(creds);
													}}
													disabled={
														saveCredentialsMutation.isPending ||
														(sshConfig.authMethod === "password" &&
															!sshConfig.password) ||
														(sshConfig.authMethod === "key" &&
															!sshConfig.privateKey)
													}
													className="flex-1 flex items-center justify-center gap-2 px-4 py-2 text-sm bg-primary-600 hover:bg-primary-700 text-white font-medium rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed"
												>
													{saveCredentialsMutation.isPending ? (
														<>
															<Loader2 className="h-3.5 w-3.5 animate-spin" />
															Saving...
														</>
													) : (
														<>
															<Key className="h-3.5 w-3.5" />
															{savedCredentials?.has_saved_credentials
																? "Update Credentials"
																: "Save Credentials"}
														</>
													)}
												</button>
												{savedCredentials?.has_saved_credentials && (
													<button
														type="button"
														onClick={() => deleteCredentialsMutation.mutate()}
														disabled={deleteCredentialsMutation.isPending}
														className="px-4 py-2 text-sm bg-red-600 hover:bg-red-700 text-white font-medium rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed"
													>
														{deleteCredentialsMutation.isPending
															? "Removing..."
															: "Remove"}
													</button>
												)}
											</div>
											{credentialMessage && (
												<div
													className={`p-2 rounded text-xs ${
														credentialMessage.type === "success"
															? "bg-green-900/50 border border-green-700 text-green-200"
															: "bg-red-900/50 border border-red-700 text-red-200"
													}`}
												>
													{credentialMessage.text}
												</div>
											)}
										</div>
									)}
								</div>
							)}
						</div>
					</div>
				)}

				{/* Connecting indicator */}
				{isConnecting && (
					<div className="p-3 border-b border-secondary-700 bg-secondary-800 flex-shrink-0">
						<div className="flex items-center gap-2 text-sm">
							<Loader2 className="h-4 w-4 text-primary-400 animate-spin" />
							<span className="text-secondary-300">
								{useSavedCredentials
									? "Auto-connecting with saved credentials..."
									: "Connecting to SSH server..."}
							</span>
						</div>
					</div>
				)}

				{/* Terminal Container with AI Panel - Shown when connecting or connected */}
				{(isConnected || isConnecting) && (
					<div className="flex-1 overflow-hidden flex min-h-0">
						{/* Main Terminal Area - flex-shrink to allow AI panel space */}
						<div
							className={`flex flex-col transition-all duration-300 overflow-hidden ${aiPanelOpen ? "flex-1 min-w-0 pr-2" : "flex-1"}`}
						>
							{/* Terminal */}
							<div className="flex-1 p-4 min-h-0">
								<div
									ref={terminalRef}
									className="w-full h-full bg-black rounded"
								/>
							</div>
							{/* AI Toggle Button */}
							{aiEnabled && isConnected && (
								<div className="px-4 pb-2 flex items-center justify-end">
									<button
										type="button"
										onClick={() => setAiPanelOpen(!aiPanelOpen)}
										className={`flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
											aiPanelOpen
												? "bg-primary-600 text-white"
												: "bg-secondary-700 text-secondary-300 hover:bg-secondary-600 hover:text-white"
										}`}
									>
										<Bot className="h-4 w-4" />
										AI Assistant
										{aiPanelOpen ? (
											<PanelRightClose className="h-3 w-3" />
										) : (
											<PanelRightOpen className="h-3 w-3" />
										)}
									</button>
								</div>
							)}
						</div>

						{/* AI Assistant Panel - Fixed width, doesn't shrink, constrained height for scrolling */}
						{aiPanelOpen && aiEnabled && (
							<div className="w-80 flex-shrink-0 border-l border-secondary-700 flex flex-col bg-secondary-800/50 overflow-hidden">
								{/* Panel Header */}
								<div className="p-3 border-b border-secondary-700 flex items-center justify-between">
									<div className="flex items-center gap-2 flex-1 min-w-0">
										<Bot className="h-4 w-4 text-primary-400" />
										<span className="text-sm font-medium text-white">
											AI Assistant
										</span>
									</div>
									<div className="flex items-center gap-2">
										{/* Auto toggle switch: chat (read-only) vs auto (may change the host) */}
										<button
											type="button"
											role="switch"
											aria-checked={aiExecMode}
											onClick={() => setAiExecMode((v) => !v)}
											title={
												aiExecMode
													? "Auto mode: the agent may run any command, including ones that change this host"
													: "Chat mode: the agent only runs read-only diagnostic commands"
											}
											className="flex items-center gap-1.5"
										>
											<span
												className={`text-xs ${aiExecMode ? "text-primary-300" : "text-secondary-400"}`}
											>
												Auto
											</span>
											<span
												className={`relative inline-block h-4 w-7 rounded-full transition-colors ${
													aiExecMode ? "bg-primary-600" : "bg-secondary-600"
												}`}
											>
												<span
													className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${
														aiExecMode ? "left-3.5" : "left-0.5"
													}`}
												/>
											</span>
										</button>
										<button
											type="button"
											onClick={() => setAiPanelOpen(false)}
											className="text-secondary-400 hover:text-white"
										>
											<X className="h-4 w-4" />
										</button>
									</div>
								</div>

								{/* Auto-mode disclaimer */}
								{aiExecMode && (
									<div className="px-3 py-2 bg-amber-900/30 border-b border-amber-700/40 flex items-start gap-1.5">
										<Info className="h-3.5 w-3.5 mt-0.5 text-amber-400 flex-shrink-0" />
										<p className="text-xs text-amber-200/90 leading-snug">
											Auto mode: the AI may run commands that change this host.
											Chat mode only runs read-only checks.
										</p>
									</div>
								)}

								{/* Messages Area */}
								<div
									ref={aiChatScrollRef}
									className="flex-1 overflow-y-auto p-3 space-y-3"
								>
									{aiMessages.length === 0 && (
										<div className="text-center text-secondary-400 text-xs py-4">
											<Bot className="h-8 w-8 mx-auto mb-2 opacity-50" />
											<p>Ask about terminal output,</p>
											<p>errors, or get command help.</p>
											<p className="mt-2 text-secondary-500">
												Commands can be sent directly to terminal!
											</p>
										</div>
									)}
									{aiMessages.map((msg, idx) => {
										const codeBlocks =
											msg.role === "assistant" && !msg.isError
												? extractCodeBlocks(msg.content)
												: [];
										return (
											<div
												key={`msg-${idx}-${msg.role}-${msg.content.slice(0, 10)}`}
												className={`text-sm ${
													msg.role === "user"
														? "bg-primary-900/30 border border-primary-700/30 rounded-lg p-2 ml-4"
														: msg.isError
															? "bg-red-900/30 border border-red-700/30 rounded-lg p-2 mr-4"
															: "bg-secondary-700/50 rounded-lg p-2 mr-4"
												}`}
											>
												<div className="flex items-start gap-2">
													{msg.role === "assistant" && (
														<Bot
															className={`h-4 w-4 mt-0.5 flex-shrink-0 ${msg.isError ? "text-red-400" : "text-primary-400"}`}
														/>
													)}
													<div className="flex-1 min-w-0">
														<div className="text-secondary-200 whitespace-pre-wrap break-words">
															{msg.role === "user"
																? msg.content
																: codeBlocks.length
																	? stripCodeBlocks(msg.content)
																	: msg.content}
														</div>
														{msg.ranCommand && (
															<div className="mt-2 pt-2 border-t border-secondary-600/50">
																<span
																	className={`text-xs font-mono ${
																		msg.blockedCommand
																			? "text-red-400/80"
																			: "text-emerald-400/80"
																	}`}
																>
																	{msg.blockedCommand
																		? "✗ blocked: "
																		: "✓ ran: "}
																	{msg.ranCommand}
																</span>
															</div>
														)}
														{/* Send to Terminal buttons for detected commands */}
														{codeBlocks.length > 0 &&
															isConnected &&
															!msg.ranCommand && (
																<div className="mt-2 pt-2 border-t border-secondary-600/50 space-y-1.5">
																	<span className="text-xs text-secondary-400">
																		{aiExecMode
																			? "Click to execute:"
																			: "Send to terminal:"}
																	</span>
																	{codeBlocks.map((cmd, cmdIdx) => (
																		<button
																			key={`cmd-${cmdIdx}-${cmd.slice(0, 20)}`}
																			type="button"
																			onClick={() =>
																				aiExecMode
																					? execCommandToTerminal(cmd)
																					: sendCommandToTerminal(cmd)
																			}
																			className="w-full flex items-center gap-2 px-2 py-1.5 text-xs bg-secondary-600/50 hover:bg-primary-600/50 border border-secondary-500/50 hover:border-primary-500/50 rounded text-left transition-colors group"
																			title={
																				aiExecMode
																					? "Click to execute command in terminal"
																					: "Click to send command to terminal (without Enter)"
																			}
																		>
																			<Play className="h-3 w-3 text-primary-400 group-hover:text-primary-300 flex-shrink-0" />
																			<code className="flex-1 text-secondary-200 group-hover:text-white font-mono truncate">
																				{cmd}
																			</code>
																		</button>
																	))}
																</div>
															)}
													</div>
												</div>
											</div>
										);
									})}
								</div>

								{/* Input Area — while loading, Thinking + Stop replace input + send */}
								<div className="p-3 border-t border-secondary-700">
									{aiLoading ? (
										<div className="flex gap-2">
											<div className="flex-1 flex items-center gap-2 px-3 py-2 bg-secondary-700 border border-secondary-600 rounded-lg">
												<Loader2 className="h-4 w-4 animate-spin text-primary-400" />
												<span className="text-sm text-secondary-400">
													Thinking...
												</span>
											</div>
											<button
												type="button"
												onClick={stopAiAgent}
												className="px-3 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
												title="Stop the agent"
											>
												<OctagonX className="h-4 w-4" />
											</button>
										</div>
									) : (
										<div className="flex gap-2">
											<input
												ref={aiInputRef}
												type="text"
												value={aiInput}
												onChange={(e) => setAiInput(e.target.value)}
												onKeyDown={(e) => {
													if (e.key === "Enter" && !e.shiftKey) {
														e.preventDefault();
														sendAiMessage();
													}
												}}
												placeholder="Ask about the terminal..."
												className="flex-1 px-3 py-2 text-sm bg-secondary-700 border border-secondary-600 rounded-lg text-white placeholder-secondary-400 focus:outline-none focus:ring-2 focus:ring-primary-500"
											/>
											<button
												type="button"
												onClick={sendAiMessage}
												disabled={!aiInput.trim()}
												className="px-3 py-2 bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed"
											>
												<Send className="h-4 w-4" />
											</button>
										</div>
									)}
								</div>
							</div>
						)}
					</div>
				)}

				{/* Status area when not connected - compact */}
				{!isConnected && !isConnecting && (
					<div className="flex-shrink-0 py-4 px-4 flex items-center justify-center border-t border-secondary-700/50 bg-secondary-900/30">
						<div className="flex items-center gap-2.5">
							<TerminalSquare className="h-5 w-5 text-secondary-500 opacity-60" />
							<p className="text-xs text-secondary-400 font-medium">
								Enter credentials above to connect
							</p>
						</div>
					</div>
				)}
			</div>
		);
	}

	// Modal mode - full screen overlay
	return (
		<div className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-50">
			<div className="bg-secondary-900 rounded-lg w-full h-full max-w-[95vw] max-h-[95vh] flex flex-col m-2">
				{/* Header */}
				<div className="flex items-center justify-between p-4 border-b border-secondary-700">
					<div className="flex items-center gap-3">
						<TerminalSquare className="h-5 w-5 text-primary-400" />
						<div>
							<h3 className="text-lg font-semibold text-white">
								SSH Terminal - {host?.friendly_name}
							</h3>
							<p className="text-sm text-secondary-400">
								{host?.ip_address || host?.hostname}
							</p>
						</div>
					</div>
					<div className="flex items-center gap-2">
						{isConnected && (
							<span className="px-2 py-1 text-xs font-medium bg-green-900 text-green-200 rounded">
								Connected
							</span>
						)}
						{isConnecting && (
							<span className="px-2 py-1 text-xs font-medium bg-yellow-900 text-yellow-200 rounded flex items-center gap-1">
								<Loader2 className="h-3 w-3 animate-spin" />
								Connecting...
							</span>
						)}
						{error && (
							<span className="px-2 py-1 text-xs font-medium bg-red-900 text-red-200 rounded">
								Error
							</span>
						)}
						<button
							type="button"
							onClick={handleClose}
							className="text-secondary-400 hover:text-white transition-colors"
						>
							<X className="h-5 w-5" />
						</button>
					</div>
				</div>

				{/* Connection Form (shown when not connected) */}
				{!isConnected && !isConnecting && (
					<div className="p-6 border-b border-secondary-700 bg-secondary-800 flex-shrink-0">
						<div className="max-w-2xl mx-auto space-y-4">
							{error && (
								<div className="p-3 bg-red-900/50 border border-red-700 rounded text-red-200 text-sm">
									{error}
								</div>
							)}

							{/* Connection Mode Toggle */}
							<div className="flex gap-6 mb-1">
								<label className="flex items-center gap-2 cursor-pointer group">
									<input
										type="radio"
										name="connectionMode"
										value="agent"
										checked={sshConfig.connectionMode === "agent"}
										onChange={(e) =>
											setSshConfig({
												...sshConfig,
												connectionMode: e.target.value,
											})
										}
										className="text-primary-600 focus:ring-primary-500"
									/>
									<span className="text-xs font-medium text-secondary-300 group-hover:text-secondary-200 transition-colors">
										Agent Shell
									</span>
								</label>
								<label className="flex items-center gap-2 cursor-pointer group">
									<input
										type="radio"
										name="connectionMode"
										value="direct"
										checked={sshConfig.connectionMode === "direct"}
										onChange={(e) =>
											setSshConfig({
												...sshConfig,
												connectionMode: e.target.value,
											})
										}
										className="text-primary-600 focus:ring-primary-500"
									/>
									<span className="text-xs font-medium text-secondary-300 group-hover:text-secondary-200 transition-colors">
										Direct
									</span>
								</label>
								<label className="flex items-center gap-2 cursor-pointer group">
									<input
										type="radio"
										name="connectionMode"
										value="proxy"
										checked={sshConfig.connectionMode === "proxy"}
										onChange={(e) =>
											setSshConfig({
												...sshConfig,
												connectionMode: e.target.value,
											})
										}
										className="text-primary-600 focus:ring-primary-500"
									/>
									<span className="text-xs font-medium text-secondary-300 group-hover:text-secondary-200 transition-colors">
										Proxy via Agent
									</span>
								</label>
							</div>

							{/* Agent Shell — no credentials; rides the agent's authenticated WebSocket */}
							{sshConfig.connectionMode === "agent" && (
								<div className="p-3 mb-3 bg-primary-900/20 border border-primary-700/30 rounded text-xs text-secondary-300 space-y-3">
									<p>
										The agent opens a shell on the host over its existing
										authenticated connection — no SSH server or credentials
										required. Runs as the agent&apos;s user (root on Linux,
										SYSTEM on Windows).
									</p>
									<button
										type="button"
										onClick={connectSsh}
										className="w-full px-4 py-2 text-sm bg-primary-600 hover:bg-primary-700 text-white font-medium rounded transition-all shadow-sm hover:shadow"
									>
										Connect
									</button>
								</div>
							)}

							{sshConfig.connectionMode !== "agent" && (
								<>
									<div className="grid grid-cols-2 gap-4">
										<div>
											<label className="block text-sm font-medium text-secondary-300 mb-1">
												Username
											</label>
											<input
												type="text"
												value={sshConfig.username}
												onChange={(e) =>
													setSshConfig({
														...sshConfig,
														username: e.target.value,
													})
												}
												onBlur={(e) => saveUsername(e.target.value)}
												autoComplete="username"
												className="w-full px-3 py-2 bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
												placeholder="root"
											/>
										</div>
										<div>
											<label className="block text-sm font-medium text-secondary-300 mb-1">
												Port
											</label>
											<input
												type="number"
												value={sshConfig.port}
												onChange={(e) =>
													setSshConfig({
														...sshConfig,
														port: parseInt(e.target.value, 10) || 22,
													})
												}
												className="w-full px-3 py-2 bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
												placeholder="22"
											/>
										</div>
									</div>
									<div>
										<label className="block text-sm font-medium text-secondary-300 mb-1">
											Password
										</label>
										<input
											type="password"
											value={sshConfig.password}
											onChange={(e) =>
												setSshConfig({ ...sshConfig, password: e.target.value })
											}
											onKeyDown={(e) => {
												if (e.key === "Enter" && sshConfig.password) {
													connectSsh();
												}
											}}
											className="w-full px-3 py-2 bg-secondary-700 border border-secondary-600 rounded text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
											placeholder="Enter SSH password"
										/>
									</div>
									<button
										type="button"
										onClick={connectSsh}
										disabled={!sshConfig.username || !sshConfig.password}
										className="w-full px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white font-medium rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
									>
										Connect
									</button>
								</>
							)}
						</div>
					</div>
				)}

				{/* Connecting indicator */}
				{isConnecting && (
					<div className="p-6 border-b border-secondary-700 bg-secondary-800 flex-shrink-0">
						<div className="max-w-2xl mx-auto flex items-center gap-3">
							<Loader2 className="h-5 w-5 text-primary-400 animate-spin" />
							<span className="text-secondary-300">
								Connecting to SSH server...
							</span>
						</div>
					</div>
				)}

				{/* Terminal Container - Always visible, but takes full height when connected */}
				<div
					className={`p-4 overflow-hidden transition-all duration-300 ${
						isConnected || isConnecting ? "flex-1 min-h-[600px]" : "h-96"
					}`}
				>
					<div
						ref={terminalRef}
						className="w-full h-full bg-black rounded"
						style={{
							minHeight: isConnected || isConnecting ? "100%" : "350px",
						}}
					/>
				</div>
			</div>
		</div>
	);
};

export default SshTerminal;
