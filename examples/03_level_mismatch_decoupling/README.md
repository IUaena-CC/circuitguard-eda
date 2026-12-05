# Case-03: 5V->3.3V Level Mismatch, Reversed P-MOS & Far Decoupling Capacitor

## Planted Faults
1. **IO_LEVEL_EXCEED_MAX**: `U2` (`PCF8574AT`, powered at `5V`) drives `P0 -> SENSOR_5V_OUT` directly into `U3` (`STM32G030K6T6`, `VDD = 3.3V`, non-5V-tolerant `PA0`).
2. **MOS_BODY_DIODE_REVERSE**: `Q1` (`AO3401A`) has `S` connected to external input `J1` (`VIN_RAW_5V`) and `D` to downstream `VCC_5V`.
3. **PCB_DECOUPLING_TOO_FAR**: `C3` (`VDD_3V3`) sits on the far left of the PCB `~28mm` away from `U3` pad `4` (`VDD`).
