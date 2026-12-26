# HORUS Workbench visual review

These Chromium captures use the Adaptive QEC starter at 1920 × 1080 in local production builds. The first comparison uses [main at b447c67](https://github.com/quantum-osiris/quantum-ide/commit/b447c67dbce58739f65503418fc516c8f60b0abe), including the visual changes in [#94](https://github.com/quantum-osiris/quantum-ide/pull/94). The browser runs the simulator. The coupling maps use static fixtures.

## Current main and this draft

| View | Main through #97 | Proposed Workbench |
| --- | --- | --- |
| Light editor | ![Main light editor](main-light-workbench.png) | ![Light editor and project rail](after-light-workbench.png) |
| Dark editor | ![Main dark editor](main-dark-workbench.png) | ![Dark editor and project rail](after-dark-workbench.png) |
| Light routing | ![Main light map](main-light-topology.png) | ![Light qubit and route selection](after-light-routing.png) |
| Dark routing | ![Main dark map](main-dark-topology.png) | ![Dark qubit and route selection](after-dark-routing.png) |
| Light state and faults | ![Main light state](main-light-bloch.png) | ![Light Bloch vectors and syndrome comparison](after-light-bloch.png) |
| Dark state and faults | ![Main dark state](main-dark-bloch.png) | ![Dark Bloch vectors and syndrome comparison](after-dark-bloch.png) |

## Original [#93](https://github.com/quantum-osiris/quantum-ide/pull/93) baseline

The standalone coupling maps and Bloch cards first appeared in #94. The #93 comparisons show the earlier wire diagram and adaptive QEC panel. Open any image to inspect it at native size.

### Light

| PR #93 | Workbench update |
| --- | --- |
| ![16 lines and stacked controls](before-light-workbench.png) | ![Two toolbars and 30 lines](after-light-workbench.png) |
| ![Prior circuit](before-light-tab-visualizer.png) | ![Parallel wire diagram and zcheck selection](after-light-gene.png) |
| ![Prior adaptive QEC output](before-light-adaptive-qec-panel.png) | ![Bloch vectors and the two arms of fault injection](after-light-bloch.png) |

### Dark

| PR #93 | Workbench update |
| --- | --- |
| ![Prior dark editor](before-dark-workbench.png) | ![Updated dark editor](after-dark-workbench.png) |
| ![Prior dark circuit](before-dark-tab-visualizer.png) | ![Parallel wire diagram and zcheck selection](after-dark-gene.png) |
| ![Prior dark adaptive QEC output](before-dark-adaptive-qec-panel.png) | ![Bloch vectors and matched control](after-dark-bloch.png) |

## Linked views

| Light | Dark |
| --- | --- |
| ![Heron and QCCD](after-light-topology.png) | ![Heron and QCCD](after-dark-topology.png) |
| ![q3 selected in both graphs and source](after-light-routing.png) | ![q3 selected in both graphs and source](after-dark-routing.png) |
| ![Pass-optimized IR](after-light-passes.png) | ![Pass-optimized IR](after-dark-passes.png) |
| ![Phone editor](phone-light-workbench.png) | ![Phone editor](phone-dark-workbench.png) |

## Check the interactions

1. Open **Genes** and pin `zcheck`. Its four calls lower to 12 gates. Click one `zcheck() @ […]` call to narrow the selection to its three gates.
2. In **Circuit & Topology**, use the arrow keys to move between wire, optimized and map views. Press Enter or Space on a qubit to keep it selected. **Clear highlight** clears the selection.
3. Compare **Linear snake** and **Degree-centered**. The [FIXTURE] Heavy-Hex model gives 27 and 9 routing SWAPs respectively for this source. QCCD assumes full connectivity and omits transport time. Neither value is hardware evidence.
4. Select **State & QEC** to inspect reduced qubit states. The [SIM] Bloch spheres use the active result. For noisy static circuits the spheres show the ideal reference. Dynamic circuits show the final sampled trajectory.
5. The independent five-qubit [SIM] comparison uses an ideal matched control. X on q1 recovers the three data bits in all 1,024 shots. Z on q1 demonstrates a fault that the bit-flip code does not correct. Loading the example requires an explicit editor action.

The phone captures are 390 × 844. Dense diagrams pan inside the canvas and the inspection tabs scroll as one row. The layout preserves previously saved editor heights.
