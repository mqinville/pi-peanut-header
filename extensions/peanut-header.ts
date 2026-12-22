/**
 * Peanut header for pi.
 * Static peanut at startup. Click it (fullscreen mode) or run /peanut to open
 * a full-screen 3D view.
 */
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	colorToRgb,
	indexedColor,
	matchesKey,
	type TUI,
	type TuiMouseEvent,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";

type Vec = [number, number, number];
type Mat = [Vec, Vec, Vec];
type Point = { p: Vec; n: Vec };

const RAMP = ".,-~:;=!*#$@";
const LIGHT: Vec = [-0.5, 0.6, -0.62];
const HEADER_W = 30;

// --- Static header sprite: hand-authored pixel-art peanut ---
// One char per pixel. Rendered with half-blocks (2 pixels per terminal cell,
// stacked vertically) so pixels come out roughly square.
// . empty (terminal background)  H highlight  M shell  S shadow  T texture/outline
const SPRITE = [
	"............................",
	"................HMMMMS......",
	"...............MMHMMSST.....",
	"..............HHHMHMMSST....",
	".............MMHMHMMMMSTT...",
	".............MHHHMHMMSSTT...",
	"............MMMHMMMMSSSTT...",
	"............MMHMHMMMMSSTT...",
	"............MMMMMMSSSSSTT...",
	"...........MHMMMMSMSSSTTT...",
	"..........MHMMSMSSSSSTTTT...",
	"......HMMMHMHMMSSSSTTTTT....",
	"....MMMMMMMMMMSSTTTTTTT.....",
	"...MHHHMHMMMMSSTTTTTT.......",
	"..MHMHMHMMMMSSTTTT..........",
	"..HHHHHMHMMSSSSTT...........",
	"..MHMHMMMMSMSSTT............",
	".MHMHMHMMMMSSSTT............",
	".MMMMMMMMMSSSSTT............",
	".SMMMMMMMSMSSTTT............",
	"..SMMMSMSSSSSTTT............",
	"..SSMSMSSSSSTTT.............",
	"...SSSSSSSSTTTT.............",
	"...TSTSSSTTTTT..............",
	".....TTTTTTTT...............",
	".......TTT..................",
];
const PALETTE: Record<string, string> = {
	H: "234;210;164", // #EAD2A4
	M: "207;165;109", // #CFA56D
	S: "153;101;55", // #996537
	T: "88;57;31", // #58391F
};
const SPRITE_W = SPRITE[0].length;
const SPRITE_PAD = Math.floor((HEADER_W - SPRITE_W) / 2);
const HEADER_H = SPRITE.length / 2;

function spriteLines(): string[] {
	const lines: string[] = [];
	for (let y = 0; y < SPRITE.length; y += 2) {
		let line = " ".repeat(SPRITE_PAD);
		for (let x = 0; x < SPRITE_W; x++) {
			const top = PALETTE[SPRITE[y][x]];
			const bot = PALETTE[SPRITE[y + 1][x]];
			if (!top && !bot) line += " ";
			else if (!bot) line += `\x1b[38;2;${top}m▀\x1b[39m`;
			else if (!top) line += `\x1b[38;2;${bot}m▄\x1b[39m`;
			else if (top === bot) line += `\x1b[38;2;${top}m█\x1b[39m`;
			else line += `\x1b[38;2;${top};48;2;${bot}m▀\x1b[39;49m`;
		}
		lines.push(line);
	}
	return lines;
}

// --- Shape: a surface of revolution with a pinched waist and a dimpled shell ---

function surface(u: number, v: number): Vec {
	const c = Math.cos(u);
	const r =
		Math.sin(u) *
		(1 - 0.32 * Math.exp(-((c / 0.28) ** 2))) *
		(1 + 0.07 * c) *
		(1 + 0.035 * Math.sin(11 * u) * Math.sin(9 * v));
	return [r * Math.cos(v), -1.9 * c, r * Math.sin(v)];
}

function sample(du: number, dv: number): Point[] {
	const points: Point[] = [];
	const e = 0.001;
	for (let u = 0.01; u < Math.PI; u += du) {
		for (let v = 0; v < Math.PI * 2; v += dv) {
			const p = surface(u, v);
			const a = surface(u + e, v);
			const b = surface(u, v + e);
			const s: Vec = [a[0] - p[0], a[1] - p[1], a[2] - p[2]];
			const t: Vec = [b[0] - p[0], b[1] - p[1], b[2] - p[2]];
			const n: Vec = [s[1] * t[2] - s[2] * t[1], s[2] * t[0] - s[0] * t[2], s[0] * t[1] - s[1] * t[0]];
			const len = Math.hypot(...n) || 1;
			points.push({ p, n: [n[0] / len, n[1] / len, n[2] / len] });
		}
	}
	return points;
}

// --- Rotation ---

const rotX = (a: number): Mat => [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
const rotY = (a: number): Mat => [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]];
const rotZ = (a: number): Mat => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const apply = (m: Mat, v: Vec): Vec => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
const mul = (a: Mat, b: Mat): Mat =>
	a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j])) as Mat;
const startPose = () => mul(rotZ(-0.75), rotX(0.25));

// --- Rendering ---

function draw(points: Point[], m: Mat, w: number, h: number, zoom: number, light: boolean): string[] {
	const out = new Array<string>(w * h).fill(" ");
	const depth = new Float32Array(w * h);
	// Terminal cells are about twice as tall as they are wide.
	const k = Math.min(w / 2, h) * 2.6 * zoom;
	// On a light background a dense glyph reads as dark, so flip the ramp.
	const ramp = light ? [...RAMP].reverse().join("") : RAMP;
	for (const { p, n } of points) {
		const q = apply(m, p);
		const d = 1 / (q[2] + 6);
		const x = Math.round(w / 2 + k * q[0] * d);
		const y = Math.round(h / 2 - k * 0.5 * q[1] * d);
		if (x < 0 || x >= w || y < 0 || y >= h) continue;
		const i = x + y * w;
		if (d <= depth[i]) continue;
		depth[i] = d;
		const lum = dot(apply(m, n), LIGHT);
		out[i] = ramp[Math.max(0, Math.min(ramp.length - 1, Math.floor(lum * ramp.length)))];
	}
	return Array.from({ length: h }, (_, y) => out.slice(y * w, (y + 1) * w).join(""));
}

const tint = (theme: Theme, s: string) =>
	`\x1b[38;2;${theme.appearance === "light" ? "138;90;30" : "230;184;115"}m${s}\x1b[39m`;
const TINT_DARK: RGB = [230, 184, 115];
const TINT_LIGHT: RGB = [138, 90, 30];

// --- Particle transition: small sprite <-> 3D peanut ---
// Timing and the screen dissolve follow pi's own logo easter egg (easter-egg-3d.js).

type RGB = [number, number, number];
/** Top-left terminal cell of the sprite (its first non-padding column). */
type Origin = { col: number; row: number };
type Cell = {
	text: string;
	width: number;
	/** Resolved colors, for fading. */
	fg: RGB;
	bg?: RGB;
	/** The original SGR parameters, so the first frame is exactly what was on screen. */
	rawFg: string;
	rawBg: string;
	attrs: string;
	delay: number;
	ink: number;
	seed: number;
};
type Particle = {
	/** Start and end, in square units: x in columns, y in half-rows. */
	sx: number;
	sy: number;
	tx: number;
	ty: number;
	from: RGB;
	glyph: string;
	delay: number;
	/** Local progress at which the pixel turns into its ASCII glyph. */
	morph: number;
	swirl: number;
	bulge: number;
};
type Scene = {
	width: number;
	height: number;
	cells: Cell[][];
	particles: Particle[];
	src: [number, number];
	dst: [number, number];
	/** Size ratio target/source, for a geometric zoom like pi's. */
	ratio: number;
};

const FRAME_MS = 1000 / 30;
const FLY_START = 0.1;
const FLY_DURATION = 1.3;
const OPEN_END = FLY_START + FLY_DURATION;
const EXIT_DURATION = 1.1;
const STAGGER = 0.3;
const SWIRL = 1.8;
const START_SCALE = 0.1;
const DUST_DURATION = 0.35;
const WAVE_SPREAD = 0.55;
const WAVE_JITTER = 0.12;
const BACKGROUND_FADE = 0.5;
const HELP_REVEAL = 0.4;
const DOT_BITS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80];
const SPRITE_RGB: Record<string, RGB> = Object.fromEntries(
	Object.entries(PALETTE).map(([k, v]) => [k, v.split(";").map(Number) as RGB]),
);

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v: number) => {
	const t = clamp01(v);
	return t * t * t * (t * (t * 6 - 15) + 10);
};
const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const pack = (c: RGB) => (Math.round(c[0]) << 16) | (Math.round(c[1]) << 8) | Math.round(c[2]);
function hash(value: number) {
	let x = Math.imul(value ^ 0x9e3779b9, 0x85ebca6b);
	x ^= x >>> 13;
	x = Math.imul(x, 0xc2b2ae35);
	x ^= x >>> 16;
	return (x >>> 0) / 0x100000000;
}
const toRGB = (c: Parameters<typeof colorToRgb>[0]): RGB => {
	const { r, g, b } = colorToRgb(c);
	return [r, g, b];
};
const glyphInk = (text: string, seed: number) =>
	text.trim() === "" ? 0 : /^[.,:;'`\-_·]$/.test(text) ? 2 : /^[\u2500-\u257f]$/.test(text) ? 3 : 4 + Math.floor(seed * 3);

const segmenter = new Intl.Segmenter();

/**
 * Rendered lines -> cells with resolved colors, keeping the original SGR too. Non-SGR escapes (OSC, APC, cursor)
 * are skipped. `palette` is the terminal's reported ANSI 0-15, when it reported them.
 */
function parseScreen(
	lines: readonly string[],
	width: number,
	foreground: RGB,
	background: RGB,
	palette?: readonly RGB[],
): Cell[][] {
	const indexed = (n: number): RGB => palette?.[n] ?? toRGB(indexedColor(n));
	return lines.map((line) => {
		const cells: Cell[] = [];
		let fg: RGB | undefined;
		let bg: RGB | undefined;
		let rawFg = "39";
		let rawBg = "49";
		const attrs = new Set<number>();
		const applySgr = (params: string) => {
			const codes = params === "" ? ["0"] : params.split(";");
			for (let i = 0; i < codes.length; i++) {
				const parts = codes[i].split(":").map((p) => Number.parseInt(p, 10));
				const code = parts[0] || 0;
				if (code === 38 || code === 48) {
					let args: number[];
					if (parts.length > 1) args = parts.slice(1).filter((p) => !Number.isNaN(p));
					else {
						const kind = Number.parseInt(codes[i + 1] ?? "", 10);
						const count = kind === 5 ? 2 : kind === 2 ? 4 : 1;
						args = codes.slice(i + 1, i + 1 + count).map((p) => Number.parseInt(p, 10));
						i += count;
					}
					let color: RGB | undefined;
					let raw = "";
					if (args[0] === 5 && args[1] !== undefined) {
						color = indexed(args[1]);
						raw = `${code};5;${args[1]}`;
					} else if (args[0] === 2 && args.length >= 4) {
						color = [args[1], args[2], args[3]];
						raw = `${code};2;${args[1]};${args[2]};${args[3]}`;
					}
					if (color && code === 38) [fg, rawFg] = [color, raw];
					else if (color) [bg, rawBg] = [color, raw];
				} else if (code === 0) {
					fg = bg = undefined;
					[rawFg, rawBg] = ["39", "49"];
					attrs.clear();
				} else if (code === 1 || code === 2 || code === 3 || code === 4 || code === 7 || code === 9) attrs.add(code);
				else if (code === 21 || code === 22) attrs.delete(1), attrs.delete(2);
				else if (code === 23 || code === 24 || code === 27 || code === 29) attrs.delete(code - 20);
				else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
					fg = indexed(code < 90 ? code - 30 : code - 82);
					rawFg = String(code);
				} else if (code === 39) [fg, rawFg] = [undefined, "39"];
				else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
					bg = indexed(code < 100 ? code - 40 : code - 92);
					rawBg = String(code);
				} else if (code === 49) [bg, rawBg] = [undefined, "49"];
			}
		};
		const pushText = (text: string) => {
			for (const { segment } of segmenter.segment(text)) {
				const w = visibleWidth(segment);
				if (w === 0 || cells.length + w > width) continue;
				let cellFg = fg ?? foreground;
				let cellBg = bg;
				if (attrs.has(7)) {
					cellFg = bg ?? background;
					cellBg = fg ?? foreground;
				}
				if (attrs.has(2)) cellFg = mix(cellFg, cellBg ?? background, 0.4);
				const cell: Cell = {
					text: segment,
					width: w,
					fg: cellFg,
					bg: cellBg,
					rawFg,
					rawBg,
					attrs: [...attrs].sort().join(";"),
					delay: 0,
					ink: 0,
					seed: 0,
				};
				cells.push(cell);
				if (w === 2) cells.push({ ...cell, text: "", width: 0 });
			}
		};
		let i = 0;
		while (i < line.length) {
			const esc = line.indexOf("\x1b", i);
			if (esc === -1) {
				pushText(line.slice(i));
				break;
			}
			if (esc > i) pushText(line.slice(i, esc));
			const kind = line[esc + 1];
			if (kind === "[") {
				let end = esc + 2;
				while (end < line.length && (line.charCodeAt(end) < 0x40 || line.charCodeAt(end) > 0x7e)) end++;
				if (line[end] === "m") applySgr(line.slice(esc + 2, end));
				i = end + 1;
			} else if (kind === "]" || kind === "_" || kind === "P" || kind === "^") {
				const bell = line.indexOf("\x07", esc + 2);
				const st = line.indexOf("\x1b\\", esc + 2);
				if (bell === -1 && st === -1) break;
				i = bell !== -1 && (st === -1 || bell < st) ? bell + 1 : st + 2;
			} else i = esc + 2;
		}
		return cells;
	});
}

/** The sprite's cells as the header draws them: [column, row, glyph, foreground]. */
const SPRITE_CELLS = (() => {
	const out: [number, number, string, RGB][] = [];
	for (let y = 0; y < SPRITE.length; y += 2) {
		for (let x = 0; x < SPRITE_W; x++) {
			const top = SPRITE_RGB[SPRITE[y][x]];
			const bot = SPRITE_RGB[SPRITE[y + 1][x]];
			if (!top && !bot) continue;
			out.push([x, y / 2, !bot ? "▀" : !top ? "▄" : top === bot ? "█" : "▀", top ?? bot]);
		}
	}
	return out;
})();

/** Where the header sprite is on screen, even partly scrolled off the top. Undefined when it is not visible. */
function findIcon(cells: Cell[][], width: number): Origin | undefined {
	const same = (a: RGB, b: RGB) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
	for (let row = -(HEADER_H - 3); row < cells.length; row++) {
		for (let col = 0; col + SPRITE_W <= width; col++) {
			let visibleRows = 0;
			let ok = true;
			let lastRow = -1;
			for (const [x, y, glyph, fg] of SPRITE_CELLS) {
				const r = row + y;
				if (r < 0) continue;
				const cell = cells[r]?.[col + x];
				if (!cell || cell.text !== glyph || !same(cell.fg, fg)) {
					ok = false;
					break;
				}
				if (r !== lastRow) visibleRows++;
				lastRow = r;
			}
			if (ok && visibleRows >= 3) return { col, row };
		}
	}
	return undefined;
}

/** Screen cells with the dust wave's timing; the sprite's own cells are cleared, the particles replace them. */
function prepareCells(
	screen: readonly string[],
	width: number,
	height: number,
	origin: Origin | undefined,
	fg: RGB,
	bg: RGB,
	palette?: readonly RGB[],
) {
	const cells = parseScreen(screen.slice(0, height), width, fg, bg, palette);
	const cx = origin ? origin.col + SPRITE_W / 2 : width / 2;
	const cy = origin ? origin.row + HEADER_H / 2 : height / 2;
	const farthest = Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy) * 2) || 1;
	for (let row = 0; row < cells.length; row++) {
		const line = cells[row];
		for (let col = 0; col < line.length; col++) {
			const cell = line[col];
			const owner = cell.width === 0 ? line[col - 1] : cell;
			const seed = hash(row * 65_537 + col);
			cell.delay =
				cell.width === 0
					? owner.delay
					: FLY_START + (Math.hypot(col - cx, (row - cy) * 2) / farthest) * WAVE_SPREAD + seed * WAVE_JITTER;
			cell.seed = row * 65_537 + col;
			cell.ink = glyphInk(owner.text, seed);
		}
	}
	if (origin) {
		for (let row = Math.max(0, origin.row); row < origin.row + HEADER_H; row++) {
			for (let col = origin.col; col < origin.col + SPRITE_W; col++) {
				const cell = cells[row]?.[col];
				if (cell) Object.assign(cell, { text: " ", width: 1, ink: 0, bg: undefined, rawBg: "49", attrs: "" });
			}
		}
	}
	return cells;
}

/**
 * Particles from the sprite's pixels to the characters of a 3D frame. Every target character gets one particle,
 * from the sprite pixel at the same relative place; leftover pixels get one too, so both ends are fully covered.
 */
function buildParticles(frame: string[], width: number, height: number, origin: Origin | undefined) {
	const sources: { x: number; y: number; color: RGB }[] = [];
	for (let py = 0; py < SPRITE.length; py++) {
		for (let px = 0; px < SPRITE_W; px++) {
			const color = SPRITE_RGB[SPRITE[py][px]];
			if (!color) continue;
			sources.push(
				origin
					? { x: origin.col + px, y: origin.row * 2 + py, color }
					: {
							x: width / 2 + (px - SPRITE_W / 2) * START_SCALE,
							y: height - 1 + (py - SPRITE.length / 2) * START_SCALE,
							color,
						},
			);
		}
	}
	const targets: { x: number; y: number; glyph: string }[] = [];
	frame.forEach((line, y) => {
		for (let x = 0; x < line.length; x++) if (line[x] !== " ") targets.push({ x, y: y * 2 + 0.5, glyph: line[x] });
	});
	if (targets.length === 0) targets.push({ x: width / 2, y: height - 1, glyph: "" });
	const box = (pts: { x: number; y: number }[]) => {
		let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
		for (const { x, y } of pts) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
		return { x0, y0, w: Math.max(1e-6, x1 - x0), h: Math.max(1e-6, y1 - y0) };
	};
	const sb = box(sources);
	const tb = box(targets);
	const sn = sources.map((s) => [(s.x - sb.x0) / sb.w, (s.y - sb.y0) / sb.h]);
	const tn = targets.map((t) => [(t.x - tb.x0) / tb.w, (t.y - tb.y0) / tb.h]);
	const nearest = (p: number[], list: number[][]) => {
		let best = 0;
		let bestD = Infinity;
		for (let i = 0; i < list.length; i++) {
			const d = (list[i][0] - p[0]) ** 2 + (list[i][1] - p[1]) ** 2;
			if (d < bestD) [best, bestD] = [i, d];
		}
		return best;
	};
	const src: [number, number] = [sb.x0 + sb.w / 2, sb.y0 + sb.h / 2];
	const dst: [number, number] = [tb.x0 + tb.w / 2, tb.y0 + tb.h / 2];
	const reach = Math.hypot(sb.w, sb.h) / 2;
	const particles: Particle[] = [];
	const add = (si: number, ti: number) => {
		const s = sources[si];
		const t = targets[ti];
		const n = particles.length;
		const out = Math.hypot(s.x - src[0], s.y - src[1]) / (reach || 1);
		particles.push({
			sx: s.x,
			sy: s.y,
			tx: t.x,
			ty: t.y,
			from: s.color,
			glyph: t.glyph,
			// The icon crumbles from its middle outward, with some grain.
			delay: FLY_START + STAGGER * (0.45 * clamp01(out) + 0.55 * hash(n * 3 + 1)),
			morph: 0.3 + 0.45 * hash(n * 3 + 2),
			swirl: 0.7 + 0.6 * hash(n * 3 + 3),
			bulge: 0.15 + 0.35 * hash(n * 7 + 5),
		});
	};
	const used = new Uint8Array(sources.length);
	tn.forEach((p, ti) => {
		const si = nearest(p, sn);
		used[si] = 1;
		add(si, ti);
	});
	sn.forEach((p, si) => used[si] || add(si, nearest(p, tn)));
	const ratio = Math.max(1e-3, Math.hypot(tb.w, tb.h) / Math.max(1e-3, Math.hypot(sb.w, sb.h)));
	return { particles, src, dst, ratio };
}

/**
 * One frame of the transition at time `t` (0 = icon on the intact screen, OPEN_END = the 3D frame the particles
 * were built for, with the screen dissolved).
 */
function renderTransition(
	scene: Scene,
	t: number,
	tintRgb: RGB,
	background: RGB,
	help: { text: string; start: number; fg: string; attrs: string },
) {
	const { width, height, cells, particles, src, dst, ratio } = scene;
	const pix = new Int32Array(width * height * 2).fill(-1);
	const glyphs = new Array<string | undefined>(width * height);
	const glyphColor = new Int32Array(width * height);
	for (const p of particles) {
		const e = smooth((t - p.delay) / (OPEN_END - p.delay));
		// Center moves linearly, size grows geometrically, as in pi.
		const grow = Math.abs(ratio - 1) < 1e-3 ? e : (ratio ** e - 1) / (ratio - 1);
		const rx = p.sx - src[0] + (p.tx - dst[0] - (p.sx - src[0])) * grow;
		const ry = p.sy - src[1] + (p.ty - dst[1] - (p.sy - src[1])) * grow;
		// Swirl and spread out mid-flight; both are zero at either end, so the start and landing are exact.
		const lift = Math.sin(Math.PI * e);
		const a = SWIRL * p.swirl * lift;
		const s = 1 + p.bulge * lift;
		const x = src[0] + (dst[0] - src[0]) * e + (rx * Math.cos(a) - ry * Math.sin(a)) * s;
		const y = src[1] + (dst[1] - src[1]) * e + (rx * Math.sin(a) + ry * Math.cos(a)) * s;
		if (e >= p.morph && e > 0) {
			if (!p.glyph) continue;
			const cx = Math.round(x);
			const cy = Math.round((y - 0.5) / 2);
			if (cx < 0 || cx >= width || cy < 0 || cy >= height) continue;
			glyphs[cy * width + cx] = p.glyph;
			glyphColor[cy * width + cx] = pack(mix(p.from, tintRgb, smooth((e - p.morph) / (1 - p.morph))));
		} else {
			const px = Math.round(x);
			const py = Math.round(y);
			if (px < 0 || px >= width || py < 0 || py >= height * 2) continue;
			pix[py * width + px] = pack(p.from);
		}
	}

	const rgb = (key: number, bg = false) => `${bg ? 48 : 38};2;${(key >> 16) & 255};${(key >> 8) & 255};${key & 255}`;
	// Fades too small to see keep the original codes.
	const backgroundFade = smooth(t / BACKGROUND_FADE) < 0.002 ? 0 : smooth(t / BACKGROUND_FADE);
	const textFade = smooth(t / 0.6) * 0.3 < 0.002 ? 0 : smooth(t / 0.6) * 0.3;
	const frame = Math.floor(t * 14);
	const shown = Math.round(help.text.length * smooth((t - (OPEN_END - HELP_REVEAL)) / HELP_REVEAL));
	const lines: string[] = [];
	for (let row = 0; row < height; row++) {
		const line = cells[row] ?? [];
		let out = "";
		let curFg = "39";
		let curBg = "49";
		let curAttrs = "";
		const emit = (text: string, fg: string, bg: string, attrs = "") => {
			if (attrs !== curAttrs) {
				out += `\x1b[22;23;24;27;29${attrs ? `;${attrs}` : ""}m`;
				curAttrs = attrs;
			}
			if (fg !== curFg && text !== " ") {
				out += `\x1b[${fg}m`;
				curFg = fg;
			}
			if (bg !== curBg) {
				out += `\x1b[${bg}m`;
				curBg = bg;
			}
			out += text;
		};
		const hit = (col: number) =>
			glyphs[row * width + col] !== undefined || pix[row * 2 * width + col] >= 0 || pix[(row * 2 + 1) * width + col] >= 0;
		for (let col = 0; col < width; col++) {
			const i = row * width + col;
			const cell = line[col];
			// Untouched cells keep their original codes until the fade starts, so the first frame is exactly the screen.
			const bg = !cell?.bg
				? "49"
				: backgroundFade === 0
					? cell.rawBg
					: backgroundFade < 1
						? rgb(pack(mix(cell.bg, background, backgroundFade)), true)
						: "49";
			if (row === height - 1 && shown > 0 && col >= help.start && col < help.start + shown) {
				emit(help.text[col - help.start], help.fg, bg, help.attrs);
				continue;
			}
			const glyph = glyphs[i];
			if (glyph !== undefined) {
				emit(glyph, rgb(glyphColor[i]), bg);
				continue;
			}
			const top = pix[row * 2 * width + col];
			const bot = pix[(row * 2 + 1) * width + col];
			if (top >= 0 || bot >= 0) {
				if (top >= 0 && bot >= 0) top === bot ? emit("█", rgb(top), bg) : emit("▀", rgb(top), rgb(bot, true));
				else if (top >= 0) emit("▀", rgb(top), bg);
				else emit("▄", rgb(bot), bg);
				continue;
			}
			if (!cell) {
				emit(" ", "39", bg);
				continue;
			}
			const dust = (t - cell.delay) / DUST_DURATION;
			const whole = dust < 0 && (cell.width === 1 || (cell.width === 2 && col + 1 < width && !hit(col + 1)));
			if (whole) {
				if (textFade === 0) emit(cell.text, cell.rawFg, bg, cell.attrs);
				else
					emit(
						cell.text,
						rgb(pack(mix(cell.fg, background, textFade))),
						bg,
						cell.attrs.replace(/(^|;)[27](?=;|$)/g, "").replace(/^;/, ""),
					);
				if (cell.width === 2) col++;
				continue;
			}
			const dots = dust < 0 ? cell.ink : Math.round(cell.ink * (1 - clamp01(dust)));
			if (dots <= 0) {
				emit(" ", "39", bg);
				continue;
			}
			// A few braille dots that change several times a second, so the dust shimmers.
			let bits = 0;
			for (let placed = 0, attempt = 0; placed < dots && attempt < 32; attempt++) {
				const bit = DOT_BITS[Math.floor(hash(cell.seed * 7919 + frame * 131 + attempt) * 8)];
				if (bits & bit) continue;
				bits |= bit;
				placed++;
			}
			const fade = textFade + (1 - textFade) * clamp01(dust) ** 0.8;
			emit(String.fromCharCode(0x2800 + bits), rgb(pack(mix(cell.fg, background, fade))), bg);
		}
		lines.push(`${out}\x1b[0m`);
	}
	return lines;
}

export default function (pi: ExtensionAPI) {
	let fine: Point[] | undefined;
	let open = false;

	/** `clicked`: where the sprite is on screen, known from the click. Otherwise it is looked up on screen. */
	async function openViewer(ctx: ExtensionContext, clicked?: Origin) {
		if (open || ctx.mode !== "tui") return;
		open = true;
		fine ??= sample(0.012, 0.017);
		const points = fine;

		try {
			await ctx.ui.custom<void>(
				async (tui, theme, _keys, done) => {
					// The screen as it is now, before the overlay covers it. Only the fullscreen TUI keeps one; elsewhere the
					// overlay starts on a blank screen.
					const screenTui = tui as TUI & { getScreenLines?: () => string[] };
					const screen = typeof screenTui.getScreenLines === "function" ? screenTui.getScreenLines() : [];
					const light = theme.appearance === "light";
					// Fading needs the terminal's real default colors; the theme only knows its own.
					type Rgb = { r: number; g: number; b: number };
					const reported: { foreground?: Rgb; background?: Rgb; palette?: Rgb[] } = await tui
						.queryTerminalColors({ timeoutMs: 100 })
						.catch(() => ({}));
					const rgbOf = (c: Rgb | undefined, fallback: RGB): RGB => (c ? [c.r, c.g, c.b] : fallback);
					const foreground = rgbOf(reported.foreground, light ? [30, 30, 30] : [220, 220, 220]);
					const background = rgbOf(reported.background, light ? [255, 255, 255] : [0, 0, 0]);
					const tintRgb = light ? TINT_LIGHT : TINT_DARK;
					const palette = reported.palette?.map((c) => rgbOf(c, [0, 0, 0]));
					// The help line's own codes, so it appears in the same color it has once the peanut lands.
					const dim = parseScreen([theme.fg("dim", "x")], 1, foreground, background)[0]?.[0];
					const origin =
						clicked ??
						(screen.length
							? findIcon(parseScreen(screen, tui.terminal.columns, foreground, background, palette), tui.terminal.columns)
							: undefined);

					let pose = startPose();
					let zoom = 1;
					let spinning = true;
					let drag: { x: number; y: number } | undefined;
					// Leftover momentum from a flick, in radians per frame.
					let vx = 0;
					let vy = 0;

					const turn = (yaw: number, pitch: number) => {
						pose = mul(mul(rotY(yaw), rotX(pitch)), pose);
					};

					// open: particles fly in; spin: the 3D viewer; close: particles fly back to the icon.
					let phase: "open" | "spin" | "close" = "open";
					const openedAt = performance.now();
					let closing: { at: number; from: number; duration: number } | undefined;
					/** The 3D frame the particles connect the icon to: the first spin frame, or the frame when closing. */
					let landing = { pose: startPose(), zoom: 1 };
					let scene: Scene | undefined;
					let lastRender = performance.now();
					let finished = false;
					/** The closing frame at t = 0 (the screen exactly as it was) has been drawn. */
					let shownFinal = false;
					let frames: ReturnType<typeof setInterval> | undefined;

					const elapsed = (since: number) => (performance.now() - since) / 1000;
					const closeProgress = () => (closing ? clamp01(elapsed(closing.at) / closing.duration) : 0);
					const timeline = () =>
						closing ? closing.from * (1 - closeProgress()) : Math.min(OPEN_END, elapsed(openedAt));
					const stopFrames = () => {
						if (frames) clearInterval(frames);
						frames = undefined;
					};
					const finish = () => {
						stopFrames();
						if (finished) return;
						finished = true;
						done();
					};
					const land = () => {
						if (phase === "open" && elapsed(openedAt) >= OPEN_END) {
							phase = "spin";
							scene = undefined;
							stopFrames();
						}
					};
					const startFrames = () => {
						frames ??= setInterval(() => {
							// Also stop when no longer rendered, e.g. when pi hides all overlays.
							if (performance.now() - lastRender > 1000) return finish();
							if (phase === "close" && closeProgress() >= 1) {
								// Draw the screen exactly as it was for one frame, then hand back to it.
								if (shownFinal) return finish();
								return tui.requestRender();
							}
							land();
							tui.requestRender();
						}, FRAME_MS);
						frames.unref?.();
					};
					startFrames();

					/** Play the way back from where things are now. A second call skips it. */
					const close = () => {
						if (phase === "close") return finish();
						if (phase === "open") {
							const from = Math.min(OPEN_END, elapsed(openedAt));
							closing = { at: performance.now(), from, duration: Math.max(0.2, (EXIT_DURATION * from) / OPEN_END) };
						} else {
							landing = { pose, zoom };
							scene = undefined;
							drag = undefined;
							vx = vy = 0;
							closing = { at: performance.now(), from: OPEN_END, duration: EXIT_DURATION };
						}
						phase = "close";
						startFrames();
						tui.requestRender();
					};

					const timer = setInterval(() => {
						if (phase !== "spin" || drag) return;
						const moving = Math.abs(vx) + Math.abs(vy) > 0.001;
						if (!spinning && !moving) return;
						turn(vx + (spinning ? 0.018 : 0), vy);
						vx *= 0.92;
						vy *= 0.92;
						tui.requestRender();
					}, 40);

					const changed = () => tui.requestRender();

					return {
						render(width: number): string[] {
							const rows = Math.max(3, tui.terminal.rows);
							const help = "drag/arrows: rotate  wheel/+-: zoom  space: pause  r: reset  esc: close";
							const pad = " ".repeat(Math.max(0, Math.floor((width - help.length) / 2)));
							lastRender = performance.now();
							land();
							if (phase !== "spin") {
								// Built for this size; a resize rebuilds it and the transition carries on from the same time.
								if (!scene || scene.width !== width || scene.height !== rows) {
									const frame = draw(points, landing.pose, width, rows - 1, landing.zoom, light);
									scene = {
										width,
										height: rows,
										cells: prepareCells(screen, width, rows, origin, foreground, background, palette),
										...buildParticles(frame, width, rows, origin),
									};
								}
								if (phase === "close" && closeProgress() >= 1) shownFinal = true;
								const helpText = truncateToWidth(pad + help, width, "", true);
								const start = helpText.length - helpText.trimStart().length;
								return renderTransition(scene, timeline(), tintRgb, background, {
									text: helpText.slice(start).trimEnd(),
									start,
									fg: dim?.rawFg ?? "39",
									attrs: dim?.attrs ?? "",
								});
							}
							const body = draw(points, pose, width, rows - 1, zoom, theme.appearance === "light");
							return [
								...body.map((line) => tint(theme, line)),
								theme.fg("dim", truncateToWidth(pad + help, width, "", true)),
							];
						},
						handleInput(data: string) {
							if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || data === "q") return close();
							if (phase !== "spin") return;
							if (matchesKey(data, "left")) turn(0.15, 0);
							else if (matchesKey(data, "right")) turn(-0.15, 0);
							else if (matchesKey(data, "up")) turn(0, 0.15);
							else if (matchesKey(data, "down")) turn(0, -0.15);
							else if (data === "+" || data === "=") zoom = Math.min(2.5, zoom * 1.1);
							else if (data === "-") zoom = Math.max(0.4, zoom / 1.1);
							else if (matchesKey(data, "space")) spinning = !spinning;
							else if (data === "r") {
								pose = startPose();
								zoom = 1;
								spinning = true;
								vx = vy = 0;
							} else return;
							changed();
						},
						handleMouse(event: TuiMouseEvent) {
							if (phase !== "spin") return { handled: true, render: false };
							if (event.type === "wheel") {
								const up = (event.wheelDelta ?? 0) < 0;
								zoom = up ? Math.min(2.5, zoom * 1.06) : Math.max(0.4, zoom / 1.06);
								return { handled: true };
							}
							if (event.type === "press" && event.button === "left") {
								drag = { x: event.screenX, y: event.screenY };
								vx = vy = 0;
								return { capture: true, focus: true };
							}
							if (event.type === "drag" && drag) {
								vx = -(event.screenX - drag.x) * 0.04;
								vy = -(event.screenY - drag.y) * 0.08;
								turn(vx, vy);
								drag = { x: event.screenX, y: event.screenY };
								return { handled: true };
							}
							if (event.type === "release") drag = undefined;
							return { handled: true, render: false };
						},
						invalidate() {},
						dispose() {
							clearInterval(timer);
							stopFrames();
							finished = true;
						},
					};
				},
				{ overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" } },
			);
		} finally {
			open = false;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setHeader((_tui, theme) => {
			const art = spriteLines();
			return {
				render(width: number): string[] {
					return [
						...art.map((line) => truncateToWidth(line, width, "")),
						theme.fg("dim", truncateToWidth("  click the peanut  /peanut", width)),
						"",
					];
				},
				handleMouse(event: TuiMouseEvent) {
					if (event.type !== "click" || event.button !== "left") return undefined;
					if (event.x < SPRITE_PAD || event.x >= SPRITE_PAD + SPRITE_W || event.y >= HEADER_H) return undefined;
					// The component's top-left on screen, from the click, then the sprite's own column.
					void openViewer(ctx, { col: event.screenX - event.x + SPRITE_PAD, row: event.screenY - event.y });
					return { handled: true };
				},
				invalidate() {},
			};
		});
	});

	pi.registerCommand("peanut", {
		description: "Spin the 3D peanut full screen",
		handler: async (_args, ctx) => openViewer(ctx),
	});
}
