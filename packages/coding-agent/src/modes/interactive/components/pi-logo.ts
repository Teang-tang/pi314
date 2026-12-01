import { foregroundAnsi, isAppleTerminalSession, rgbColor } from "@earendil-works/pi-tui";
import { theme } from "../../../theme/theme.ts";

const CORAL = rgbColor(228, 138, 122);
const RESET = "\x1b[0m";

/**
 * The pi314 logo in block style: the word "pi314" drawn as half-block pixels, two terminal lines tall,
 * in the brand coral. Each glyph is four pixel rows of three cells; "█" is a filled cell.
 */
export function piLogoLines(): [string, string] {
	const mode = theme.getColorMode();
	const fg = foregroundAnsi(CORAL, mode);

	const glyphs: Record<string, string[]> = {
		p: ["███", "█ █", "███", "█  "],
		i: [" █ ", "   ", " █ ", " █ "],
		"3": ["███", "  █", " ██", "███"],
		"1": [" █ ", "██ ", " █ ", "███"],
		"4": ["█ █", "█ █", "███", "  █"],
	};
	const word = ["p", "i", "3", "1", "4"];
	const rows = [0, 1, 2, 3].map((row) => word.map((glyph) => glyphs[glyph][row]).join(" "));

	// Two pixel rows become one terminal line: filled/empty pairs map to █, ▀, ▄ or a space.
	const encode = (topRow: number, bottomRow: number): string =>
		Array.from({ length: rows[0].length }, (_, column) => {
			const top = rows[topRow][column] === "█";
			const bottom = rows[bottomRow][column] === "█";
			return top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
		}).join("");

	return [`${fg}${encode(0, 1)}${RESET}`, `${fg}${encode(2, 3)}${RESET}`];
}

/**
 * Whether the terminal renders the half-block logo correctly. Apple Terminal draws gaps between rows and
 * misaligns the half blocks, so it gets the text wordmark instead.
 */
export function supportsPiLogo(): boolean {
	return !isAppleTerminalSession();
}

/** Text fallback for the logo: "pi314". */
export function piWordmark(): string {
	return "pi314";
}
