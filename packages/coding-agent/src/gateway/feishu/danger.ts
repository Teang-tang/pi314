/**
 * Shell-command risk check for the gateway's confirmation gate: only commands
 * that can destroy data, change system state, install software, or publish
 * externally are asked about. This is a best-effort heuristic, not a sandbox.
 */

const DANGEROUS_PATTERNS: RegExp[] = [
	// Destructive file operations.
	/\brm\s+-[a-z]*[rf][a-z]*/i,
	/\brmdir\s+\/s/i,
	/\bdel\s+\/[fs]/i,
	/\btruncate\s+-s\b/i,
	// Disk / filesystem destruction.
	/\bformat\s+[a-z]:/i,
	/\bmkfs\b/i,
	/\bdd\s+if=/i,
	/>\s*\/dev\/(sd|nvme|mmcblk)/i,
	// Privilege and system state.
	/\bsudo\b/i,
	/\bshutdown\b/i,
	/\breboot\b/i,
	/\bchmod\s+-R\s+777\b/i,
	/\bchown\s+-R\b/i,
	/\bstop-computer\b/i,
	/\brestart-computer\b/i,
	/\breg\s+delete\b/i,
	// Remote code execution by piping into a shell.
	/\|\s*(sh|bash|zsh|dash|ksh)\b/i,
	// Publishing / force-pushing.
	/\bgit\s+reset\s+--hard\b/i,
	/\bgit\s+clean\s+-[a-z]*f/i,
	/\bgit\s+push\s+--force(-with-lease)?\b/i,
	/\bnpm\s+publish\b/i,
	/\bnpm\s+(install|i|uninstall|remove)\s+-g\b/i,
	// Writes to credential / sensitive files.
	/>\s*(~\/\.ssh\/authorized_keys|\/etc\/(passwd|sudoers|shadow))\b/i,
	// Persistence.
	/\bcrontab\b/i,
];

/** True when a shell command needs a human decision. Unknown argument shapes are treated as risky. */
export function isDangerousShellCommand(command: unknown): boolean {
	if (typeof command !== "string") return true;
	return DANGEROUS_PATTERNS.some((pattern) => pattern.test(command));
}
