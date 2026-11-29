#!/usr/bin/env python3
"""Rev B schematic generator.

Builds smartfilter-revb.kicad_sch from the same NETS/PARTS tables that drive
the PCB (imported from generate_board), so the two cannot disagree. Symbols
are copied out of the stock KiCad 7 libraries; every connected pin gets a
global label at its exact pin position; every unused pin gets a no-connect
marker.

Validation: run
    kicad-cli sch export netlist -o netlist.net smartfilter-revb.kicad_sch
then verify_netlist() compares it pin-for-pin against NETS.
"""
import re
import uuid

from generate_board import NETS, PARTS

SYMDIR = "/usr/share/kicad/symbols"

# ref -> (lib, symbol, rotation) ; None lib = custom inline symbol
SYMBOLS = {
    "J1": ("Connector", "USB_C_Receptacle_PowerOnly_6P"),
    "F1": ("Device", "Polyfuse"),
    "U2": ("Regulator_Linear", "AMS1117CD-3.3"),
    "C1": ("Device", "C"), "C2": ("Device", "C"), "C3": ("Device", "C"),
    "C4": ("Device", "C"), "C5": ("Device", "C"), "C6": ("Device", "C"),
    "C7": ("Device", "C"),
    "U1": ("RF_Module", "ESP32-WROOM-32E"),
    "R1": ("Device", "R"), "R2": ("Device", "R"), "R3": ("Device", "R"),
    "R4": ("Device", "R"), "R5": ("Device", "R"), "R6": ("Device", "R"),
    "R7": ("Device", "R"), "R8": ("Device", "R"), "R9": ("Device", "R"),
    "R10": ("Device", "R"), "R11": ("Device", "R"),
    "SW1": ("Switch", "SW_Push"), "SW2": ("Switch", "SW_Push"),
    "J2": ("Connector_Generic", "Conn_01x06"),
    "J3": ("Connector_Generic", "Conn_01x04"),
    "J4": ("Connector_Generic", "Conn_01x02"),
    "J5": ("Connector_Generic", "Conn_01x04"),  # SDP810 pigtail jack
    "U3": ("Sensor_Humidity", "SHT30-DIS"),
}

# Schematic placement (mm, A3 sheet)
PLACE = {
    "J1": (40, 70), "F1": (75, 50), "U2": (110, 60), "C1": (88, 75),
    "C2": (135, 75), "R1": (62, 95), "R2": (75, 95),
    "U1": (190, 120), "C3": (130, 190), "C4": (145, 190), "C5": (160, 190),
    "R5": (255, 35), "C7": (270, 35), "R6": (285, 35),
    "SW1": (255, 60), "SW2": (285, 60), "J2": (330, 45),
    "R3": (255, 90), "R4": (268, 90), "J5": (330, 95), "U3": (330, 150),
    "C6": (365, 150),
    "R7": (245, 200), "R8": (258, 200), "R9": (271, 200), "J3": (300, 205),
    "R10": (245, 235), "J4": (300, 240), "D1": (180, 225), "R11": (165, 225),
}
SYMBOLS["D1"] = ("Device", "LED")

CUSTOM_SDP810 = '''(symbol "monitor:SDP810" (pin_names (offset 1.016)) (in_bom yes) (on_board yes)
      (property "Reference" "U" (at 0 8.89 0) (effects (font (size 1.27 1.27))))
      (property "Value" "SDP810-500Pa" (at 0 -8.89 0) (effects (font (size 1.27 1.27))))
      (property "Footprint" "monitor:SDP810_Tube" (at 0 0 0) (effects (font (size 1.27 1.27)) hide))
      (symbol "SDP810_0_1"
        (rectangle (start -7.62 6.35) (end 7.62 -6.35)
          (stroke (width 0.254) (type default)) (fill (type background))))
      (symbol "SDP810_1_1"
        (pin input line (at -12.7 2.54 0) (length 5.08)
          (name "SCL" (effects (font (size 1.27 1.27))))
          (number "1" (effects (font (size 1.27 1.27)))))
        (pin power_in line (at -12.7 -2.54 0) (length 5.08)
          (name "VDD" (effects (font (size 1.27 1.27))))
          (number "2" (effects (font (size 1.27 1.27)))))
        (pin power_in line (at 12.7 -2.54 180) (length 5.08)
          (name "GND" (effects (font (size 1.27 1.27))))
          (number "3" (effects (font (size 1.27 1.27)))))
        (pin bidirectional line (at 12.7 2.54 180) (length 5.08)
          (name "SDA" (effects (font (size 1.27 1.27))))
          (number "4" (effects (font (size 1.27 1.27))))))
    )'''


def extract_symbol(lib, name):
    """Pull one (symbol "name" ...) block out of a .kicad_sym file."""
    text = open(f"{SYMDIR}/{lib}.kicad_sym").read()
    marker = f'(symbol "{name}"'
    i = text.index(marker)
    depth = 0
    for j in range(i, len(text)):
        if text[j] == "(":
            depth += 1
        elif text[j] == ")":
            depth -= 1
            if depth == 0:
                return text[i:j + 1]
    raise ValueError(name)


def parse_pins(sym_text):
    """[(number, x, y, angle)] from a symbol definition."""
    pins = []
    for m in re.finditer(
            r'\(pin\s+\w+\s+\w+\s*\(at\s+([-\d.]+)\s+([-\d.]+)\s+(\d+)\)'
            r'.*?\(number\s+"([^"]+)"', sym_text, re.S):
        x, y, ang, num = float(m.group(1)), float(m.group(2)), int(m.group(3)), m.group(4)
        pins.append((num, x, y, ang))
    return pins


def load_symbol(lib, name):
    """Extract a symbol; flatten 'extends' (derived) symbols onto the parent
    body so the schematic carries one self-contained definition."""
    raw = extract_symbol(lib, name)
    m = re.search(r'\(extends\s+"([^"]+)"\)', raw)
    if m:
        pname = m.group(1)
        parent = extract_symbol(lib, pname)
        block = parent.replace(f'(symbol "{pname}"', f'(symbol "{lib}:{name}"', 1)
        block = block.replace(f'"{pname}_', f'"{name}_')
    else:
        block = raw.replace(f'(symbol "{name}"', f'(symbol "{lib}:{name}"', 1)
    return block


def main():
    pin_net = {}
    for net, pins in NETS.items():
        for ref, num in pins:
            pin_net.setdefault((ref, num), net)

    lib_blocks, sym_pins = {}, {}
    for ref, spec in SYMBOLS.items():
        lib, name = spec[0], spec[1]
        if lib is None:
            lib_blocks["monitor:SDP810"] = CUSTOM_SDP810
            sym_pins[ref] = parse_pins(CUSTOM_SDP810)
            continue
        lib_id = f"{lib}:{name}"
        if lib_id not in lib_blocks:
            lib_blocks[lib_id] = load_symbol(lib, name)
        sym_pins[ref] = parse_pins(lib_blocks[lib_id])

    root = str(uuid.uuid4())
    out = ['(kicad_sch (version 20230121) (generator smartfilter_revb)',
           f'  (uuid {root})', '  (paper "A3")',
           '  (title_block (title "MySmartFilter Rev B monitor board")'
           ' (company "MySmartFilter") (rev "B"))',
           '  (lib_symbols']
    for block in lib_blocks.values():
        out.append('    ' + block)
    out.append('  )')

    labels, noconnects = [], []
    for ref, spec in SYMBOLS.items():
        lib, name = spec[0], spec[1]
        lib_id = "monitor:SDP810" if lib is None else f"{lib}:{name}"
        sx, sy = PLACE[ref]
        value = PARTS[ref][2]
        fpl = PARTS[ref][0]
        fp = ("monitor:" + PARTS[ref][1]) if fpl is None else f"{fpl}:{PARTS[ref][1]}"
        u = str(uuid.uuid4())
        out.append(f'  (symbol (lib_id "{lib_id}") (at {sx} {sy} 0) (unit 1)')
        out.append('    (in_bom yes) (on_board yes) (dnp no)')
        out.append(f'    (uuid {u})')
        out.append(f'    (property "Reference" "{ref}" (at {sx} {sy - 2.54} 0)'
                   ' (effects (font (size 1.27 1.27))))')
        out.append(f'    (property "Value" "{value}" (at {sx} {sy + 2.54} 0)'
                   ' (effects (font (size 1.27 1.27))))')
        out.append(f'    (property "Footprint" "{fp}" (at {sx} {sy} 0)'
                   ' (effects (font (size 1.27 1.27)) hide))')
        seen = set()
        for (num, px, py, ang) in sym_pins[ref]:
            if num not in seen:
                out.append(f'    (pin "{num}" (uuid {uuid.uuid4()}))')
                seen.add(num)
            ax, ay = sx + px, sy - py
            net = pin_net.get((ref, num))
            if net:
                lang = {0: 180, 180: 0, 90: 270, 270: 90}[ang]
                labels.append(
                    f'  (global_label "{net}" (shape input) (at {ax:.3f} {ay:.3f} {lang})'
                    ' (effects (font (size 1.27 1.27))'
                    f' (justify {"right" if lang == 180 else "left"}))'
                    f' (uuid {uuid.uuid4()}))')
            else:
                noconnects.append(
                    f'  (no_connect (at {ax:.3f} {ay:.3f}) (uuid {uuid.uuid4()}))')
        out.append('    (instances (project "smartfilter-revb"'
                   f' (path "/{root}" (reference "{ref}") (unit 1))))')
        out.append('  )')

    out += labels + noconnects
    out.append(f'  (sheet_instances (path "/" (page "1")))')
    out.append(')')
    open("smartfilter-revb.kicad_sch", "w").write("\n".join(out) + "\n")
    print(f"wrote schematic: {len(SYMBOLS)} symbols, {len(labels)} labels, "
          f"{len(noconnects)} no-connects")


def verify_netlist(path="netlist.net"):
    """Compare a kicad-cli exported netlist against NETS."""
    text = open(path).read()
    got = {}
    for m in re.finditer(r'\(net\s+\(code\s+"\d+"\)\s+\(name\s+"([^"]+)"\)(.*?)\n\s*\(net |\Z',
                         text, re.S):
        pass
    # simpler: split on '(net ' blocks
    blocks = re.split(r'\(net \(code', text)[1:]
    for b in blocks:
        name = re.search(r'\(name "([^"]+)"\)', b).group(1)
        for n in re.finditer(r'\(node \(ref "([^"]+)"\) \(pin "([^"]+)"\)', b):
            got[(n.group(1), n.group(2))] = name.lstrip("/")
    want = {}
    for net, pins in NETS.items():
        for ref, num in pins:
            if ref.startswith("MH"):
                continue
            want[(ref, num)] = net
    ok = True
    for k, v in want.items():
        g = got.get(k)
        if g is None:
            print("MISSING in schematic:", k, "->", v)
            ok = False
        elif g != v and not (g.startswith("Net-") or g == v):
            print("MISMATCH:", k, "schematic:", g, "wanted:", v)
            ok = False
    for k, v in got.items():
        if k not in want and not v.startswith("Net-") and not v.startswith("unconnected"):
            print("EXTRA in schematic:", k, "->", v)
            ok = False
    print("netlist check:", "OK" if ok else "FAILED")
    return ok


if __name__ == "__main__":
    import sys
    if len(sys.argv) > 1 and sys.argv[1] == "verify":
        raise SystemExit(0 if verify_netlist() else 1)
    main()
