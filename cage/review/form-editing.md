# Three studies in shaping the surface

Open the example projects from **File → Open project**. Each image below comes from the installed offline editor.

## Pull apart a junction

[Crossing](../examples/crossing.esper) starts with the cage hidden and a face selected on the tip. Hold **D** or click **Grab**, then hover over the crossing. The mint ring shows the brush radius. The faint cage shows the branch you can move. Tap or press **Tab** to switch. Drag sideways to pull that branch out. Roll the wheel mid-drag to spread the movement. Release to apply one edit.

| First branch | After Tab |
| --- | --- |
| [![Horizontal branch highlighted](choose-branch.png)](choose-branch.png) | [![Vertical branch highlighted](pull-branch.png)](pull-branch.png) |

Use **Surface** to move one side of a blend. Try **Volume** with a larger radius to influence both. Pins stay put. A hit too close to a pinned corner can refuse the pull to protect the remaining free control.

A 30 px displacement test followed points on the evaluated box, curl and inset skin. The largest measured jump in control motion when crossing the tested sample seams was 0.00069 px. The measurement covers the subdivision skin before blending. At a fusion the visible contour can move differently from the buried branch you pull.

## Edit past an existing fold

In [Pinched curl](../examples/pinched-curl.esper), press **Shift+E** to extrude the selected tip. The crossed edges in the first cell stay in place. Undo and try **I** for an inset. A loop cut must still have valid cells along its own path, even if the starting edge is far from a fold.

[![Extruding the opposite tip while retaining the pinch](edit-elsewhere.png)](edit-elsewhere.png)

The editor still checks newly created cells and seam connections. A completely flat remote shell can prevent a bridge or pocket if the fitted boundary has degenerate triangles. The older switch from 16 to 8 samples per chart edge above twelve faces can also slightly shift the fitted skin of a separate piece.

## Inspect a fine tip

Open [Needle](../examples/needle.esper), choose **File → Mesh Preview**, then toggle **Thin detail**. The amber marks show where the width approaches the distance grid spacing. Zoom in and switch on **Wireframe** to see the triangles along the tip. **Save GLB** uses the same mesh density as File. Done and Escape leave the working camera alone.

[![The needle and its thin-detail markers](inspect-tip.png)](inspect-tip.png)

The needle has a tip 1% of the width of its body. The evaluated surface ends at Z = 1.384721. Moving the opposite wall in small steps used to change how much of the tip survived export. These are maximum vertex heights measured from actual Standard OBJ files.

| Wall movement | Previous Z | Updated Z |
| ---: | ---: | ---: |
| 0 | 0.826775 | 1.382068 |
| 0.005 | 1.359732 | 1.389863 |
| 0.010 | 0.823778 | 1.388333 |
| 0.015 | 0.806313 | 1.386605 |

The new sampling is bounded. At extreme zoom a narrow tilted strand can gain thickness. All 60 gaps in a paired-wall stress test stayed open, but four angled pairs with 0.010-unit walls lost some wall material. The amber indicators are inspection aids, and a clear view cannot guarantee every feature survived.

## Cost of keeping the tip visible

I timed the field preparation step alone on this workstation using the SIMD kernel in Node. I alternated the old and new kernels, moved one control in 0.0005-unit increments and recorded the median of 24 calls after eight warmups. The display pixel size was 0.018 model units. These numbers exclude drawing and input handling. The settled NRRD files for the box and curl matched their previous hashes.

| Shape | Previous | Updated |
| --- | ---: | ---: |
| Rounded box | 10.17 ms | 10.10 ms |
| Curled tentacle | 6.90 ms | 7.08 ms |
| Needle | 15.46 ms | 34.15 ms |

The needle takes longer because it maintains the detailed field even during a drag. That prevents the tip vanishing during the edit and returning on release.

## Interaction timings after optimization

These measurements compare two builds with adaptive resolution enabled. Each row times one operation on the same workstation. The two builds alternated after loading the same example. The values are medians after eight warmups.

| Operation | Before | After |
| --- | ---: | ---: |
| Pick and prepare a small Surface Grab on a 64-cell beam | 5.27 ms | 1.11 ms |
| Prepare rounded box field | 8.95 ms | 8.24 ms |
| Prepare curled tentacle field | 6.44 ms | 6.22 ms |
| Prepare Needle field | 29.78 ms | 23.34 ms |
| Prepare Crossing field | 52.64 ms | 46.28 ms |
| Draw one Fine curl preview frame at 900 × 450 | 11.67 ms | 4.44 ms |
| Encode a GLB from the open Fine curl preview | 41.24 ms | 2.09 ms |

The Grab measurement starts at a known surface position and includes the material pick, falloff and motion compensation. The preview measurements exclude opening the dialog, extracting the initial mesh and saving to disk. The first extraction still costs about as much as before. Crossing remains the most expensive field because the two sides of the junction need an accurate contact search.

I also timed 37 moving Grab frames per model after eight warmups in headless Chrome at 1270 × 840. This includes waiting for the next animation frame, so display scheduling affects the result. The box median changed little. The two more demanding edits improved at both the median and the 95th percentile.

| Grab example | Median before | Median after | 95th percentile before | 95th percentile after |
| --- | ---: | ---: | ---: | ---: |
| Rounded box | 18.6 ms | 19.0 ms | 22.7 ms | 20.0 ms |
| Needle | 39.1 ms | 34.7 ms | 43.1 ms | 35.4 ms |
| Crossing | 64.6 ms | 59.2 ms | 67.5 ms | 62.4 ms |

The field, shading and export checks matched the previous build across 48 editing poses in both kernels. Comparing six examples in both mesh densities also gave 240 pixel-identical preview frames and 12 byte-identical GLBs with an offset export origin.

## Repeat the checks

Run `node a working branch` from the project directory for current timings. To compare against a previous build, pass its source directory, including the matching built `index.html`, as the last argument.

After rebuilding, run `node test-local-topology.mjs`, `node test-surface-grab.mjs`, `node test-kernels.mjs` and `node test-adaptive-resolution.mjs` for the numerical checks. The Playwright tests `test-surface-grab-ui.cjs`, `test-grab-handoff-ui.cjs` and `test-mesh-preview-ui.cjs` cover the installed editor, history, pen input, brush switching and byte equality of preview and exported GLB.
