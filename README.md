# Par Physics Playground

A 2D physics sandbox for the desktop browser: draw shapes into a panable world, apply materials, join objects with pins, motors, springs and ropes, and build machines and Rube Goldberg contraptions.

Read [`PRD.md`](PRD.md) for the product requirements and phased plan; per-phase implementation plans live in [`plans/`](plans/).

## Editing shapes and attachments

Pause with **P** for precise placement. Click to place a box or circle, or drag to set its size. The drawing tool stays active and the new shape is selected. Press **V** to move it, pull a corner to resize it, or drag the ring to rotate it. Hold **Shift** during a move to lock the direction. The inspector accepts exact positions, local dimensions and angles while paused.

Press **J** and choose a joint. Drag between shapes or click the two endpoints. For a pulley, click once more to place the wheel. For a rope, click both ends for a straight span or draw a curved path. A rope endpoint in empty space stays fixed. **Esc** cancels placement. Use **V** to select an existing joint and edit its properties.

## Custom materials

Open **Inspector → Materials → New material**. Choose a name, color and pattern, then use the sliders or enter exact values for density (0.01–100), friction and restitution (both 0–1). Restitution controls bounce. You can also make a material brittle, flammable or meltable.

**Create** selects the material for new shapes. To change existing shapes, select them and choose **Apply to selection**. Editing a material updates every shape using it. Static shapes keep their terrain styling. Custom materials stay in this browser and travel with exported scenes.

## Development

Requires [bun](https://bun.sh) (pinned version: 1.4.4).

```sh
bun install            # bootstrap
make checkall          # fast gate: typecheck + lint + unit tests
make checkall-ci       # CI-parity gate: checkall + production build
make dev               # managed dev server on http://127.0.0.1:8113
make dev-stop          # stop the managed dev server
make clean             # stop the owned dev server, then remove build artifacts
```

Browser smoke tests run locally only (never in CI, per PRD D14). One-time prerequisite: `bunx playwright install chromium`. Then:

```sh
bunx playwright test   # boots its own dev server on port 8114
```

Visual-regression baselines for the HUD chrome (top bar, tool rail, context panel) also run locally only, in their own Playwright project on port 8116 (`DESIGN.md` is the contract they guard):

```sh
make visual           # compare against e2e-visual/__screenshots__/ baselines
make visual-update    # re-capture baselines after an intentional design change
```

CI (GitHub Actions) runs typecheck + lint + unit tests on every push and pull request. The `Deploy` workflow builds and publishes to GitHub Pages on every push to `main`.

Deployment: live at https://physics.pardev.net (DNS-only CNAME → `paulrobello.github.io`, custom domain registered on the repo, Actions-based Pages deploys).
