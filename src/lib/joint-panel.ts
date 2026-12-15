/**
 * Joint params panel (P4-T1 skeleton, P4-T2 fills in per-type controls, PRD
 * D15/D19): the right context panel gains a section that appears when the
 * selection contains a joint, showing the type, endpoints, and live anchor
 * position, with a delete action — plus, per type, editable params: rod
 * length (number input), slider axis readout + translation limits. Every
 * params edit routes through `world.updateJointParams` inside ONE undo
 * boundary. The section APPENDS to #context-panel (the material panel owns
 * its own children; neither clobbers the other), and `refresh()` is called
 * from the frame loop — cheap: it only touches the DOM when the shown joint
 * or its data changes.
 */
import {
	clampMotorVelocity,
	JOINT_TYPE_LABELS,
	type JointParams,
	MOTOR_MAX_VELOCITY,
} from "./joint";

import { clampThrusterDuration, type ThrusterEntity } from "./thruster";
import type { ToolSession } from "./tools";
import type { UndoStack } from "./undo";
import type { PhysicsWorld } from "./world";

export interface JointPanelDeps {
	/** The context panel host (a section is appended to it). */
	host: HTMLElement;
	world: PhysicsWorld;
	session: ToolSession;
	undo: UndoStack;
}

/**
 * Attach the joint panel section. Returns a per-frame `refresh()` (compare
 * cheap state, touch DOM only on change) — main.ts wires it into the rAF
 * flow. Joints are shown in document order (first selected joint wins).
 */
export function attachJointPanel(deps: JointPanelDeps): () => void {
	const { world, session, undo } = deps;
	const section = document.createElement("section");
	section.className = "joint-panel";
	section.hidden = true;
	deps.host.append(section);
	section.innerHTML = `
		<h2>Joint</h2>
		<p class="joint-field" data-joint-type></p>
		<p class="joint-field" data-joint-bodies></p>
		<p class="joint-field" data-joint-anchor></p>
		<div class="joint-params" data-joint-params></div>
		<button type="button" class="joint-btn" data-joint-delete>Delete joint</button>
	`;
	const typeEl = section.querySelector<HTMLElement>("[data-joint-type]");
	const bodiesEl = section.querySelector<HTMLElement>("[data-joint-bodies]");
	const anchorEl = section.querySelector<HTMLElement>("[data-joint-anchor]");
	const paramsEl = section.querySelector<HTMLElement>("[data-joint-params]");
	if (!typeEl || !bodiesEl || !anchorEl || !paramsEl)
		throw new Error("joint panel: missing fields");

	section
		.querySelector<HTMLButtonElement>("[data-joint-delete]")
		?.addEventListener("click", () => {
			const id = shownEntityId();
			if (!id) return;
			undo.beginAction();
			// removeBody delegates joint ids to removeJoint and removes mounted
			// thrusters with their body (the P4-T5 cascade).
			world.removeBody(id);
			undo.commit();
		});

	/** The first selected joint, else the first selected thruster. */
	const shownEntityId = (): string | undefined => {
		for (const id of session.selectedIds) {
			const e = world.doc.get(id);
			if (e?.kind === "joint" || e?.kind === "thruster") return id;
		}
		return undefined;
	};

	/** Apply a params edit inside ONE undo boundary (doc + sim update). */
	const applyParams = (id: string, params: JointParams): void => {
		undo.beginAction();
		world.updateJointParams(id, params);
		undo.commit();
	};

	/** Apply a thruster edit inside ONE undo boundary. */
	const applyThruster = (
		id: string,
		patch: Partial<
			Pick<ThrusterEntity, "strength" | "on" | "angle" | "duration">
		>,
	): void => {
		undo.beginAction();
		world.updateThruster(id, patch);
		undo.commit();
	};

	const buildParamsControls = (id: string, params: JointParams): void => {
		paramsEl.replaceChildren();
		// Slider travel covers common values and expands to include existing outliers.
		// Typed values retain the full domain of each property.
		const control = (
			key: string,
			label: string,
			initial: number,
			low: number,
			high: number,
			step: number,
			edit: (value: number) => JointParams | undefined,
		): void => {
			const row = document.createElement("div");
			row.className = "joint-field joint-adjust";
			row.textContent = label;
			const number = document.createElement("input");
			number.type = "number";
			number.setAttribute("aria-label", label);
			number.setAttribute("data-" + key, "");
			number.step = "any";
			number.defaultValue = String(+initial.toFixed(4));
			const range = document.createElement("input");
			range.type = "range";
			range.setAttribute("aria-label", label + " slider");
			range.setAttribute("data-" + key + "-range", "");
			range.min = String(Math.min(low, Math.floor(initial)));
			range.max = String(Math.max(high, Math.ceil(initial)));
			range.step = String(step);
			const sync = (): void => {
				range.value = number.value;
				const span = Number(range.max) - Number(range.min);
				const fraction =
					span > 0 ? (range.valueAsNumber - Number(range.min)) / span : 0;
				range.style.setProperty("--range-fill", fraction * 100 + "%");
			};
			sync();
			number.addEventListener("input", sync);
			range.addEventListener("input", () => {
				number.value = range.value;
				sync();
			});
			const commit = (): void => {
				const value = number.valueAsNumber;
				const next = Number.isFinite(value) ? edit(value) : undefined;
				if (next) applyParams(id, next);
				else {
					number.value = String(initial);
					sync();
				}
			};
			range.addEventListener("change", commit);
			number.addEventListener("change", commit);
			number.addEventListener("keydown", (event) => {
				if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					number.value = number.defaultValue;
					sync();
					number.blur();
				}
				if (event.key === "Enter") number.blur();
			});
			row.append(range, number);
			paramsEl.append(row);
		};
		if (params.kind === "rod" || params.kind === "rope") {
			const rope = params.kind === "rope";
			control(
				rope ? "rope-length" : "rod-length",
				rope ? "Link length" : "Length",
				params.length,
				rope ? 0.1 : 1,
				rope ? 60 : 600,
				rope ? 0.1 : 1,
				(length) => (length > 0 ? { ...params, length } : undefined),
			);
		} else if (params.kind === "slider") {
			const deg =
				(Math.round((Math.atan2(params.axisY, params.axisX) * 180) / Math.PI) +
					360) %
				360;
			paramsEl.innerHTML = `<p class="joint-field">Local axis · ${deg}°</p>`;
			control(
				"slider-min",
				"Minimum travel",
				params.min,
				-500,
				Math.min(500, Math.ceil(params.max) - 1),
				1,
				(min) => (min < params.max ? { ...params, min } : undefined),
			);
			control(
				"slider-max",
				"Maximum travel",
				params.max,
				Math.max(-500, Math.floor(params.min) + 1),
				500,
				1,
				(max) => (max > params.min ? { ...params, max } : undefined),
			);
		} else if (params.kind === "motor") {
			control(
				"motor-vel",
				"Target velocity (rad/s)",
				params.targetVelocity,
				-MOTOR_MAX_VELOCITY,
				MOTOR_MAX_VELOCITY,
				0.5,
				(targetVelocity) => ({
					...params,
					targetVelocity: clampMotorVelocity(targetVelocity),
				}),
			);
			control(
				"motor-torque",
				"Max torque",
				params.maxTorque,
				0,
				5000,
				10,
				(maxTorque) => (maxTorque >= 0 ? { ...params, maxTorque } : undefined),
			);
			const toggle = document.createElement("label");
			toggle.className = "joint-field";
			const running = document.createElement("input");
			running.type = "checkbox";
			running.dataset.motorOn = "";
			running.checked = params.on;
			running.addEventListener("change", () =>
				applyParams(id, { ...params, on: running.checked }),
			);
			toggle.append(running, "Running");
			paramsEl.append(toggle);
		} else if (params.kind === "spring") {
			control(
				"spring-rest",
				"Rest length",
				params.restLength,
				0,
				600,
				1,
				(restLength) =>
					restLength >= 0 ? { ...params, restLength } : undefined,
			);
			control(
				"spring-stiff",
				"Stiffness (per mass)",
				params.stiffness,
				1,
				500,
				1,
				(stiffness) => (stiffness > 0 ? { ...params, stiffness } : undefined),
			);
			control(
				"spring-damp",
				"Damping (per mass)",
				params.damping,
				0,
				50,
				0.5,
				(damping) => (damping >= 0 ? { ...params, damping } : undefined),
			);
		} else if (params.kind === "gear" || params.kind === "belt") {
			paramsEl.innerHTML = `
				<p class="joint-field">Radius ratio (A/B): ${params.ratio.toFixed(3)}</p>
				<p class="joint-field">Drive: ${params.kind === "gear" ? "Opposite spins (mesh)" : "Same-direction (belt)"}</p>
				<p class="joint-field">Delete and re-place to change the ratio.</p>
			`;
		} else if (params.kind === "rack") {
			// Rack-and-pinion readouts (post-MVP): the pitch radius is
			// READ-ONLY (the gear precedent — delete + re-place to change).
			paramsEl.innerHTML = `
				<p class="joint-field">Pitch radius: ${params.ratio.toFixed(3)}</p>
				<p class="joint-field">Drive: pinion spin → rack slide</p>
				<p class="joint-field">Delete and re-place to change the radius.</p>
			`;
		} else if (params.kind === "pulley") {
			// Pulley readouts (post-MVP): rope length and wheel coordinates are
			// READ-ONLY — the approved design locks the length at placement and
			// the wheel is a scene attachment; neither is panel-editable.
			paramsEl.innerHTML = `
				<p class="joint-field">Rope length: ${params.length.toFixed(1)}</p>
				<p class="joint-field">Wheel: ${params.wheelX.toFixed(1)}, ${params.wheelY.toFixed(1)}</p>
			`;
		}
	};

	/**
	 * Thruster controls (P4-T5): strength number + the on/off checkbox, each
	 * edit inside ONE undo boundary via updateThruster. The Angle field (the
	 * aiming affordance) edits the body-local direction in DEGREES — 0 points
	 * along +x in the body's frame, rotating with the body like the mount
	 * anchor.
	 */
	const buildThrusterControls = (id: string, entity: ThrusterEntity): void => {
		const angleDeg = Math.round((entity.angle * 180) / Math.PI);
		paramsEl.innerHTML = `
			<label class="joint-field">Force
				<input type="number" step="500" min="0" data-thruster-strength value="${entity.strength}" />
			</label>
			<label class="joint-field">Angle (°, body-local)
				<input type="number" step="15" data-thruster-angle value="${angleDeg}" />
			</label>
			<label class="joint-field">Duration (s)
				<input type="number" step="0.01" min="0" max="600" placeholder="∞" data-thruster-duration value="${entity.duration ?? ""}" />
			</label>
			<label class="joint-field">
				<input type="checkbox" data-thruster-on ${entity.on ? "checked" : ""} />
				Thrusting
			</label>
		`;
		paramsEl
			.querySelector<HTMLInputElement>("[data-thruster-strength]")
			?.addEventListener("change", (ev) => {
				const value = (ev.target as HTMLInputElement).valueAsNumber;
				if (Number.isFinite(value) && value >= 0)
					applyThruster(id, { strength: value });
			});
		paramsEl
			.querySelector<HTMLInputElement>("[data-thruster-angle]")
			?.addEventListener("change", (ev) => {
				const value = (ev.target as HTMLInputElement).valueAsNumber;
				if (Number.isFinite(value))
					applyThruster(id, { angle: (value * Math.PI) / 180 });
			});
		// Duration (Paul, 2026-10-25): empty clears the limit (∞ placeholder);
		// a value normalizes through clampThrusterDuration (2-decimal
		// precision, 0.01–600 s) — undefined patches are a doc.replace with
		// the field dropped, so the entity stays rebuild-exact.
		paramsEl
			.querySelector<HTMLInputElement>("[data-thruster-duration]")
			?.addEventListener("change", (ev) => {
				const input = ev.target as HTMLInputElement;
				if (input.value.trim() === "") {
					applyThruster(id, { duration: undefined });
					return;
				}
				const value = clampThrusterDuration(input.valueAsNumber);
				applyThruster(id, { duration: value });
				if (value !== undefined) input.value = String(value);
			});
		paramsEl
			.querySelector<HTMLInputElement>("[data-thruster-on]")
			?.addEventListener("change", (ev) => {
				const on = (ev.target as HTMLInputElement).checked;
				applyThruster(id, { on });
			});
	};

	let lastKey = "";
	let lastParamsKey = "";

	/** Per-frame refresh; call from the rAF flow (main.ts). */
	return () => {
		const id = shownEntityId();
		if (!id) {
			if (lastKey !== "") {
				lastKey = "";
				section.hidden = true;
			}
			return;
		}
		const entity = world.doc.get(id);
		if (!entity || (entity.kind !== "joint" && entity.kind !== "thruster")) {
			return;
		}
		const anchor =
			entity.kind === "joint"
				? world.jointWorldAnchor(entity)
				: world.thrusterPose(entity);
		const paramsKey = JSON.stringify(
			entity.kind === "joint" ? entity.params : entity,
		);
		const key = `${id}:${paramsKey}:${anchor ? `${anchor.x.toFixed(2)},${anchor.y.toFixed(2)}` : ""}`;
		if (key === lastKey) return;
		const typeChanged = !lastKey.startsWith(`${id}:`);
		lastKey = key;
		section.hidden = false;
		if (typeChanged) deps.host.scrollTop = 0;
		const heading = section.querySelector<HTMLElement>("h2");
		if (heading)
			heading.textContent = entity.kind === "joint" ? "Joint" : "Thruster";
		typeEl.textContent =
			entity.kind === "joint"
				? `Type: ${JOINT_TYPE_LABELS[entity.jointType]}`
				: `Mounted on: ${entity.bodyId}`;
		bodiesEl.textContent =
			entity.kind === "joint"
				? `Bodies: ${entity.bodyA}${entity.bodyB ? ` ↔ ${entity.bodyB}` : " ↔ world"}`
				: `Force: ${entity.strength}`;
		anchorEl.textContent = anchor
			? `Anchor: ${anchor.x.toFixed(1)}, ${anchor.y.toFixed(1)}`
			: "Anchor: (culled)";
		// Rebuild the per-type controls only when the joint or its params
		// actually changed (a pure anchor move must not clobber the inputs).
		if (typeChanged || paramsKey !== lastParamsKey) {
			lastParamsKey = paramsKey;
			if (entity.kind === "joint") buildParamsControls(id, entity.params);
			else buildThrusterControls(id, entity);
		}
	};
}
