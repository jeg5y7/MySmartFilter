#!/usr/bin/env python3
"""STEP (with XCAF colors) -> binary glTF, via OCP."""
import sys

from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.IFSelect import IFSelect_RetDone
from OCP.Message import Message_ProgressRange
from OCP.RWGltf import RWGltf_CafWriter
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.collections import IndexedDataMap_TCollection_AsciiString_TCollection_AsciiString as FileInfoMap
from OCP.TCollection import TCollection_ExtendedString, TCollection_AsciiString
from OCP.TDocStd import TDocStd_Document
from OCP.XCAFDoc import XCAFDoc_DocumentTool
from OCP.TopoDS import TopoDS_Shape

src, dst = sys.argv[1], sys.argv[2]

doc = TDocStd_Document(TCollection_ExtendedString("doc"))
reader = STEPCAFControl_Reader()
reader.SetColorMode(True)
reader.SetNameMode(True)
status = reader.ReadFile(src)
assert status == IFSelect_RetDone, f"STEP read failed: {status}"
assert reader.Transfer(doc), "STEP transfer failed"

# mesh every free shape
from OCP.collections import Sequence_TDF_Label
shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
labels = Sequence_TDF_Label()
shape_tool.GetFreeShapes(labels)
for i in range(1, labels.Length() + 1):
    shape = TopoDS_Shape()
    if shape_tool.GetShape_s(labels.Value(i), shape):
        BRepMesh_IncrementalMesh(shape, 0.08, False, 0.4, True)

writer = RWGltf_CafWriter(TCollection_AsciiString(dst), True)  # True = binary .glb
meta = FileInfoMap()
ok = writer.Perform(doc, meta, Message_ProgressRange())
assert ok, "glTF write failed"
print("wrote", dst)
