/**
 * P5 per-frame allocation card: the each* iteration methods must visit
 * exactly their kind in insertion order and agree with the array forms —
 * the render path's per-frame walk runs these instead of materializing
 * arrays every frame.
 */
import { describe, expect, test } from "bun:test";
import { SceneDocument } from "../../src/lib/document";
import { type JointParams, makeJoint } from "../../src/lib/joint";

describe("SceneDocument each* iteration", () => {
	test("eachJoint/eachThruster/eachLabel visit exactly their kind, in order", () => {
		const doc = new SceneDocument();
		doc.add({
			kind: "body",
			id: "b1",
			x: 0,
			y: 0,
			rot: 0,
			isStatic: false,
			materialId: "ink",
			shape: { kind: "box", halfWidth: 1, halfHeight: 1 },
		});
		doc.add({ kind: "label", id: "l1", x: 0, y: 0, rot: 0, text: "a" });
		doc.add({
			kind: "joint",
			id: "j1",
			jointType: "pin",
			params: { kind: "pin" },
			bodyA: "b1",
			bodyB: null,
			anchorA: { x: 0, y: 0 },
			anchorB: { x: 0, y: 0 },
		});
		doc.add({ kind: "label", id: "l2", x: 1, y: 0, rot: 0, text: "b" });
		doc.add({
			kind: "thruster",
			id: "t1",
			bodyId: "b1",
			anchorX: 0,
			anchorY: 0,
			angle: 0,
			strength: 1,
			on: true,
		});

		const groups = doc.stepEntities();
		expect(groups.thrusters.map((t) => t.id)).toEqual(["t1"]);
		expect(doc.stepEntities()).toBe(groups);
		doc.updateThruster("t1", { on: false });
		expect(doc.stepEntities().thrusters[0]?.on).toBe(false);

		const jointIds: string[] = [];
		doc.eachJoint((j) => jointIds.push(j.id));
		expect(jointIds).toEqual(["j1"]);

		const thrusterIds: string[] = [];
		doc.eachThruster((t) => thrusterIds.push(t.id));
		expect(thrusterIds).toEqual(["t1"]);

		const labelIds: string[] = [];
		doc.eachLabel((l) => labelIds.push(l.id));
		expect(labelIds).toEqual(["l1", "l2"]);

		// The array forms still agree (the iteration is exactly equivalent).
		expect(doc.joints().map((j) => j.id)).toEqual(jointIds);
		expect(doc.thrusters().map((t) => t.id)).toEqual(thrusterIds);
		const labelEntities = doc.all().filter((e) => e.kind === "label");
		expect(labelEntities.map((e) => e.id)).toEqual(labelIds);
	});
});

test("step groups preserve drive order across joint replacements, deletion and reset", () => {
	const doc = new SceneDocument();
	const origin = { x: 0, y: 0, rot: 0 };
	const add = (id: string, params: JointParams): void =>
		doc.add(makeJoint(id, params, "a", "b", origin, origin, origin));
	const drive = { ratio: 1, phaseA: 0, phaseB: 0 };
	add("a", { kind: "pin" });
	add("b", { kind: "belt", ...drive });
	add("c", { kind: "gear", ...drive });
	expect(doc.stepEntities().drives.map((j) => j.id)).toEqual(["b", "c"]);
	add("a", { kind: "gear", ...drive });
	expect(doc.stepEntities().drives.map((j) => j.id)).toEqual(["a", "b", "c"]);
	add("b", { kind: "pulley", wheelX: 0, wheelY: 0, length: 10 });
	expect(doc.stepEntities().pulleys.map((j) => j.id)).toEqual(["b"]);
	doc.remove("a");
	expect(doc.stepEntities().drives.map((j) => j.id)).toEqual(["c"]);
	doc.clear();
	expect(doc.stepEntities()).toEqual({
		thrusters: [],
		drives: [],
		pulleys: [],
		racks: [],
	});
});
