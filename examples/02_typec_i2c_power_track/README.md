# Case-02: Type-C CC Missing + I2C Missing Pull-Up + Undersized Power Trace

## Planted Faults
1. **TYPEC_MISSING_CC_PD**: `J1` Type-C `A5(CC1)` and `B5(CC2)` marked NC without `5.1kΩ` pull-down resistors.
2. **I2C_MISSING_PULLUP**: `I2C_SDA` and `I2C_SCL` between `U2` (`AT24C256C`) and `U3` (`STM32G030K6T6`) lack pull-up resistors.
3. **PCB_TRACE_CURRENT_UNDERSIZE**: `VBUS` (`1.5A` load, IPC-2221 min `20.66mil`) routed at `6mil`.
