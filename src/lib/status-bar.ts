/**
 * The bottom status bar: contextual help for the active tool (how to close a
 * polygon, the thruster drag, the joint two-click flow, …), a live scene
 * census, and an optional FPS readout. Per-frame entry is allocation-light:
 * counts land in a reused record and strings rebuild only when their content
 * changes.
 */
import type { ToolId, ToolSession } from "./tools";
import type { PhysicsWorld } from "./world";

const TOOL_HELP: Record<ToolId, string> = {
	select:
		"Click: select · drag: move · R + vertical drag: rotate · Shift+click: multi-select · Del: delete · Ctrl+D: duplicate",
	box: "Click to place a box or drag to size it · V to edit",
	circle: "Click to place a circle or drag to size it · V to edit",
	polygon:
		"Click to place vertices · click the first vertex or press Enter to close · Escape cancels",
	line: "Drag (or click twice) to draw a beam · hold Shift to snap the angle to 45°",
	freehand: "Drag to sketch — the stroke closes into a shape on release",
	text: "Click to place text, type, then Enter commits · double-click placed text to edit it",
	joint: "Click body A, then body B (or empty space) to place the joint",
	snap: "Click the body to move, then the body to snap onto — centers align · Alt+click picks a body underneath a stack · Escape cancels",
	thruster:
		"Click a body to mount the thruster, then drag to aim; release commits the direction",
};

function placementHelp(s: ToolSession): string {
	const kind = s.jointKind;
	const armed = s.phaseKind === "joint-arming";
	if (s.phaseKind === "joint-wheel")
		return "Pulley · Click to place the fixed wheel · Esc cancels";
	if (kind === "rope")
		return s.phaseKind === "rope-end"
			? "Rope · Click the other end on a shape or in space · Shift snaps direction · Esc cancels"
			: "Rope · Click both ends for a straight rope or drag a curved path";
	if (kind === "pulley")
		return armed
			? "Pulley · Choose a second shape, then place the wheel · Esc cancels"
			: "Pulley · Connect two shapes, then click to place the wheel";
	if (kind === "rack")
		return armed
			? "Rack · Choose a box or line · Esc cancels"
			: "Rack · Connect a circle to a box or line";
	const name = kind.charAt(0).toUpperCase() + kind.slice(1);
	if (kind === "gear" || kind === "belt")
		return (
			name +
			(armed
				? " · Choose another circle · Esc cancels"
				: " · Connect two circles by dragging or clicking each one")
		);
	if (s.snapJoin)
		return (
			name +
			(armed
				? " · Pick the point to move onto the first anchor · Esc cancels"
				: " · Snap join · Start on the target, then pick the shape to move")
		);
	return (
		name +
		(armed
			? " · Finish on another shape or in empty space for a fixed anchor · Esc cancels"
			: " · Drag between shapes or click each end · Shift+click joins a stack")
	);
}

function toolHelp(s: ToolSession, world: PhysicsWorld): string {
	if (s.tool === "joint") return placementHelp(s);
	if (s.phaseKind === "drawing") {
		const p = s.preview();
		if (p?.kind === "rect")
			return `Box · ${+(2 * p.halfWidth).toFixed(2)} × ${+(2 * p.halfHeight).toFixed(2)} · Release to place`;
		if (p?.kind === "circle")
			return `Circle · Diameter ${+(2 * p.radius).toFixed(2)} · Release to place`;
	}
	if (s.tool === "select" && s.selectedIds.size) {
		for (const id of s.selectedIds)
			if (world.bodies.has(id))
				return "Drag to move · Shift locks direction · Drag a corner to resize or the ring to rotate";
	}
	return TOOL_HELP[s.tool];
}

export interface StatusBarDeps {
	/** The footer element hosting the bar (#status-bar). */
	host: HTMLElement;
	world: PhysicsWorld;
	session: ToolSession;
	/** Restored FPS-readout visibility (settings persistence). */
	initialFpsVisible?: boolean | undefined;
	/** Fired after the FPS toggle flips — the settings save hook. */
	onFpsToggle?: ((visible: boolean) => void) | undefined;
}

export interface StatusBar {
	/** Called once per rendered frame with the wall-clock delta. */
	frame(dtSeconds: number): void;
}

export function attachStatusBar(deps: StatusBarDeps): StatusBar {
	const helpEl = deps.host.querySelector<HTMLElement>("#status-help");
	const statsEl = deps.host.querySelector<HTMLElement>("#status-stats");
	const fpsEl = deps.host.querySelector<HTMLElement>("#status-fps");
	const fpsToggle = deps.host.querySelector<HTMLButtonElement>("#fps-toggle");
	if (!helpEl || !statsEl || !fpsEl || !fpsToggle)
		throw new Error("status bar: missing elements");

	let fpsVisible = deps.initialFpsVisible ?? false;
	fpsEl.hidden = !fpsVisible;
	fpsToggle.setAttribute("aria-pressed", String(fpsVisible));
	fpsToggle.addEventListener("click", () => {
		fpsVisible = !fpsVisible;
		fpsEl.hidden = !fpsVisible;
		fpsToggle.setAttribute("aria-pressed", String(fpsVisible));
		deps.onFpsToggle?.(fpsVisible);
	});

	let lastHelp = "";
	let fps = 0;
	let fpsAccum = 0;
	const counts = {
		box: 0,
		circle: 0,
		polygon: 0,
		labels: 0,
		joints: 0,
		thrusters: 0,
	};
	const prev = { ...counts };

	const frame = (dt: number): void => {
		const help = toolHelp(deps.session, deps.world);
		if (help !== lastHelp) {
			helpEl.textContent = help;
			lastHelp = help;
		}

		// Scene census into the reused record; rebuild the text on change only.
		for (const k of Object.keys(counts) as Array<keyof typeof counts>)
			counts[k] = 0;
		for (const [id] of deps.world.bodies) {
			const e = deps.world.doc.get(id);
			if (e?.kind === "body") counts[e.shape.kind] += 1;
		}
		deps.world.eachLabel(() => {
			counts.labels += 1;
		});
		deps.world.eachJointEntity(() => {
			counts.joints += 1;
		});
		deps.world.eachThrusterEntity(() => {
			counts.thrusters += 1;
		});
		let changed = false;
		for (const k of Object.keys(counts) as Array<keyof typeof counts>) {
			if (counts[k] !== prev[k]) {
				prev[k] = counts[k];
				changed = true;
			}
		}
		if (changed) {
			const total = counts.box + counts.circle + counts.polygon;
			const detail: string[] = [];
			if (counts.box > 0) detail.push(`boxes ${counts.box}`);
			if (counts.circle > 0) detail.push(`circles ${counts.circle}`);
			if (counts.polygon > 0) detail.push(`polys ${counts.polygon}`);
			const parts: string[] = [];
			if (total > 0) parts.push(`bodies ${total} (${detail.join(" · ")})`);
			if (counts.joints > 0) parts.push(`joints ${counts.joints}`);
			if (counts.thrusters > 0) parts.push(`thrusters ${counts.thrusters}`);
			if (counts.labels > 0) parts.push(`labels ${counts.labels}`);
			statsEl.textContent =
				parts.length > 0 ? parts.join(" · ") : "empty scene";
		}

		// FPS: EMA over frame deltas, displayed at most 4×/second.
		if (dt > 0) fps = fps * 0.9 + (1 / dt) * 0.1;
		fpsAccum += dt;
		if (fpsVisible && fpsAccum >= 0.25) {
			fpsAccum = 0;
			fpsEl.textContent = `${Math.round(fps)} fps`;
		}
	};

	return { frame };
}
