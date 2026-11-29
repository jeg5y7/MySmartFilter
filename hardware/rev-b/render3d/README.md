# 3D outputs

- `../smartfilter-revb.step` — the assembled-board STEP (opens in any MCAD
  tool / online STEP viewer; import into the enclosure generator for
  fit-checks). Exported with
  `kicad-cli pcb export step --subst-models -o smartfilter-revb.step smartfilter-revb.kicad_pcb`
  (needs the `kicad-packages3d` library installed).
- `../smartfilter-revb.glb` — same assembly as binary glTF for web/AR
  viewers (drag into any glTF viewer).
- `render-*.png` — the preview renders.

Pipeline (reproducible): `step2glb.py` (OCP: STEP+colors -> GLB, run with
a python that has `cadquery-ocp`) then `shoot.js` (Playwright + three.js
GLTFLoader, `view.html`) for the PNGs.

Model notes: stock lib lacks ESP32-WROOM-32D and the 2.5 mm Sensirion DFN,
so U1/U3 use visually-equivalent stand-ins (see generate_board.py
MODEL_FIX). U4 uses Sensirion's official SDP810 publication model
(monitor.3dshapes/SDP810.step) with the transform in SDP810_Tube.kicad_mod.
