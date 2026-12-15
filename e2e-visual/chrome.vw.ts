import { expect, test } from "@playwright/test";

// Visual-regression baselines for the P3-T4 impeccable pass: top bar (sim
// controls), tool rail, and the context panel — chrome only, never the
// canvas (the physics render is not pixel-deterministic). Local-only per
// D14. Update baselines with:
//   bunx playwright test --config playwright.visual.config.ts --update-snapshots

async function boot(page: import("@playwright/test").Page): Promise<void> {
	await page.goto("/");
	await page.waitForTimeout(600);
}

test("top bar with sim controls", async ({ page }) => {
	await boot(page);
	const bar = page.locator("#top-bar");
	await expect(bar).toBeVisible();
	await expect(bar).toHaveScreenshot("top-bar.png");
});

test("tool rail at rest and armed", async ({ page }) => {
	await boot(page);
	const rail = page.locator("#tool-rail");
	await expect(rail).toBeVisible();
	await expect(rail).toHaveScreenshot("tool-rail.png");
	// Armed (hover) state of a second tool.
	await page.hover("[data-tool='circle']");
	await page.waitForTimeout(250);
	await expect(rail).toHaveScreenshot("tool-rail-hover.png");
});

test("context panel: palette, editor open, selection glow", async ({
	page,
}) => {
	await boot(page);
	const panel = page.locator("#context-panel");
	await expect(panel).toBeVisible();
	await expect(panel).toHaveScreenshot("context-panel.png");
	// Material editor open (raised card, primary action).
	await page.click("[data-mat-new]");
	await page.waitForTimeout(250);
	await expect(panel).toHaveScreenshot("context-panel-editor.png");
});
