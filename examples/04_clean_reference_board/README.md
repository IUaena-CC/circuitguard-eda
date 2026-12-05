# Case-04 Clean Reference Board (`BREATH-555 呼吸灯`)

Golden reference baseline project used for CircuitGuard's zero-false-positive regression and 100% netlist equivalence testing.

## Specifications
- **Circuit**: USB Type-C 5V input -> TP4056 1S LiPo charger (`R3 = 2kΩ`) -> CMOS `TLC555CDR` breathing LED oscillator + S8050 emitter-follower driver (`C6 = 100µF`)
- **Components**: 25 electronic LCSC parts (`gge1` .. `gge25`)
- **Schematic Nets**: 19 electrical nets (79 pins total: 72 connected pins + 7 `NO_CONNECT` pins)
- **PCB Layout**: `45.01mm × 30.00mm` (`1772 × 1181 mil`), 2-layer board, 153 copper track segments (`10 mil` signal / power traces), 1 via (`VBAT`), Bottom `GND` solid pour, ERC = 0 errors, DRC = 0 errors

## Files
- `breath-555 呼吸灯.eprj3` — Project manifest
- `sch/Schematic1/p1.esch2` — Schematic page + embedded SYMBOL / DEVICE libraries
- `pcb/pcb1_1.epcb2` — PCB document + embedded FOOTPRINT / SYMBOL / DEVICE libraries
- `panel/panel1.epan2` — Panel document
- `reference/expected_netlist.json` — Ground-truth JLCEDA Pro exported netlist (`v2.0.0`)
