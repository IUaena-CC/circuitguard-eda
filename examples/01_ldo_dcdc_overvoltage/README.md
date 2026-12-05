# Case-01: Power Tree Overvoltage & Capacitor Derating

## Planted Faults
1. **PWR_FB_OVER_VOLTAGE**: `U2` (`SY8089AAAC`, `Vref = 0.6V`) feedback divider uses `R1 = 33kΩ (C4216)` & `R2 = 4.7kΩ (C23162)`, yielding `4.81V` directly into `U3` (`STM32G030K6T6`, `VDD_max = 3.6V`).
2. **CAP_DERATING_VIOLATION**: `C1` (`CL31A107MQHNNNE`, `6.3V`) sits on `VIN_12V (12V)`.
