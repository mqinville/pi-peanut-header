/**
 * Peanut header for pi.
 * Static peanut at startup. Click it (fullscreen mode) or run /peanut to open
 * a full-screen 3D view.
 */
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, type TuiMouseEvent, truncateToWidth } from "@earendil-works/pi-tui";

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

export default function (pi: ExtensionAPI) {
	let fine: Point[] | undefined;
	let open = false;

	async function openViewer(ctx: ExtensionContext) {
		if (open || ctx.mode !== "tui") return;
		open = true;
		fine ??= sample(0.012, 0.017);
		const points = fine;

		try {
			await ctx.ui.custom<void>(
				(tui, theme, _keys, done) => {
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

					const timer = setInterval(() => {
						if (drag) return;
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
							const body = draw(points, pose, width, rows - 1, zoom, theme.appearance === "light");
							return [
								...body.map((line) => tint(theme, line)),
								theme.fg("dim", truncateToWidth(pad + help, width, "", true)),
							];
						},
						handleInput(data: string) {
							if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || data === "q") return done();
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
					void openViewer(ctx);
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
