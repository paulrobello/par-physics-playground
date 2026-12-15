/**
 * Canvas2D frame loop: background fill plus a camera-transformed world layer
 * (soft zoom-faded grid and a distinct ground line). The sim clock is fed from
 * the frame flow via the `onFrame` option. Bodies draw from the live scene
 * view each frame (material fill, soft shadow, hover/selection accents, draw
 * preview). Hot path note: the per-body draw closure and snapshot reads
 * allocate per frame; the loop stays comfortably at 60 fps in practice, but
 * "allocation-free" is not a property this file guarantees.
 */

import type { Camera } from "./lib/camera";
import type { LabelFont, LabelTextAlign } from "./lib/document";
import {
	formatSweptAngle,
	GIZMO_ARC_LABEL_FONT_PX,
	GIZMO_CORNER_HALF_PX,
	GIZMO_RING_RADIUS_PX,
	type GizmoGeom,
	type GizmoRotationState,
	gizmoArcLabelPos,
	gizmoArcRadius,
	gizmoArcSweep,
	gizmoCornerX,
	gizmoCornerY,
	gizmoRingX,
	gizmoRingY,
} from "./lib/gizmo";
import type { JointType } from "./lib/joint";
import { jointGlyphRadius } from "./lib/joint";
import type { Material } from "./lib/material";
import { materialFill } from "./lib/material-fill";
import {
	DEFAULT_GRID_SIZE,
	type DrawPreview,
	effectiveLabelFontSize,
	labelBounds,
} from "./lib/tools";
import type { BodyShape } from "./lib/world";

/** Read-only view the renderer draws from, wired up in main.ts. */
export interface SceneView {
	forEachBody(
		fn: (
			id: string,
			shape: BodyShape,
			x: number,
			y: number,
			rot: number,
			isStatic: boolean,
			/** Resolved material fill color (ink fallback, dynamic bodies only). */
			color: string,
			/** Optional procedural material fill pattern. */
			pattern: Material["pattern"],
			/** Runtime fire state (flammable.ts): true draws the flame glyph. */
			burning: boolean,
			/**
			 * Melt shrink cue (melting.ts): 1 = full size; below 1 the body
			 * draws scaled down over the melt window's final second. The
			 * collider keeps its true size — the cue is render-only.
			 */
			meltScale: number,
		) => void,
	): void;
	/** Non-physical labels, in document order (drawn above bodies). */
	forEachLabel(
		fn: (
			id: string,
			x: number,
			y: number,
			rot: number,
			text: string,
			/** World-unit size override; undefined renders at the zoom-adaptive default. */
			size: number | undefined,
			/** Font family override; undefined is the sans default. */
			font: LabelFont | undefined,
			/** Alignment at the anchor point; undefined is left. */
			align: LabelTextAlign | undefined,
		) => void,
	): void;
	/** Joints with their live anchor positions, in document order. */
	forEachJoint(
		fn: (
			id: string,
			jointType: string,
			wx: number,
			wy: number,
			/** Motor running state (true for non-motor types). */
			motorOn: boolean,
			/** Live world position of the second anchor (P4-T4 rope/spring drawing). */
			wx2: number,
			wy2: number,
			/**
			 * The pulley's fixed wheel point (pulleys only; anchor B's position
			 * for every other kind, unused there — a pulley draws through it).
			 */
			wx3: number,
			wy3: number,
			/**
			 * Gear/belt circle geometry for the decorative rim-teeth overlay:
			 * each circle's radius and live rotation, 0 when the joint is not
			 * a gear/belt (all four are primitives — the per-frame walk stays
			 * allocation-free).
			 */
			radiusA: number,
			rotA: number,
			radiusB: number,
			rotB: number,
			/** The rack's live world axis (unit vector); 0, 0 when not a rack. */
			axisX: number,
			axisY: number,
		) => void,
	): void;
	/**
	 * Joint relationship lines, one call per SEGMENT (anchor → connected
	 * body center), in document order — the joint-lines toggle's input. The
	 * adapter resolves anchors and live centers so the renderer stays dumb.
	 */
	forEachJointLine(
		fn: (ax: number, ay: number, bx: number, by: number) => void,
	): void;
	/** Thrusters with their live poses, in document order (P4-T5). */
	forEachThruster(
		fn: (
			id: string,
			wx: number,
			wy: number,
			angle: number,
			on: boolean,
		) => void,
	): void;
	/** In-progress drawing preview geometry, or null. */
	preview(): DrawPreview | null;
	/**
	 * Sim-clock seconds — the animation phase source for effects that must
	 * freeze when time is paused (the thruster flame flicker). Wall-clock
	 * time would keep them alive through a pause.
	 */
	simTime(): number;
	hoverId(): string | undefined;
	selectedIds(): ReadonlySet<string>;
	/** In-progress rubber-band selection rectangle, or null. */
	rubberBand(): {
		cx: number;
		cy: number;
		halfWidth: number;
		halfHeight: number;
	} | null;
	/**
	 * Transform gizmo over the selection's combined world AABB, or null when
	 * hidden (no select tool, no selected body). The renderer draws the
	 * corner handles, the rotate ring, and the faint box outline from it.
	 */
	gizmo(): GizmoGeom | null;
	/**
	 * Live transform-gizmo RING-drag rotation state (the angle-readout arc):
	 * the drag's pivot and drag-start/current pointer angles, or null when no
	 * ring drag is active. R-drag never produces it — each body rotates about
	 * its own center, so no single arc represents that gesture.
	 */
	gizmoRotation(): GizmoRotationState | null;
}

export interface Renderer {
	resize(cssWidth: number, cssHeight: number): void;
	start(): void;
	stop(): void;
	/** Grid spacing in world units (draw options); drawn lines are its ×2ᵏ multiples. */
	gridSize: number;
	/** X-ray mode (Paul, 2026-10-25): bodies draw translucent (view option). */
	xRay: boolean;
	/**
	 * Joint-lines mode: dotted relationship lines from each joint's anchors
	 * to the centers of the bodies it connects (view option).
	 */
	jointLines: boolean;
}

export interface RendererOptions {
	/** Camera whose pan/zoom transform maps world space onto the canvas. */
	camera: Camera;
	/** Called once per rAF frame with the measured wall-clock delta, before drawing. */
	onFrame?: (dtSeconds: number) => void;
	/** Live scene (bodies, preview, hover/selection) to draw above the grid. */
	scene?: SceneView;
}

const CANVAS_BACKGROUND = "#111418";
const GRID_COLOR = "rgba(230, 233, 238, 0.05)";
const GROUND_COLOR = "rgba(152, 162, 179, 0.6)";
/** A grid spacing is only drawn once it spans at least this many CSS pixels. */
const MIN_GRID_PX = 32;
/** World-unit spacing the grid coarsening search starts from. */
const GRID_BASE_SPACING = 1;
/** Ground line thickness, in CSS pixels. */
const GROUND_WIDTH_PX = 2;

/** Accent for selection/hover glow and the draw preview (phase-0 token). */
const ACCENT_COLOR = "#4aa3ff";
/** Soft contact shadow under bodies, in device pixels (unaffected by transform). */
const BODY_SHADOW = "rgba(0, 0, 0, 0.4)";
const BODY_SHADOW_BLUR_PX = 6;
const BODY_SHADOW_OFFSET_Y_PX = 3;
/** Hover glow strength and the on-screen lift amount (CSS px). */
const HOVER_GLOW = "rgba(74, 163, 255, 0.35)";
const HOVER_GLOW_BLUR_PX = 14;
const HOVER_LIFT_PX = 1.5;
/** Selection outline width, CSS px. */
const SELECTION_WIDTH_PX = 2;
/** Circle selection rings sit this far outside the shape's edge (CSS px). */
const SELECTION_PAD_PX = 2;
/** Draw-preview fill alpha and stroke width (CSS px). */
const PREVIEW_FILL = "rgba(74, 163, 255, 0.12)";
const PREVIEW_WIDTH_PX = 1.5;

/**
 * Burning-body flame glyph layers (flammable.ts): [length px, half-width px,
 * fill] — the thruster exhaust's three-layer taper at a smaller size, drawn
 * pointing up against gravity. Module-level so the per-frame body walk
 * allocates nothing.
 */
const FLAME_LAYERS: ReadonlyArray<readonly [number, number, string]> = [
	[22, 4.6, "rgba(255, 138, 66, 0.5)"],
	[14, 3.0, "rgba(255, 179, 71, 0.7)"],
	[8, 1.8, "rgba(255, 224, 130, 0.85)"],
];

/** Label text color (HUD primary-text token). */
const LABEL_COLOR = "#e6e9ee";
/** Dimmed joint glyph color (a stopped motor marker). */
const JOINT_OFF_COLOR = "rgba(152, 162, 179, 0.45)";
/** Label caret shown while the text tool edits an empty label. */
const LABEL_CARET_WIDTH_PX = 1.5;
/**
 * Joint glyph kinds drawn as OPEN paths (a line, not a region): Canvas fills
 * these as zero area, so the glyph pass strokes them instead.
 */
const LINE_GLYPH_TYPES: ReadonlySet<string> = new Set([
	"rod",
	"spring",
	"rope",
]);
/**
 * Static (terrain) bodies get the ground-line tone family instead of the
 * dynamic material fill: translucent slate fill + ground-line stroke, no
 * drop shadow (static geometry does not fall, so it does not hover).
 */
const STATIC_FILL = "rgba(152, 162, 179, 0.22)";
const STATIC_STROKE_WIDTH_PX = 1.5;

/**
 * Ring-drag angle-readout scratch records (the rotation arc): module-level so
 * the per-frame gizmo draw allocates nothing (P5 allocation card).
 */
const arcSweepScratch = { startAngle: 0, sweep: 0 };
const arcLabelScratch = { x: 0, y: 0 };

/** Trace a closed polygon path (caller starts/ends the path). */
function tracePolyPath(
	ctx: CanvasRenderingContext2D,
	points: readonly { readonly x: number; readonly y: number }[],
): void {
	const first = points[0];
	if (!first) return;
	ctx.moveTo(first.x, first.y);
	for (let i = 1; i < points.length; i++) {
		const p = points[i] as { x: number; y: number };
		ctx.lineTo(p.x, p.y);
	}
	ctx.closePath();
}

export function createRenderer(
	canvas: HTMLCanvasElement,
	options: RendererOptions,
): Renderer {
	const context = canvas.getContext("2d");
	if (!context) throw new Error("Canvas2D context unavailable");
	// tsgo does not carry const narrowing into closures; alias with an explicit type.
	const ctx: CanvasRenderingContext2D = context;

	let cssWidth = 0;
	let cssHeight = 0;
	let rafId = 0;
	/** User grid size in world units (draw options); drawn lines are its ×2ᵏ multiples. */
	let gridSpacingUser = DEFAULT_GRID_SIZE;
	/** X-ray mode: bodies draw translucent so occluded shapes stay visible. */
	let xRayMode = false;
	/** X-ray body alpha — a ghost, but still readable. */
	const X_RAY_ALPHA = 0.3;
	/**
	 * Joint-lines mode (Paul, 2026-10-25): dotted lines from each joint's
	 * anchors to the centers of the bodies it connects — the relationship
	 * view for reading a machine's skeleton at a glance.
	 */
	let jointLinesMode = false;
	/** Joint relationship lines: dotted, dim accent so glyphs stay primary. */
	const JOINT_LINE_ALPHA = 0.45;
	const JOINT_LINE_DASH = [4, 3];

	function resize(cssWidthNew: number, cssHeightNew: number): void {
		cssWidth = cssWidthNew;
		cssHeight = cssHeightNew;
		const dpr = window.devicePixelRatio;
		canvas.width = Math.round(cssWidth * dpr);
		canvas.height = Math.round(cssHeight * dpr);
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	}

	/**
	 * World layer: soft grid and ground line drawn under the camera transform.
	 * All geometry in world coordinates; line widths divided by zoom so they
	 * stay constant in screen pixels.
	 */
	function drawWorld(): void {
		const camera = options.camera;
		const zoom = camera.zoom;
		const dpr = window.devicePixelRatio;
		ctx.setTransform(
			dpr * zoom,
			0,
			0,
			dpr * zoom,
			dpr * camera.offsetX,
			dpr * camera.offsetY,
		);

		// Visible world bounds (screen = world·zoom + offset, y-down).
		const left = -camera.offsetX / zoom;
		const top = -camera.offsetY / zoom;
		const right = (cssWidth - camera.offsetX) / zoom;
		const bottom = (cssHeight - camera.offsetY) / zoom;

		// Coarsen the grid spacing until lines are far enough apart on screen,
		// then fade the fine level by how close it sits to the density limit.
		// The base is the user's grid size (draw options), so drawn lines are
		// always multiples of the snapping spacing.
		let spacing = Math.max(gridSpacingUser, GRID_BASE_SPACING);
		while (spacing * zoom < MIN_GRID_PX) spacing *= 2;
		const spacingPx = spacing * zoom;
		const fade = Math.min(
			Math.max((spacingPx - MIN_GRID_PX) / MIN_GRID_PX, 0),
			1,
		);

		ctx.lineWidth = 1 / zoom;
		ctx.strokeStyle = GRID_COLOR; // full-strength template; per-stroke alpha via globalAlpha
		ctx.globalAlpha = 0.35 + 0.65 * fade;
		ctx.beginPath();
		for (
			let x = Math.ceil(left / spacing) * spacing;
			x <= right;
			x += spacing
		) {
			ctx.moveTo(x, top);
			ctx.lineTo(x, bottom);
		}
		for (
			let y = Math.ceil(top / spacing) * spacing;
			y <= bottom;
			y += spacing
		) {
			ctx.moveTo(left, y);
			ctx.lineTo(right, y);
		}
		ctx.stroke();
		ctx.globalAlpha = 1;

		// Ground line: distinct from the grid — brighter, constant screen width.
		if (top <= 0 && bottom >= 0) {
			ctx.lineWidth = GROUND_WIDTH_PX / zoom;
			ctx.strokeStyle = GROUND_COLOR;
			ctx.beginPath();
			ctx.moveTo(left, 0);
			ctx.lineTo(right, 0);
			ctx.stroke();
		}

		// Bodies: drawn in the same world transform, above grid and ground line.
		if (options.scene) {
			drawBodies(zoom);
			drawJoints(zoom);
			drawThrusters(zoom);
			drawLabels(zoom);
			drawPreview(zoom);
			drawRubberBand(zoom);
		}

		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	}

	/**
	 * Bodies from the physics state: filled with the material color, soft
	 * contact shadow, hover lift + accent glow, selection outline. Static
	 * (terrain) bodies get the ground-line tone family instead — translucent
	 * slate fill, ground-line stroke, no drop shadow or hover lift (static
	 * geometry does not fall, so it does not hover-lift). `zoom` converts
	 * screen-constant widths to world units.
	 *
	 * PRD R2: the shadow/fill pair is rasterized ONCE per body into an
	 * offscreen sprite (Canvas2D shadowBlur is a per-fill raster cost that
	 * measured 14 fps at 200 bodies when paid every frame) and blitted per
	 * frame; only the hovered body takes the live glow path, and the
	 * selection outline stays a live stroke. Sprites re-rasterize when their
	 * shape reference, material color, staticness, or dpr changes, or when
	 * zoom drifts past SPRITE_ZOOM_DRIFT from the rasterization zoom (blit
	 * scaling within the drift window is imperceptible for soft shadows).
	 */
	interface BodySprite {
		canvas: HTMLCanvasElement;
		/** Half-extents of the SPRITE (body + margin) in world units. */
		halfW: number;
		halfH: number;
		zoom: number;
		dpr: number;
		color: string;
		pattern: Material["pattern"];
		isStatic: boolean;
		shape: BodyShape;
	}
	const bodySprites = new Map<string, BodySprite>();
	/** Persistent per-frame scratch: cleared and refilled by drawBodies — no
	 * per-frame Set allocation (P5 allocation card). */
	const seenScratch = new Set<string>();
	const SPRITE_ZOOM_DRIFT = 0.3;
	const SPRITE_MARGIN_PX =
		BODY_SHADOW_BLUR_PX + Math.abs(BODY_SHADOW_OFFSET_Y_PX) + 4;

	/** World-space half-extents of a shape (sprite bounds exclude margin). */
	function shapeHalfExtents(shape: BodyShape): { hw: number; hh: number } {
		if (shape.kind === "box") {
			return { hw: shape.halfWidth, hh: shape.halfHeight };
		}
		if (shape.kind === "circle") {
			return { hw: shape.radius, hh: shape.radius };
		}
		let maxX = 0;
		let maxY = 0;
		for (const p of shape.points) {
			maxX = Math.max(maxX, Math.abs(p.x));
			maxY = Math.max(maxY, Math.abs(p.y));
		}
		return { hw: maxX, hh: maxY };
	}

	function rasterizeBodySprite(
		shape: BodyShape,
		color: string,
		pattern: Material["pattern"],
		isStatic: boolean,
		zoom: number,
		dpr: number,
	): BodySprite {
		const { hw, hh } = shapeHalfExtents(shape);
		const marginW = SPRITE_MARGIN_PX / zoom;
		const sprite = document.createElement("canvas");
		const cssW = (hw + marginW) * 2 * zoom;
		const cssH = (hh + marginW) * 2 * zoom;
		sprite.width = Math.max(1, Math.ceil(cssW * dpr));
		sprite.height = Math.max(1, Math.ceil(cssH * dpr));
		const sctx = sprite.getContext("2d");
		if (sctx) {
			// Sprite origin at center; geometry in sprite CSS pixels = world·zoom.
			sctx.setTransform(
				dpr * zoom,
				0,
				0,
				dpr * zoom,
				sprite.width / 2,
				sprite.height / 2,
			);
			sctx.beginPath();
			traceShapePath(sctx, shape);
			if (isStatic) {
				sctx.fillStyle = STATIC_FILL;
				sctx.fill();
				sctx.strokeStyle = GROUND_COLOR;
				sctx.lineWidth = STATIC_STROKE_WIDTH_PX / zoom;
				sctx.stroke();
			} else {
				sctx.shadowColor = BODY_SHADOW;
				sctx.shadowBlur = BODY_SHADOW_BLUR_PX;
				sctx.shadowOffsetY = BODY_SHADOW_OFFSET_Y_PX;
				sctx.fillStyle = materialFill(sctx, color, pattern);
				sctx.fill();
			}
		}
		return {
			canvas: sprite,
			halfW: hw + marginW,
			halfH: hh + marginW,
			zoom,
			dpr,
			color,
			pattern,
			isStatic,
			shape,
		};
	}

	function drawBodies(zoom: number): void {
		const scene = options.scene;
		if (!scene) return;
		const hoverId = scene.hoverId();
		const selectedIds = scene.selectedIds();
		const lift = HOVER_LIFT_PX / zoom;
		const dpr = window.devicePixelRatio;
		// Flame flicker phase (flammable.ts): SIM clock, like the thruster
		// plume — pausing time freezes the fire.
		const t = scene.simTime();
		seenScratch.clear();
		scene.forEachBody(
			(id, shape, x, y, rot, isStatic, color, pattern, burning, meltScale) => {
				const hovered = id === hoverId;
				seenScratch.add(id);
				if (hovered) {
					// The one live path: hover glow (lift only for dynamic bodies,
					// static geometry does not hover-lift).
					ctx.save();
					ctx.translate(x, !isStatic ? y - lift : y);
					ctx.rotate(rot);
					// The melt cue scales the live path too — a hovered melting
					// body shrinks exactly like its sprite path (melting.ts).
					if (meltScale !== 1) ctx.scale(meltScale, meltScale);
					ctx.shadowColor = HOVER_GLOW;
					ctx.shadowBlur = HOVER_GLOW_BLUR_PX;
					// X-ray applies here too: a dragged body is always the hovered
					// body, and it must stay translucent while being dragged (the
					// live hover path used to draw it opaque, killing the view
					// option exactly when aligning needed it — Paul, 2026-10-25).
					if (xRayMode) ctx.globalAlpha = X_RAY_ALPHA;
					ctx.beginPath();
					traceShapePath(ctx, shape);
					if (isStatic) {
						ctx.fillStyle = STATIC_FILL;
						ctx.fill();
						ctx.shadowColor = "transparent";
						ctx.shadowBlur = 0;
						ctx.strokeStyle = GROUND_COLOR;
						ctx.lineWidth = STATIC_STROKE_WIDTH_PX / zoom;
						ctx.stroke();
					} else {
						ctx.fillStyle = materialFill(ctx, color, pattern);
						ctx.fill();
					}
					ctx.restore();
					// Hover center helper (Paul, 2026-10-25): the point every joint
					// placement and snap infers — crosshair + ring at the body
					// center, world axis, screen-constant size. Drawn after restore
					// so it never rotates with the body.
					ctx.save();
					ctx.strokeStyle = ACCENT_COLOR;
					ctx.lineWidth = 1 / zoom;
					ctx.beginPath();
					ctx.arc(x, y, 4 / zoom, 0, Math.PI * 2);
					ctx.moveTo(x - 7 / zoom, y);
					ctx.lineTo(x + 7 / zoom, y);
					ctx.moveTo(x, y - 7 / zoom);
					ctx.lineTo(x, y + 7 / zoom);
					ctx.stroke();
					ctx.restore();
					if (burning) drawFlameGlyph(id, x, y, zoom, t);
					return;
				}
				let sprite = bodySprites.get(id);
				if (
					!sprite ||
					sprite.shape !== shape ||
					sprite.color !== color ||
					sprite.pattern !== pattern ||
					sprite.isStatic !== isStatic ||
					sprite.dpr !== dpr ||
					Math.abs(sprite.zoom / zoom - 1) > SPRITE_ZOOM_DRIFT
				) {
					sprite = rasterizeBodySprite(
						shape,
						color,
						pattern,
						isStatic,
						zoom,
						dpr,
					);
					bodySprites.set(id, sprite);
				}
				ctx.save();
				ctx.translate(x, y);
				ctx.rotate(rot);
				// X-ray (Paul, 2026-10-25): the whole pre-rendered sprite — fill,
				// stroke, shadow — draws translucent, so shapes underneath stay
				// visible; selection outlines keep full strength above.
				if (xRayMode) ctx.globalAlpha = X_RAY_ALPHA;
				// Melt shrink cue (melting.ts): render-only, the collider keeps its
				// true size until the removal.
				const halfW = sprite.halfW * meltScale;
				const halfH = sprite.halfH * meltScale;
				ctx.drawImage(sprite.canvas, -halfW, -halfH, halfW * 2, halfH * 2);
				ctx.restore();
				if (burning) drawFlameGlyph(id, x, y, zoom, t);
			},
		);
		// Prune sprites of bodies that left the document (deletes, restores).
		if (bodySprites.size > seenScratch.size + 64) {
			for (const id of bodySprites.keys()) {
				if (!seenScratch.has(id)) bodySprites.delete(id);
			}
		}
		if (selectedIds.size > 0) drawSelectionOutlines(selectedIds, zoom);
		drawGizmo(zoom);
	}

	/**
	 * Transform gizmo (the transform-gizmo card): a faint outline over the
	 * selection's combined bounds, square CORNER handles (scale), and a ring
	 * handle above the top edge (rotate) — all screen-constant (every length
	 * ÷ zoom), drawn flat (no shadow — PRD R2: glow is a selection
	 * affordance, and the outlines already carry it) above the selection
	 * outlines. All math comes from gizmo.ts so the drawn handles ARE the
	 * hitboxes; numbers only — the per-frame draw allocates nothing (the one
	 * angle-label string builds only while a ring drag is live).
	 */
	function drawGizmo(zoom: number): void {
		const scene = options.scene;
		if (!scene) return;
		const g = scene.gizmo();
		if (!g) return;
		ctx.save();
		ctx.strokeStyle = ACCENT_COLOR;
		ctx.lineWidth = 1 / zoom;
		ctx.globalAlpha = 0.55;
		ctx.strokeRect(g.minX, g.minY, g.maxX - g.minX, g.maxY - g.minY);
		ctx.globalAlpha = 1;
		// Corner handles: filled accent squares, centered on the box corners.
		const half = GIZMO_CORNER_HALF_PX / zoom;
		ctx.fillStyle = ACCENT_COLOR;
		for (let i = 0; i < 4; i++) {
			ctx.fillRect(
				gizmoCornerX(g, i) - half,
				gizmoCornerY(g, i) - half,
				half * 2,
				half * 2,
			);
		}
		// Rotate ring above the top edge: stroked circle + center dot.
		const rx = gizmoRingX(g);
		const ry = gizmoRingY(g);
		const r = GIZMO_RING_RADIUS_PX / zoom;
		ctx.lineWidth = 1.5 / zoom;
		ctx.beginPath();
		ctx.arc(rx, ry, r, 0, Math.PI * 2);
		ctx.stroke();
		ctx.fillStyle = ACCENT_COLOR;
		ctx.beginPath();
		ctx.arc(rx, ry, 1.5 / zoom, 0, Math.PI * 2);
		ctx.fill();
		// Ring-drag angle readout (the rotation arc): an accent arc around the
		// box center from the drag-start to the current pointer angle, labeled
		// with the signed swept angle to 1 decimal. Live state only via the
		// scene adapter — no active ring drag draws nothing, and R-drag never
		// produces state (each body rotates about its own center).
		const rot = scene.gizmoRotation();
		if (rot) {
			gizmoArcSweep(rot.start, rot.current, arcSweepScratch);
			ctx.lineWidth = 1.5 / zoom;
			ctx.beginPath();
			ctx.arc(
				rot.cx,
				rot.cy,
				gizmoArcRadius(zoom),
				arcSweepScratch.startAngle,
				arcSweepScratch.startAngle + arcSweepScratch.sweep,
				arcSweepScratch.sweep < 0,
			);
			ctx.stroke();
			const label = formatSweptAngle(arcSweepScratch.sweep);
			gizmoArcLabelPos(
				rot.cx,
				rot.cy,
				arcSweepScratch.startAngle + arcSweepScratch.sweep,
				zoom,
				arcLabelScratch,
			);
			ctx.font = `${GIZMO_ARC_LABEL_FONT_PX / zoom}px system-ui, -apple-system, sans-serif`;
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			ctx.fillText(label, arcLabelScratch.x, arcLabelScratch.y);
		}
		ctx.restore();
	}

	/** Trace any body shape's closed path (caller begins/ends the path). */
	function traceShapePath(
		ctx: CanvasRenderingContext2D,
		shape: BodyShape,
	): void {
		if (shape.kind === "box") {
			ctx.rect(
				-shape.halfWidth,
				-shape.halfHeight,
				shape.halfWidth * 2,
				shape.halfHeight * 2,
			);
		} else if (shape.kind === "polygon") {
			tracePolyPath(ctx, shape.points);
		} else {
			ctx.arc(0, 0, shape.radius, 0, Math.PI * 2);
		}
	}

	/**
	 * Joints: accent ring + per-type inner glyph at the live anchor, subtle
	 * glow (DESIGN.md accent tokens), stronger when selected. Drawn above
	 * bodies so a pinned assembly always shows its pivots. The radius clamps
	 * to [5, 14] CSS px on screen (shared with the picker via
	 * jointGlyphRadius). Line-type glyphs (rod/spring/rope — open paths) are
	 * STROKED, not filled: Canvas fills a two-point open path as zero area,
	 * which rendered the rod glyph invisible before the T2 stroke pass.
	 */
	function drawJoints(zoom: number): void {
		const scene = options.scene;
		if (!scene) return;
		const selected = new Set(scene.selectedIds());
		const r = jointGlyphRadius(zoom);
		// Joint-lines view (Paul, 2026-10-25): dotted anchor→center segments
		// under the glyphs — the machine's skeleton, dim accent, screen
		// dashes/width.
		if (jointLinesMode) {
			ctx.save();
			ctx.strokeStyle = ACCENT_COLOR;
			ctx.globalAlpha = JOINT_LINE_ALPHA;
			ctx.lineWidth = 1 / zoom;
			ctx.setLineDash(JOINT_LINE_DASH.map((d) => d / zoom));
			ctx.beginPath();
			scene.forEachJointLine((ax, ay, bx, by) => {
				ctx.moveTo(ax, ay);
				ctx.lineTo(bx, by);
			});
			ctx.stroke();
			ctx.restore();
		}
		// PRD R2: glow is a selection affordance, not an every-glyph state —
		// the blur raster is per-draw, and rope-heavy scenes draw hundreds of
		// links. Shadow state toggles per item (selected only).
		ctx.strokeStyle = ACCENT_COLOR;
		scene.forEachJoint(
			(
				id,
				jointType,
				wx,
				wy,
				motorOn,
				wx2,
				wy2,
				wx3,
				wy3,
				radiusA,
				rotA,
				radiusB,
				rotB,
				axisX,
				axisY,
			) => {
				const isSel = selected.has(id);
				ctx.shadowColor = isSel ? HOVER_GLOW : "transparent";
				ctx.shadowBlur = isSel ? HOVER_GLOW_BLUR_PX : 0;
				if (jointType === "gear" || jointType === "belt") {
					// Gear/belt (post-MVP): the axle line between the circle
					// centers (the belt draws the band as two parallel lines),
					// plus decorative rim teeth per circle that rotate with the
					// body — the glyph IS the coupling readout. Teeth stay in
					// world units keyed to each circle's radius; stroke widths
					// are screen-constant (1/zoom), glow selection-only.
					ctx.save();
					ctx.lineWidth = (isSel ? 2 : 1.2) / zoom;
					ctx.beginPath();
					ctx.moveTo(wx, wy);
					ctx.lineTo(wx2, wy2);
					ctx.stroke();
					if (jointType === "belt") {
						const dx = wx2 - wx;
						const dy = wy2 - wy;
						const len = Math.hypot(dx, dy);
						if (len > 1e-6) {
							const px = (-dy / len) * Math.min(radiusA, radiusB);
							const py = (dx / len) * Math.min(radiusA, radiusB);
							ctx.beginPath();
							ctx.moveTo(wx + px, wy + py);
							ctx.lineTo(wx2 + px, wy2 + py);
							ctx.moveTo(wx - px, wy - py);
							ctx.lineTo(wx2 - px, wy2 - py);
							ctx.stroke();
						}
					}
					// Teeth reach ~1.5 CSS px past the rim: the tip edge is
					// screen-constant so the ring reads at every zoom.
					const tip = 1.5 / zoom;
					if (radiusA > 0) {
						const teeth = Math.min(
							28,
							Math.max(8, Math.round((Math.PI * 2 * radiusA) / 6)),
						);
						ctx.beginPath();
						for (let i = 0; i < teeth; i++) {
							const a = rotA + (i * Math.PI * 2) / teeth;
							ctx.moveTo(
								wx + Math.cos(a) * radiusA * 0.82,
								wy + Math.sin(a) * radiusA * 0.82,
							);
							ctx.lineTo(
								wx + Math.cos(a) * (radiusA + tip),
								wy + Math.sin(a) * (radiusA + tip),
							);
						}
						ctx.stroke();
					}
					if (radiusB > 0) {
						const teeth = Math.min(
							28,
							Math.max(8, Math.round((Math.PI * 2 * radiusB) / 6)),
						);
						ctx.beginPath();
						for (let i = 0; i < teeth; i++) {
							const a = rotB + (i * Math.PI * 2) / teeth;
							ctx.moveTo(
								wx2 + Math.cos(a) * radiusB * 0.82,
								wy2 + Math.sin(a) * radiusB * 0.82,
							);
							ctx.lineTo(
								wx2 + Math.cos(a) * (radiusB + tip),
								wy2 + Math.sin(a) * (radiusB + tip),
							);
						}
						ctx.stroke();
					}
					ctx.restore();
					return;
				}
				if (jointType === "rack") {
					// Rack-and-pinion (post-MVP): the axle line from the pinion
					// center to the pitch foot, a tooth ring on the pinion
					// (same convention as the gear's rim teeth), and a pitch-tick
					// strip along the rack axis through the foot — decorative
					// glyphs, never colliders. Stroke widths stay screen-constant
					// (1/zoom); the tick pitch mirrors the pinion's tooth spacing
					// so the strip reads as meshed with the ring.
					ctx.save();
					ctx.lineWidth = (isSel ? 2 : 1.2) / zoom;
					ctx.beginPath();
					ctx.moveTo(wx, wy);
					ctx.lineTo(wx2, wy2);
					ctx.stroke();
					const tip = 1.5 / zoom;
					if (radiusA > 0) {
						const teeth = Math.min(
							28,
							Math.max(8, Math.round((Math.PI * 2 * radiusA) / 6)),
						);
						ctx.beginPath();
						for (let i = 0; i < teeth; i++) {
							const a = rotA + (i * Math.PI * 2) / teeth;
							ctx.moveTo(
								wx + Math.cos(a) * radiusA * 0.82,
								wy + Math.sin(a) * radiusA * 0.82,
							);
							ctx.lineTo(
								wx + Math.cos(a) * (radiusA + tip),
								wy + Math.sin(a) * (radiusA + tip),
							);
						}
						ctx.stroke();
						// Pitch ticks along the rack axis: spaced at the pinion's
						// tooth pitch, spanning ±1.2 radii around the foot, each
						// a small perpendicular stroke (screen-constant half-height).
						const spacing = (Math.PI * 2 * radiusA) / teeth;
						const n = Math.floor((radiusA * 1.2) / spacing);
						ctx.beginPath();
						for (let i = -n; i <= n; i++) {
							const bx = wx2 + axisX * spacing * i;
							const by = wy2 + axisY * spacing * i;
							ctx.moveTo(bx - axisY * tip, by + axisX * tip);
							ctx.lineTo(bx + axisY * tip, by - axisX * tip);
						}
						ctx.stroke();
					}
					ctx.restore();
					return;
				}
				if (jointType === "pulley") {
					// Fixed pulley (post-MVP): the two rope lines through the wheel
					// ARE the glyph's body, with a wheel circle at the scene point —
					// no anchor ring (the rope-link convention). Selection glow from
					// the shadow state above; screen-constant widths via 1/zoom.
					ctx.save();
					ctx.lineWidth = (isSel ? 2 : 1.2) / zoom;
					ctx.beginPath();
					ctx.moveTo(wx, wy);
					ctx.lineTo(wx3, wy3);
					ctx.lineTo(wx2, wy2);
					ctx.stroke();
					ctx.beginPath();
					ctx.arc(wx3, wy3, r, 0, Math.PI * 2);
					ctx.stroke();
					ctx.restore();
					return;
				}
				if (jointType === "rope") {
					// Rope link (P4-T4): no ring, no inner glyph — the chain of
					// stroked link lines IS the rope's continuous curve through the
					// segment centers.
					ctx.save();
					ctx.lineWidth = (isSel ? 2 : 1.2) / zoom;
					ctx.beginPath();
					ctx.moveTo(wx, wy);
					ctx.lineTo(wx2, wy2);
					ctx.stroke();
					ctx.restore();
					return;
				}
				// A stopped motor draws dimmed (the at-a-glance on/off state the
				// toggle affordance flips); everything else keeps the accent.
				const dim = jointType === "motor" && !motorOn;
				ctx.save();
				ctx.lineWidth = (isSel ? 2 : 1.5) / zoom;
				ctx.strokeStyle = dim ? JOINT_OFF_COLOR : ACCENT_COLOR;
				ctx.beginPath();
				ctx.arc(wx, wy, r, 0, Math.PI * 2);
				ctx.stroke();
				ctx.fillStyle = dim ? JOINT_OFF_COLOR : ACCENT_COLOR;
				const type = jointType as JointType;
				traceJointGlyph(ctx, type, wx, wy, r);
				if (LINE_GLYPH_TYPES.has(type)) {
					// Open path (a line, not a region): fill is zero-area; stroke it.
					ctx.stroke();
				} else {
					ctx.fill();
				}
				if (type === "spring") {
					// Coil between the anchors (P4-T4): the visible spring body.
					traceSpringCoil(ctx, wx, wy, wx2, wy2, zoom);
				}
				ctx.restore();
			},
		);
		ctx.shadowColor = "transparent";
		ctx.shadowBlur = 0;
	}

	/**
	 * Stroke a zigzag coil between two anchor points — the spring's visible
	 * body (P4-T4). Amplitude is at least ~5 CSS px so the coil reads at any
	 * zoom; 12 points alternate side to side along the anchor axis.
	 */
	function traceSpringCoil(
		ctx: CanvasRenderingContext2D,
		x1: number,
		y1: number,
		x2: number,
		y2: number,
		zoom: number,
	): void {
		const dx = x2 - x1;
		const dy = y2 - y1;
		const len = Math.hypot(dx, dy);
		if (len < 1e-6) return;
		const ux = dx / len;
		const uy = dy / len;
		const px = -uy;
		const py = ux;
		const zigs = 12;
		const amp = Math.max(0.3, 5 / zoom);
		ctx.beginPath();
		ctx.moveTo(x1, y1);
		for (let i = 1; i < zigs; i++) {
			const t = i / zigs;
			const sign = i % 2 === 0 ? 1 : -1;
			ctx.lineTo(
				x1 + ux * len * t + px * amp * sign,
				y1 + uy * len * t + py * amp * sign,
			);
		}
		ctx.lineTo(x2, y2);
		ctx.stroke();
	}

	/**
	 * Burning-body flame glyph (flammable.ts): three tapering plume layers
	 * pointing up against gravity, drawn with the thruster-exhaust pattern
	 * (drawThrusters) at a smaller screen-constant size — every length ÷
	 * zoom. The flicker phase comes from the SIM clock (pausing freezes the
	 * fire, the plume precedent) keyed by the id hash so multiple fires
	 * never pulse in sync. Module-level FLAME_LAYERS keeps the per-frame
	 * body walk allocation-free.
	 */
	function drawFlameGlyph(
		id: string,
		x: number,
		y: number,
		zoom: number,
		t: number,
	): void {
		let hash = 0;
		for (let i = 0; i < id.length; i++) {
			hash = (hash * 31 + id.charCodeAt(i)) | 0;
		}
		const flicker =
			1 + 0.13 * Math.sin(t * 21 + hash) + 0.09 * Math.sin(t * 47 + hash * 2.7);
		for (const [len, half, fill] of FLAME_LAYERS) {
			const L = len / zoom;
			const H = (half * flicker) / zoom;
			ctx.fillStyle = fill;
			ctx.beginPath();
			ctx.moveTo(x, y);
			ctx.lineTo(x - H, y - L);
			ctx.lineTo(x, y - L * 1.25);
			ctx.lineTo(x + H, y - L);
			ctx.closePath();
			ctx.fill();
		}
	}

	/**
	 * Thrusters (P4-T5): a direction arrow at the mounted body's live anchor —
	 * a shaft from behind the anchor to its tip, plus a filled head, screen-
	 * constant size (scaled by 1/zoom like every other glyph), accent when
	 * thrusting, dimmed when off (the motor-marker convention).
	 */
	function drawThrusters(zoom: number): void {
		const scene = options.scene;
		if (!scene) return;
		const selected = scene.selectedIds();
		const r = jointGlyphRadius(zoom);
		ctx.lineWidth = 1.5 / zoom;
		// Flicker phase from the SIM clock: pausing time freezes the flame
		// (wall-clock flicker kept the exhaust alive through a pause — Paul,
		// 2026-10-25).
		const t = scene.simTime();
		scene.forEachThruster((id, wx, wy, angle, on) => {
			const isSel = selected.has(id);
			// Same PRD R2 rule as joints: glow on selection only.
			ctx.shadowColor = isSel ? HOVER_GLOW : "transparent";
			ctx.shadowBlur = isSel ? HOVER_GLOW_BLUR_PX : 0;
			const color = on ? ACCENT_COLOR : JOINT_OFF_COLOR;
			const ux = Math.cos(angle);
			const uy = Math.sin(angle);
			// Exhaust plume (thrusting only): three tapering flat-fill layers
			// shooting OPPOSITE the thrust direction from just behind the
			// mount. Flat fills only (PRD R2 — no per-frame shadow state);
			// the flicker is two cheap sines keyed by the id hash so multiple
			// thrusters never pulse in sync.
			if (on) {
				let hash = 0;
				for (let i = 0; i < id.length; i++) {
					hash = (hash * 31 + id.charCodeAt(i)) | 0;
				}
				const flicker =
					1 +
					0.13 * Math.sin(t * 21 + hash) +
					0.09 * Math.sin(t * 47 + hash * 2.7);
				const fx = wx - ux * r * 1.6;
				const fy = wy - uy * r * 1.6;
				const px = -uy;
				const py = ux;
				const layers: Array<[number, number, string]> = [
					[26, 5.2, "rgba(255, 138, 66, 0.55)"],
					[17, 3.6, "rgba(255, 179, 71, 0.75)"],
					[9, 2.2, "rgba(255, 224, 130, 0.9)"],
				];
				for (const [len, half, fill] of layers) {
					const L = len / zoom;
					const H = (half * flicker) / zoom;
					ctx.fillStyle = fill;
					ctx.beginPath();
					ctx.moveTo(fx, fy);
					ctx.lineTo(fx - ux * L + px * H, fy - uy * L + py * H);
					ctx.lineTo(fx - ux * L * 1.25, fy - uy * L * 1.25);
					ctx.lineTo(fx - ux * L - px * H, fy - uy * L - py * H);
					ctx.closePath();
					ctx.fill();
				}
			}
			// Dark casing under the glyph so the accent reads on any body fill
			// (the on-body contrast report): a wider stage-void stroke behind
			// the shaft and an outlined head triangle.
			const casing = "rgba(17, 20, 24, 0.85)";
			ctx.strokeStyle = casing;
			ctx.lineWidth = 4.4 / zoom;
			ctx.beginPath();
			ctx.moveTo(wx - ux * r * 2.6, wy - uy * r * 2.6);
			ctx.lineTo(wx + ux * r * 1.0, wy + uy * r * 1.0);
			ctx.stroke();
			ctx.strokeStyle = color;
			ctx.fillStyle = color;
			ctx.save();
			if (isSel) ctx.lineWidth = 2 / zoom;
			ctx.lineWidth = (isSel ? 2 : 1.5) / zoom;
			// Shaft from behind the anchor through it, head at the tip. The
			// head draws a filled casing triangle first (same contrast fix).
			ctx.beginPath();
			ctx.moveTo(wx - ux * r * 2.4, wy - uy * r * 2.4);
			ctx.lineTo(wx + ux * r * 0.8, wy + uy * r * 0.8);
			ctx.stroke();
			ctx.strokeStyle = casing;
			ctx.fillStyle = casing;
			ctx.beginPath();
			ctx.moveTo(wx + ux * r * 2.45, wy + uy * r * 2.45);
			ctx.lineTo(
				wx + ux * r * 0.45 - uy * r * 1.3,
				wy + uy * r * 0.45 + ux * r * 1.3,
			);
			ctx.lineTo(
				wx + ux * r * 0.45 + uy * r * 1.3,
				wy + uy * r * 0.45 - ux * r * 1.3,
			);
			ctx.closePath();
			ctx.fill();
			ctx.strokeStyle = color;
			ctx.fillStyle = color;
			ctx.moveTo(wx + ux * r * 2.2, wy + uy * r * 2.2);
			ctx.lineTo(
				wx + ux * r * 0.6 - uy * r * 1.1,
				wy + uy * r * 0.6 + ux * r * 1.1,
			);
			ctx.lineTo(
				wx + ux * r * 0.6 + uy * r * 1.1,
				wy + uy * r * 0.6 - ux * r * 1.1,
			);
			ctx.closePath();
			ctx.fill();
			ctx.restore();
		});
		ctx.shadowColor = "transparent";
		ctx.shadowBlur = 0;
	}

	/**
	 * Per-type inner glyph inside the anchor ring (distinct icon per joint
	 * type): pin = center dot, weld = square, slider = bar with end rails,
	 * motor = dot with an arc tick, rod = spoke, spring/rope = zig-zag.
	 * Path-only (the caller fills); all marks fit inside the ring.
	 */
	function traceJointGlyph(
		ctx: CanvasRenderingContext2D,
		jointType: JointType,
		x: number,
		y: number,
		r: number,
	): void {
		const s = r * 0.45;
		ctx.beginPath();
		switch (jointType) {
			case "pin":
				ctx.arc(x, y, s * 0.6, 0, Math.PI * 2);
				break;
			case "weld":
				ctx.rect(x - s, y - s, s * 2, s * 2);
				break;
			case "slider":
				ctx.rect(x - s * 1.6, y - s * 0.35, s * 3.2, s * 0.7);
				ctx.moveTo(x - s, y - s);
				ctx.lineTo(x - s, y + s);
				ctx.moveTo(x + s, y - s);
				ctx.lineTo(x + s, y + s);
				break;
			case "motor":
				ctx.arc(x, y, s * 0.6, 0, Math.PI * 2);
				ctx.moveTo(x + s * 1.2, y);
				ctx.arc(x, y, s * 1.2, 0, Math.PI / 3);
				break;
			case "rod":
				ctx.moveTo(x - s, y + s);
				ctx.lineTo(x + s, y - s);
				break;
			default:
				// spring / rope: a small zig-zag across the ring
				ctx.moveTo(x - s, y);
				ctx.lineTo(x - s * 0.4, y - s);
				ctx.lineTo(x + s * 0.4, y + s);
				ctx.lineTo(x + s, y);
				break;
		}
	}

	/**
	 * Committed labels: text drawn in world space at the anchor point. A
	 * user-set size (label panel) scales with the camera transform; labels
	 * without one keep the zoom-adaptive default so old scenes render exactly
	 * as before.
	 */
	function drawLabels(zoom: number): void {
		const scene = options.scene;
		if (!scene) return;
		ctx.fillStyle = LABEL_COLOR;
		scene.forEachLabel((_id, x, y, rot, text, size, font, align) => {
			const px = size ?? effectiveLabelFontSize(zoom);
			ctx.font = `${px}px ${labelFontFamily(font)}`;
			ctx.textAlign = align ?? "left";
			ctx.save();
			ctx.translate(x, y);
			ctx.rotate(rot);
			ctx.fillText(text, 0, 0);
			ctx.restore();
		});
	}

	/** The canvas font-family list for a label family (sans = the default). */
	function labelFontFamily(font: LabelFont | undefined): string {
		if (font === "serif") return 'Georgia, "Times New Roman", serif';
		if (font === "mono") return "ui-monospace, Menlo, Consolas, monospace";
		return "system-ui, -apple-system, sans-serif";
	}

	/** Accent outlines + glow around every selected body. Takes the LIVE
	 * selection set — no per-frame copy (P5 allocation card). */
	function drawSelectionOutlines(
		wanted: ReadonlySet<string>,
		zoom: number,
	): void {
		const scene = options.scene;
		if (!scene) return;
		ctx.shadowColor = HOVER_GLOW;
		ctx.shadowBlur = HOVER_GLOW_BLUR_PX;
		ctx.strokeStyle = ACCENT_COLOR;
		ctx.lineWidth = SELECTION_WIDTH_PX / zoom;
		scene.forEachBody((bid, shape, x, y, rot) => {
			if (!wanted.has(bid)) return;
			ctx.save();
			ctx.translate(x, y);
			ctx.rotate(rot);
			ctx.beginPath();
			if (shape.kind === "circle") {
				// A circle's edge stroke half-covers its own fill; pad the
				// selection ring outside the shape like the box outline reads.
				ctx.arc(0, 0, shape.radius + SELECTION_PAD_PX / zoom, 0, Math.PI * 2);
			} else {
				traceShapePath(ctx, shape);
			}
			ctx.stroke();
			ctx.restore();
		});
		// Selected labels: accent rectangle around the estimated hit box,
		// sized to the font actually drawn at this zoom (a user-set label
		// size overrides, and alignment shifts the box like the drawing).
		scene.forEachLabel(
			(
				lid: string,
				x: number,
				y: number,
				rot: number,
				text: string,
				size: number | undefined,
				_font: LabelFont | undefined,
				align: LabelTextAlign | undefined,
			) => {
				if (!wanted.has(lid)) return;
				ctx.save();
				ctx.translate(x, y);
				ctx.rotate(rot);
				const b = labelBounds(
					0,
					0,
					text,
					size ?? effectiveLabelFontSize(zoom),
					align ?? "left",
				);
				ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
				ctx.restore();
			},
		);
		ctx.shadowColor = "transparent";
		ctx.shadowBlur = 0;
	}

	/** Accent rubber-band rectangle while it sizes the selection frame. */
	function drawRubberBand(zoom: number): void {
		const scene = options.scene;
		if (!scene) return;
		const rect = scene.rubberBand();
		if (!rect) return;
		ctx.strokeStyle = ACCENT_COLOR;
		ctx.lineWidth = 1 / zoom;
		ctx.setLineDash([4 / zoom, 3 / zoom]);
		ctx.strokeRect(
			rect.cx - rect.halfWidth,
			rect.cy - rect.halfHeight,
			rect.halfWidth * 2,
			rect.halfHeight * 2,
		);
		ctx.setLineDash([]);
	}

	/** Accent preview with glow while a draw tool sizes a shape. */
	function drawPreview(zoom: number): void {
		const scene = options.scene;
		if (!scene) return;
		const p = scene.preview();
		if (!p) return;
		ctx.shadowColor = HOVER_GLOW;
		ctx.shadowBlur = HOVER_GLOW_BLUR_PX;
		ctx.fillStyle = PREVIEW_FILL;
		ctx.strokeStyle = ACCENT_COLOR;
		ctx.lineWidth = PREVIEW_WIDTH_PX / zoom;
		ctx.beginPath();
		if (p.kind === "line") {
			// Path construction captures the transform; restore is safe.
			ctx.save();
			ctx.translate(p.cx, p.cy);
			ctx.rotate(p.rot);
			ctx.rect(-p.halfLength, -p.halfWidth, p.halfLength * 2, p.halfWidth * 2);
			ctx.restore();
		} else if (p.kind === "stroke") {
			const first = p.points[0];
			if (first) {
				ctx.moveTo(first.x, first.y);
				for (let i = 1; i < p.points.length; i++) {
					const q = p.points[i] as { x: number; y: number };
					ctx.lineTo(q.x, q.y);
				}
			}
		} else if (p.kind === "polygon") {
			tracePolyPath(ctx, p.points);
		} else if (p.kind === "joint") {
			// Joint attach preview: accent line from the first anchor to the
			// cursor, endpoint rings at both ends; the far end's ring is dashed
			// when it is over empty space (world anchor). With `wheel` set (the
			// pulley's third-click phase) the preview draws the rope path
			// from→wheel→to with the wheel glyph under the cursor instead.
			ctx.save();
			ctx.shadowColor = "transparent";
			ctx.shadowBlur = 0;
			if (p.wheel) {
				ctx.beginPath();
				ctx.moveTo(p.from.x, p.from.y);
				ctx.lineTo(p.wheel.x, p.wheel.y);
				ctx.lineTo(p.to.x, p.to.y);
				ctx.stroke();
				ctx.beginPath();
				ctx.arc(p.wheel.x, p.wheel.y, jointGlyphRadius(zoom), 0, Math.PI * 2);
				ctx.stroke();
				ctx.beginPath();
				ctx.arc(p.to.x, p.to.y, jointGlyphRadius(zoom), 0, Math.PI * 2);
				ctx.stroke();
				ctx.restore();
				return;
			}
			ctx.beginPath();
			ctx.moveTo(p.from.x, p.from.y);
			ctx.lineTo(p.to.x, p.to.y);
			ctx.stroke();
			ctx.setLineDash(p.toBody ? [] : [3 / zoom, 2 / zoom]);
			ctx.beginPath();
			ctx.arc(p.to.x, p.to.y, jointGlyphRadius(zoom), 0, Math.PI * 2);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.beginPath();
			ctx.arc(p.from.x, p.from.y, jointGlyphRadius(zoom), 0, Math.PI * 2);
			ctx.stroke();
			ctx.restore();
			return;
		} else if (p.kind === "snap") {
			// Snap arming: dashed accent line from the mover's center to the
			// cursor; the cursor ring is solid+filled over a valid target,
			// dashed over empty space (the joint preview's convention).
			ctx.save();
			ctx.shadowColor = "transparent";
			ctx.shadowBlur = 0;
			ctx.beginPath();
			ctx.moveTo(p.from.x, p.from.y);
			ctx.lineTo(p.to.x, p.to.y);
			ctx.stroke();
			if (p.toBody) {
				ctx.setLineDash([]);
				ctx.beginPath();
				ctx.arc(p.to.x, p.to.y, jointGlyphRadius(zoom), 0, Math.PI * 2);
				ctx.stroke();
				ctx.globalAlpha = 0.18;
				ctx.fill();
				ctx.globalAlpha = 1;
			} else {
				ctx.setLineDash([3 / zoom, 2 / zoom]);
				ctx.beginPath();
				ctx.arc(p.to.x, p.to.y, jointGlyphRadius(zoom), 0, Math.PI * 2);
				ctx.stroke();
				ctx.setLineDash([]);
			}
			ctx.beginPath();
			ctx.arc(p.from.x, p.from.y, 2 / zoom, 0, Math.PI * 2);
			ctx.fill();
			ctx.restore();
			return;
		} else if (p.kind === "thruster-aim") {
			// Drag-to-aim preview: a dashed accent ray from the mount toward
			// the cursor with an open arrowhead — the thrust direction the
			// release will store.
			ctx.save();
			ctx.shadowColor = "transparent";
			ctx.shadowBlur = 0;
			const ux = Math.cos(p.angle);
			const uy = Math.sin(p.angle);
			const px = -uy;
			const py = ux;
			const ray = 90 / zoom;
			ctx.setLineDash([5 / zoom, 3 / zoom]);
			ctx.beginPath();
			ctx.moveTo(p.x, p.y);
			ctx.lineTo(p.x + ux * ray, p.y + uy * ray);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.beginPath();
			ctx.moveTo(p.x + ux * ray, p.y + uy * ray);
			ctx.lineTo(
				p.x + ux * ray * 0.82 - (px * 6) / zoom,
				p.y + uy * ray * 0.82 + (py * 6) / zoom,
			);
			ctx.lineTo(
				p.x + ux * ray * 0.82 + (px * 6) / zoom,
				p.y + uy * ray * 0.82 - (py * 6) / zoom,
			);
			ctx.closePath();
			ctx.stroke();
			ctx.restore();
			return;
		} else if (p.kind === "text") {
			// In-progress label: the typed text, or a caret while empty.
			ctx.save();
			ctx.shadowColor = "transparent";
			ctx.shadowBlur = 0;
			ctx.fillStyle = LABEL_COLOR;
			ctx.font = `${effectiveLabelFontSize(zoom)}px system-ui, -apple-system, sans-serif`;
			if (p.text.length > 0) {
				ctx.fillText(p.text, p.x, p.y);
			} else {
				const size = effectiveLabelFontSize(zoom);
				ctx.fillStyle = ACCENT_COLOR;
				ctx.fillRect(p.x, p.y - size * 0.85, LABEL_CARET_WIDTH_PX / zoom, size);
			}
			ctx.restore();
			return;
		} else if (p.kind === "rect") {
			ctx.rect(
				p.cx - p.halfWidth,
				p.cy - p.halfHeight,
				p.halfWidth * 2,
				p.halfHeight * 2,
			);
		} else {
			ctx.arc(p.cx, p.cy, p.radius, 0, Math.PI * 2);
		}
		ctx.fill();
		ctx.stroke();
		ctx.shadowColor = "transparent";
		ctx.shadowBlur = 0;
		if (p.kind === "polygon") {
			// First-vertex close target, ALWAYS visible while placing: a dashed
			// ring whose radius IS the click hitbox (tools.ts emits the same
			// zoom-aware closeRadius), a center dot, and a soft fill while the
			// cursor is inside (p.closable) so the release-closes state reads.
			ctx.save();
			if (p.closable) {
				ctx.globalAlpha = 0.18;
				ctx.fillStyle = ACCENT_COLOR;
				ctx.beginPath();
				ctx.arc(p.first.x, p.first.y, p.closeRadius, 0, Math.PI * 2);
				ctx.fill();
				ctx.globalAlpha = 1;
			}
			ctx.setLineDash([4 / zoom, 3 / zoom]);
			ctx.strokeStyle = ACCENT_COLOR;
			ctx.lineWidth = 1.5 / zoom;
			ctx.beginPath();
			ctx.arc(p.first.x, p.first.y, p.closeRadius, 0, Math.PI * 2);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.fillStyle = ACCENT_COLOR;
			ctx.beginPath();
			ctx.arc(p.first.x, p.first.y, 2 / zoom, 0, Math.PI * 2);
			ctx.fill();
			ctx.restore();
		}
	}

	let lastFrameTime = 0;

	function frame(): void {
		const now = performance.now();
		const dtSeconds = lastFrameTime === 0 ? 0 : (now - lastFrameTime) / 1000;
		lastFrameTime = now;
		if (options.onFrame) options.onFrame(dtSeconds);
		ctx.fillStyle = CANVAS_BACKGROUND;
		ctx.fillRect(0, 0, cssWidth, cssHeight);
		drawWorld();
		rafId = requestAnimationFrame(frame);
	}

	return {
		resize,
		start() {
			if (rafId) return;
			lastFrameTime = 0; // first frame after a restart gets dt=0, not the pause gap
			rafId = requestAnimationFrame(frame);
		},
		stop() {
			if (rafId) {
				cancelAnimationFrame(rafId);
				rafId = 0;
			}
		},
		get gridSize() {
			return gridSpacingUser;
		},
		set gridSize(v: number) {
			// Clamp to the smallest coarsening base so the drawn grid and the
			// snapping always share one spacing.
			gridSpacingUser = Math.max(GRID_BASE_SPACING, v);
		},
		get xRay() {
			return xRayMode;
		},
		set xRay(v: boolean) {
			xRayMode = v;
		},
		get jointLines() {
			return jointLinesMode;
		},
		set jointLines(v: boolean) {
			jointLinesMode = v;
		},
	};
}
