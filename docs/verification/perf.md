# Performance qualification (P5-T3, PRD G7)

Measured 2026-10-24, `main` at the P5-T3 commit, local hardware Chromium
(headed, `channel: "chromium"`, `--use-angle=metal --enable-gpu
--ignore-gpu-blocklist`, ProArt display at 120 Hz — the 120 fps readings are
the display cap, not a sim ceiling). Playwright perf config, 1 worker, 1000
measured rAF frames after 120 warmup frames, host-load guards ≤ 15 before
and after every sample (per the load-guarded measurement rule).

## Results

| Case | Bodies | Joints | fps | Load before → after |
|---|---|---|---|---|
| 200-box smoke | 200 | 0 | 120.0 | 6.82 → 7.56 |
| 500 mixed typical | 500 (6 materials, boxes+circles, settled stack) | 0 | 119.9–120.0 | 7.56 → 7.28 |
| Original machine stress | 990 (620 loose + 60 cart bodies + 305 rope beads + 5 static beams) | 50 pins + 300 rope links | **50.3** | 9.89 → 8.71 |

Budgets: 60 fps at 500 typical (met at display cap), documented 45 fps floor
for the 1000-body target. The original 990-body run measured 50.3 fps.

## What it took

- **Sprite-cached body rendering** (`src/renderer.ts`): the per-body
  `shadowBlur` fill measured **14 fps at 200 bodies** when paid every frame —
  exactly the PRD R2 trap. Bodies now rasterize once per (shape, material,
  staticness, dpr) into offscreen sprites and blit per frame; re-rasterized
  on zoom drift > 30%, shape/material change, or document restore. Only the
  hovered body takes the live glow path; selection outlines stay live
  strokes.
- **Headed measurement**: headless Chromium throttles rAF (~14 Hz measured
  against 120 fps headed on the identical page) — `playwright.perf.config.ts`
  now runs headed. A timing harness must not measure the throttle.
- **D17 rope total guard raised 192 → 384** (`src/lib/rope.ts`): the mandated
  rope-heavy stress workload (300+ beads) exceeded the old provisional cap.
  Guards bound abuse, not the perf target (PRD D17 updated).

## Sim-only headroom (probe, not gate)

200 settled boxes: 0.18 ms/tick sim-only (all sleeping) via `advanceTime`
probe — rendering was the entire 14 fps regression; the sim has ~90×
headroom at the typical scale.

## Frame-budget distribution (2026-10-24, cards batch C)

The gate now measures the frame-interval distribution, not just the fps mean
(a mean can hide systematic dropped frames). Same harness, one measured
window, p50/p95/max intervals reported per case:

| Case | fps | p50 | p95 | max |
|---|---|---|---|---|
| 200-box smoke | 119.8 | 8.3 ms | 9.9 ms | 18.2 ms |
| 500 mixed typical | 120.0 | 8.3 ms | 9.7 ms | 10.4 ms |
| Original 990-body machine stress | 120.0 | 8.3 ms | 9.8 ms | 10.3 ms |

New tail gate: 200-box and 500-typical p95 ≤ 25 ms (2.5× a 60 Hz frame).
The original 990-body case ran at the display cap with a 9.8 ms p95 — up from
50.3 fps in the pre-qualification run; the allocation-free render iteration
(each* walk, live-selection set, scratch Sets) removed the per-frame GC
churn that case was paying.

## Pointer-move handler cost (2026-10-24, measurement card)

Synthetic `pointermove` sweeps (5 × 61 moves, real PointerEvent dispatch
through the stage listener) with the 200-box scene loaded:

| moves | mean | p50 | p95 | max |
|---|---|---|---|---|
| 305 | 0.043 ms | <0.01 ms | 0.10 ms | 0.6 ms |

Even a 200 Hz pointer stream costs <2% of the 8.3 ms frame budget (p95).
The hover pick + worldFromEvent rebuild does not warrant optimization;
measured before touching it, per the card.

## Undo snapshot JSON cost (2026-10-24, measurement card)

`same()` (JSON.stringify compare per commit) and `cloneDocEntities()`,
measured on realistic box documents (bun bench, 100 iterations each):

| entities | same() | clone |
|---|---|---|
| 500 | 0.09 ms | 0.01 ms |
| 1000 | 0.16 ms | 0.02 ms |

Commits happen per user action, not per frame — 0.16 ms against an 8.3 ms
frame is noise. No optimization warranted.

## Cross-machine determinism (2026-10-24, final-review ticket)

Same scripted settle (drop a 25-half box at (0,−100), advanceTime 10 s, 600
ticks) on two machines — MacDaddy (Apple M4 Max, this workstation) and
MiniMac (Apple M4, fresh clone, headless Chromium):

| | x | y |
|---|---|---|
| M4 Max | −0.000797361193690449 | −24.99990081787109**7** |
| M4 | −0.000797361193690449 | −24.99990081787109**4** |

x bit-identical; y differs by exactly 1 ULP (3×10⁻¹⁵ absolute, 1.2×10⁻¹⁶
relative on the body's 25-unit half-height) — WASM float variance across
different silicon, far inside the e2e's 1e-9 fresh-session tolerance.
Within-machine runs are bit-exact across fresh sessions (e2e
sim-determinism.pw.ts). Determinism holds across sessions and machines at
physical relevance; last-bit float divergence across CPU models is
documented, not claimed away.

## Fixed-step CPU comparison (2026-12-14)

The original machine fixture at 4018db8 and c68a549 had five beams and
five 61-bead ropes. Its historical frame rates above apply to 990 bodies.
The current fixture adds ten loose bodies and checks the count at spawn.
Both builds below used 630 loose bodies, 60 cart bodies, 305 beads, five
beams and 350 joints for the stress case.

Against a868cc0, mean time per physics tick fell from 1.739 to 1.686 ms
for the 500-body pile (3.1% lower, three of five pairs faster) and from
3.715 to 3.500 ms for the 1000-body machine (5.8% lower, five of five
pairs faster). These are simulation timings only. Rendering and browser
frame pacing are outside this measurement.

Bun 1.4.5 on Linux x86-64, Rapier 0.21.0. Build fresh worlds from the
two machines.perf.pw.ts spawn functions using the debug API. Advance each
world 180 fixed ticks, then time ten blocks of 100 PhysicsWorld.step()
calls, swapping which build runs first each block and each repetition.
Check body and joint counts after each block. SHA-256 hashes of the ordered
body positions, rotations, linear and angular velocities and sleep flags
matched at all 100 comparisons. Load was checked at each block and both
ends of every pair, with a limit of 15.

| Bodies | Pair | Baseline ms / 1000 ticks | Updated ms / 1000 ticks | Load before | Load after | Peak load |
|---|---|---|---|---|---|---|
| 500 | 1 | 2006.88 | 2040.06 | 2.15 | 2.14 | 2.15 |
| 1000 | 1 | 5021.37 | 4745.25 | 2.14 | 2.19 | 2.21 |
| 500 | 2 | 2072.48 | 1909.00 | 2.19 | 2.18 | 2.19 |
| 1000 | 2 | 3471.77 | 3219.75 | 2.18 | 2.24 | 2.24 |
| 500 | 3 | 1502.67 | 1514.80 | 2.24 | 2.22 | 2.24 |
| 1000 | 3 | 3484.18 | 3266.15 | 2.22 | 2.27 | 2.27 |
| 500 | 4 | 1630.82 | 1488.65 | 2.27 | 2.27 | 2.27 |
| 1000 | 4 | 3492.88 | 3193.50 | 2.27 | 2.63 | 2.63 |
| 500 | 5 | 1481.04 | 1476.23 | 2.63 | 2.63 | 2.63 |
| 1000 | 5 | 3107.06 | 3076.94 | 2.63 | 2.53 | 2.63 |
