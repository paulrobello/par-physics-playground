import type { Material } from "./material";

const patternCache = new WeakMap<
	CanvasRenderingContext2D,
	{ key: string; value: CanvasPattern }
>();

function patternInk(color: string): string {
	if (!/^#[0-9a-f]{6}$/i.test(color)) return "rgba(255, 255, 255, 0.42)";
	const hex = color.slice(1);
	const luminance =
		(0.2126 * parseInt(hex.slice(0, 2), 16) +
			0.7152 * parseInt(hex.slice(2, 4), 16) +
			0.0722 * parseInt(hex.slice(4, 6), 16)) /
		255;
	return luminance > 0.62 ? "rgba(0, 0, 0, 0.42)" : "rgba(255, 255, 255, 0.42)";
}

/** Resolve a material's flat or procedural fill in the caller's user space. */
export function materialFill(
	ctx: CanvasRenderingContext2D,
	color: string,
	pattern: Material["pattern"],
): string | CanvasPattern {
	if (!pattern) return color;
	const key = `${color}:${pattern}`;
	const cached = patternCache.get(ctx);
	if (cached?.key === key) return cached.value;
	const tile = document.createElement("canvas");
	tile.width = 8;
	tile.height = 8;
	const tileCtx = tile.getContext("2d");
	if (!tileCtx) return color;
	tileCtx.fillStyle = color;
	tileCtx.fillRect(0, 0, 8, 8);
	tileCtx.fillStyle = patternInk(color);
	if (pattern === "stripes") {
		tileCtx.beginPath();
		tileCtx.strokeStyle = tileCtx.fillStyle;
		tileCtx.lineWidth = 2;
		for (const offset of [-8, 0, 8]) {
			tileCtx.moveTo(-2, -2 + offset);
			tileCtx.lineTo(10, 10 + offset);
		}
		tileCtx.stroke();
	} else {
		tileCtx.beginPath();
		tileCtx.arc(2, 2, 1.25, 0, Math.PI * 2);
		tileCtx.fill();
		tileCtx.beginPath();
		tileCtx.arc(6, 6, 1.25, 0, Math.PI * 2);
		tileCtx.fill();
	}
	const result = ctx.createPattern(tile, "repeat");
	if (!result) return color;
	patternCache.set(ctx, { key, value: result });
	return result;
}
