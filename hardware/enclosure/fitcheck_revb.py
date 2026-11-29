"""Fit-check assembly: Rev B base + populated PCB + wall-mounted SDP810.

Exports fitcheck-revb.step for visual verification (lid omitted).
Run: /usr/local/bin/python3 hardware/enclosure/fitcheck_revb.py
"""
import os

import cadquery as cq

import enclosure_usb_revb as enc

HERE = os.path.dirname(os.path.abspath(__file__))
REVB = os.path.join(HERE, "..", "rev-b")

board = cq.importers.importStep(os.path.join(REVB, "smartfilter-revb.step"))
sensor = cq.importers.importStep(
    os.path.join(REVB, "monitor.3dshapes", "SDP810.step"))

# Board: KiCad STEP has the board top at z=0 (body below); board bottom
# rests on the posts at z = FLOOR + PCB_POST_H.
board_z = enc.FLOOR + enc.PCB_POST_H + 1.6
board = board.translate((enc.BOARD_DX, 0, board_z))

# Sensor: native frame has barbs along -Y, pins +Y, body 29 wide in X.
# Rotate +90 about Z so barbs point +X (out the end wall), then seat the
# barb-side face against the wall pads.
sensor = sensor.rotate((0, 0, 0), (0, 0, 1), 90)
pad_face_x = enc.INT_L / 2 - enc.SEN_PAD_H
sensor = sensor.translate((pad_face_x - 0.76, 0, enc.SEN_BODY_CTR_Z))

assy = cq.Assembly()
assy.add(enc.base, name="base", color=cq.Color(0.85, 0.83, 0.78))
assy.add(board, name="board", color=cq.Color(0.16, 0.35, 0.26))
assy.add(sensor, name="sensor", color=cq.Color(0.75, 0.75, 0.78))
assy.export(os.path.join(HERE, "fitcheck-revb.step"))
print("wrote fitcheck-revb.step")
