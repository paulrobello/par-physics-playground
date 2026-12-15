/**
 * Single-body position and size use the live pose and unrotated local dimensions.
 * Angle edits preserve the relative rotations of selected bodies and labels.
 */
import { accumulateShapeBounds, resetBoundsAcc } from "./gizmo";
import type { ToolSession } from "./tools";
import type { UndoStack } from "./undo";
import type { PhysicsWorld } from "./world";

export interface RotatePanelDeps {
	/** The context panel host (a section is appended to it). */
	host: HTMLElement;
	world: PhysicsWorld;
	session: ToolSession;
	undo: UndoStack;
	/** Whether the sim clock is paused (running sims show the field read-only). */
	isPaused: () => boolean;
}

/**
 * Attach the rotation section. Returns a per-frame `refresh()`
 * (compare-cheap, touch-DOM-on-change) — main.ts wires it into the rAF flow
 * alongside the joint and label panels'.
 */
export function attachRotatePanel(deps: RotatePanelDeps): () => void {
	const { world, session, undo } = deps;
	const section = document.createElement("section");
	section.className = "rotate-panel";
	section.hidden = true;
	deps.host.append(section);
	section.innerHTML = `
		<h2>Transform</h2>
		<div class="transform-fields">
			<label class="joint-field">Position X<input type="number" step="any" data-axis="x" /></label>
			<label class="joint-field">Position Y<input type="number" step="any" data-axis="y" /></label>
			<label class="joint-field"><span>Width</span><input type="number" min="1" step="any" data-axis="width" /></label>
			<label class="joint-field">Height<input type="number" min="1" step="any" data-axis="height" /></label>
			<label class="joint-field" data-tip="Type an angle while paused or hold R and drag vertically.">
				Angle (°)
				<input type="number" step="any" data-rotate-angle />
			</label>
		</div>
		<p class="transform-hint"></p>
	`;
	const angleInput = section.querySelector<HTMLInputElement>(
		"[data-rotate-angle]",
	);
	if (!angleInput) throw new Error("rotate panel: missing controls");

	const fields = section.querySelectorAll<HTMLInputElement>("[data-axis]");
	const hint = section.querySelector<HTMLElement>(".transform-hint");
	const widthLabel = section.querySelector<HTMLElement>(".joint-field span");
	if (!hint || !widthLabel) throw new Error("Missing transform controls");
	const bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };

	function geometry(id: string) {
		const shape = world.shapeOf(id);
		const pos = world.bodyPosition(id);
		if (!shape || !pos) return;
		resetBoundsAcc(bounds);
		accumulateShapeBounds(shape, 0, 0, 0, bounds);
		return {
			shape,
			x: pos.x,
			y: pos.y,
			width: bounds.maxX - bounds.minX,
			height: bounds.maxY - bounds.minY,
		};
	}

	for (const field of fields) {
		field.addEventListener("change", () => {
			shownSig = "";
			const id = session.selectedIds.values().next().value;
			if (
				!id ||
				!deps.isPaused() ||
				session.selectedIds.size !== 1 ||
				!field.validity.valid
			)
				return;
			const base = geometry(id);
			const value = field.valueAsNumber;
			if (!base || !Number.isFinite(Math.fround(value))) return;
			const axis = field.dataset.axis;
			undo.beginAction();
			if (axis === "x" || axis === "y") {
				world.moveBody(
					id,
					axis === "x" ? value : base.x,
					axis === "y" ? value : base.y,
				);
			} else {
				const sx = axis === "width" ? value / base.width : 1;
				const sy =
					base.shape.kind === "circle"
						? sx
						: axis === "height"
							? value / base.height
							: 1;
				world.scaleBodyAxesFrom(id, base, sx, sy, base.x, base.y);
			}
			undo.commit();
		});
	}
	section.addEventListener("keydown", (event) => {
		if (!(event.target instanceof HTMLInputElement)) return;
		if (event.key === "Enter") event.target.blur();
		if (event.key === "Escape") {
			event.stopPropagation();
			event.preventDefault();
			event.target.value = event.target.defaultValue;
			shownSig = "";
			event.target.blur();
		}
	});

	/** Ids the R-drag gesture can rotate: bodies plus doc-only labels. */
	const rotatableIds = (): string[] => {
		const ids: string[] = [];
		for (const id of session.selectedIds) {
			const e = world.doc.get(id);
			if (e && (e.kind === "body" || e.kind === "label")) ids.push(id);
		}
		return ids;
	};

	/**
	 * Live rotation of a rotatable id — the body pose first, the document
	 * fallback (the gesture's onRotateStart source order).
	 */
	const rotationOf = (id: string): number | undefined => {
		const live = world.bodyRotation(id);
		if (live !== undefined) return live;
		const e = world.doc.get(id);
		return e && (e.kind === "body" || e.kind === "label") ? e.rot : undefined;
	};

	/**
	 * True while the field holds focus — the per-frame refresh must never
	 * clobber a value the user is typing (the label panel's focus guard).
	 */
	const fieldFocused = (): boolean => section.contains(document.activeElement);

	// Same apply path as the gesture's onRotate: base + delta per selected id
	// (relative offsets preserved), ONE undo action per edit. Angle snap stays
	// a gesture-only affordance — a typed angle is already exact.
	angleInput.addEventListener("change", () => {
		shownSig = "";
		if (!deps.isPaused()) return;
		const ids = rotatableIds();
		const firstId = ids[0];
		const shown = firstId !== undefined ? rotationOf(firstId) : undefined;
		if (shown === undefined) return;
		const parsed = Number.parseFloat(angleInput.value);
		if (!Number.isFinite(Math.fround(parsed))) return;
		const delta = (parsed * Math.PI) / 180 - shown;
		undo.beginAction();
		for (const id of ids) {
			const base = rotationOf(id);
			if (base === undefined) continue;
			const target = base + delta;
			if (world.bodies.has(id)) world.rotateBody(id, target);
			else {
				const e = world.doc.get(id);
				if (e && (e.kind === "body" || e.kind === "label"))
					world.doc.setTransform(id, e.x, e.y, target);
			}
		}
		undo.commit();
	});

	/** Signature of the rotation the field currently displays. */
	let shownSig = "";
	const refresh = (): void => {
		const ids = rotatableIds();
		const firstId = ids[0];
		const rot = firstId !== undefined ? rotationOf(firstId) : undefined;
		if (rot === undefined) {
			if (!section.hidden) {
				shownSig = "";
				section.hidden = true;
			}
			return;
		}
		const paused = deps.isPaused();
		const geo =
			firstId && session.selectedIds.size === 1 ? geometry(firstId) : undefined;
		const sig = [
			firstId,
			rot.toFixed(4),
			paused,
			session.tool,
			ids.length,
			geo?.shape.kind,
			geo?.x,
			geo?.y,
			geo?.width,
			geo?.height,
		].join(":");
		if (sig === shownSig) return;
		// A change that lands mid-typing must NOT mark the sig displayed —
		// leaving it stale makes the first refresh after blur re-sync the
		// field to the body (the label panel's focus-guard semantics).
		if (fieldFocused()) return;
		if (section.hidden) deps.host.scrollTop = 0;
		shownSig = sig;
		const circle = geo?.shape.kind === "circle";
		widthLabel.textContent = circle ? "Diameter" : "Width";
		for (const field of fields) {
			const axis = field.dataset.axis as "x" | "y" | "width" | "height";
			const label = field.closest("label");
			if (label) label.hidden = !geo || (circle && axis === "height");
			field.disabled = !paused;
			if (geo)
				field.defaultValue = field.value = String(Number(geo[axis].toFixed(3)));
		}
		hint.textContent = !paused
			? "Pause (P) to edit exact values."
			: session.tool !== "select"
				? "Press V to move, resize or rotate."
				: geo
					? "Drag to move, pull a corner to resize or drag the ring to rotate."
					: "Angle changes apply to the whole selection.";
		section.hidden = false;
		// A running sim churns the angle every frame — the field shows the
		// live value but takes no edits until the sim pauses again.
		angleInput.disabled = !paused;
		if (fieldFocused()) return;
		let deg = (rot * 180) / Math.PI;
		deg = (((deg % 360) + 540) % 360) - 180;
		const rounded = Math.round(deg * 10) / 10;
		angleInput.defaultValue = angleInput.value =
			rounded === 0 ? "0" : String(rounded);
	};
	return refresh;
}
