import { expect, test } from "@playwright/test";

/**
 * Page-level scrollbar guard (Paul, 2026-10-24): the header's overflow must
 * scroll inside #top-bar, never the page — a page horizontal scrollbar also
 * pushes the 100vh app grid into vertical scroll (the status bar read as the
 * culprit). innerWidth vs clientWidth is the scrollbar detector: any page
 * scrollbar makes the two differ.
 */

test("the page never scrolls; a narrow header scrolls horizontally", async ({
	page,
}) => {
	await page.setViewportSize({ width: 640, height: 600 });
	await page.goto("/?debug=1");
	await page.waitForFunction(() => window.__ppg !== undefined);

	const m = await page.evaluate(() => ({
		innerW: window.innerWidth,
		innerH: window.innerHeight,
		clientW: document.documentElement.clientWidth,
		clientH: document.documentElement.clientHeight,
		barBottom: document.querySelector("#status-bar")!.getBoundingClientRect()
			.bottom,
		headerScrollW: document.querySelector("#top-bar")!.scrollWidth,
		headerClientW: document.querySelector("#top-bar")!.clientWidth,
	}));
	// No page scrollbars in either axis at a header-overflowing width.
	expect(m.clientW).toBe(m.innerW);
	expect(m.clientH).toBe(m.innerH);
	// The status bar sits fully inside the viewport.
	expect(m.barBottom).toBeLessThanOrEqual(m.innerH);
	// The header holds its overflow as horizontal scroll room.
	expect(m.headerScrollW).toBeGreaterThan(m.headerClientW);
});

for (const width of [390, 1440]) {
	test(`editor controls remain usable at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/?debug=1");
		await page.waitForFunction(() => window.__ppg !== undefined);
		const inspector = page.locator("#context-panel");
		const toggle = page.locator("#inspector-toggle");
		await expect(inspector).toBeVisible({ visible: width === 1440 });
		if (width === 390) await toggle.click();
		await inspector.locator('[data-mat-id="rubber"]').click();
		await expect(inspector.locator("[data-bounce]")).toHaveText("0.85");
		await toggle.click();
		await expect(inspector).toBeHidden();
		await page.locator('[data-scenes="open"]').click();
		await page.locator('[data-scenes="save-name"]').click();
		await page.keyboard.press("Escape");
		await page.locator('[data-sim="pause"]').click();
		await expect(page.locator('[data-sim="pause"]')).toHaveAttribute(
			"aria-pressed",
			"false",
		);
		await page.keyboard.press("p");
		await expect(page.locator(".play-icon")).toBeVisible();
		await page.locator('[data-tool="box"]').click();
		const stage = await page.locator("#stage").boundingBox();
		if (!stage) throw new Error("Missing stage");
		await page.mouse.click(stage.x + 100, stage.y + 120);
		expect(await page.evaluate(() => window.__ppg?.bodyIds().length)).toBe(1);
		await page.locator("#zoom-in").click();
		await expect(page.locator("#zoom-level")).toHaveText("125%");
		await page.locator("#zoom-out").click();
		await expect(page.locator("#zoom-level")).toHaveText("100%");
		await page.locator("#fit-bodies").click();
		const camera = await page.evaluate(() => window.__ppg?.cameraState());
		if (!camera) throw new Error("Missing camera");
		expect(camera.zoom).toBeGreaterThan(1);
		expect(100 * camera.zoom + camera.offsetX).toBeCloseTo(stage.width / 2);
		await page.locator("#zoom-level").click();
		await expect(page.locator("#zoom-level")).toHaveText("100%");
	});
}
