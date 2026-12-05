export interface RegulatorFixedSpec {
  kind: 'regulator_fixed';
  partFamily: string;
  voutV: number;
  vinMinV: number;
  vinMaxV: number;
  ioutMaxA: number;
  vinPins: string[];
  voutPins: string[];
  gndPins: string[];
  enPins?: string[];
  enRequiresPullup?: boolean;
  requiresDecoupling?: boolean;
  notes?: string;
}

export interface RegulatorAdjSpec {
  kind: 'regulator_adj';
  partFamily: string;
  topology: 'ldo' | 'buck' | 'boost';
  vrefV: number;
  vinMinV: number;
  vinMaxV: number;
  ioutMaxA: number;
  vinPins: string[];
  voutPins?: string[];
  lxPins?: string[];
  fbPins: string[];
  gndPins: string[];
  enPins?: string[];
  enRequiresPullup?: boolean;
  requiresDecoupling?: boolean;
  notes?: string;
}

export interface ChargerSpec {
  kind: 'charger';
  partFamily: string;
  vinMinV: number;
  vinMaxV: number;
  vbatV: number;
  progK: number;
  maxChargeCurrentA: number;
  vinPins: string[];
  batPins: string[];
  progPins: string[];
  gndPins: string[];
  enPins?: string[];
  enRequiresPullup?: boolean;
  requiresDecoupling?: boolean;
  notes?: string;
}

export interface IcSpec {
  kind: 'ic';
  partFamily: string;
  vddMinV: number;
  vddMaxV: number;
  nominalVddV?: number;
  defaultIoMaxV?: number;
  fiveVoltTolerantPins?: string[];
  vddPins: string[];
  gndPins: string[];
  i2cPins?: string[];
  resetPins?: string[];
  resetHasInternalPullup?: boolean;
  outputPins?: string[];
  drivesRailVoltage?: boolean;
  requiresDecoupling?: boolean;
  notes?: string;
}

export interface MosfetSpec {
  kind: 'mosfet';
  partFamily: string;
  channel: 'P' | 'N';
  vdsMaxV: number;
  gatePin: string;
  sourcePin: string;
  drainPin: string;
  notes?: string;
}

export interface BjtSpec {
  kind: 'bjt';
  partFamily: string;
  polarity: 'NPN' | 'PNP';
  notes?: string;
}

export interface UsbTypeCSpec {
  kind: 'usb_typec';
  partFamily: string;
  vbusNominalV: number;
  vbusPins: string[];
  cc1Pins: string[];
  cc2Pins: string[];
  gndPins: string[];
  notes?: string;
}

export type DatasheetSpec =
  | RegulatorFixedSpec
  | RegulatorAdjSpec
  | ChargerSpec
  | IcSpec
  | MosfetSpec
  | BjtSpec
  | UsbTypeCSpec;

export interface CuratedDbEntry {
  id: string;
  lcscIds: string[];
  mpnPatterns: RegExp[];
  spec: DatasheetSpec;
}

export const CURATED_DATASHEET_DB: CuratedDbEntry[] = [
  {
    id: 'AMS1117-5.0',
    lcscIds: ['C6187'],
    mpnPatterns: [/AMS1117-5\.0/i, /LM1117.*5\.0/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'AMS1117-5.0',
      voutV: 5.0,
      vinMinV: 6.5,
      vinMaxV: 15.0,
      ioutMaxA: 1.0,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', '4', 'VOUT'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'AMS1117-3.3',
    lcscIds: ['C6186'],
    mpnPatterns: [/AMS1117-3\.3/i, /LM1117.*3\.3/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'AMS1117-3.3',
      voutV: 3.3,
      vinMinV: 4.5,
      vinMaxV: 15.0,
      ioutMaxA: 1.0,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', '4', 'VOUT'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'AMS1117-ADJ',
    lcscIds: ['C6188'],
    mpnPatterns: [/AMS1117-ADJ/i, /LM1117.*ADJ/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'AMS1117-ADJ',
      topology: 'ldo',
      vrefV: 1.25,
      vinMinV: 4.5,
      vinMaxV: 15.0,
      ioutMaxA: 1.0,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', '4', 'VOUT'],
      fbPins: ['1', 'ADJ', 'FB'],
      gndPins: [],
      requiresDecoupling: true,
    },
  },
  {
    id: 'ME6211C33',
    lcscIds: ['C82942', 'C23655'],
    mpnPatterns: [/ME6211C33/i, /XC6206P332/i, /HT7333/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'ME6211C33',
      voutV: 3.3,
      vinMinV: 3.6,
      vinMaxV: 6.0,
      ioutMaxA: 0.5,
      vinPins: ['1', 'VIN'],
      voutPins: ['5', 'VOUT'],
      gndPins: ['2', 'VSS', 'GND'],
      enPins: ['3', 'CE', 'EN'],
      enRequiresPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'SY8089',
    lcscIds: ['C78988', 'C78989'],
    mpnPatterns: [/SY8089/i, /SY8088/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'SY8089',
      topology: 'buck',
      vrefV: 0.6,
      vinMinV: 2.7,
      vinMaxV: 5.5,
      ioutMaxA: 2.0,
      vinPins: ['4', 'IN', 'VIN'],
      lxPins: ['3', 'LX', 'SW'],
      fbPins: ['5', 'FB'],
      gndPins: ['2', 'GND'],
      enPins: ['1', 'EN'],
      enRequiresPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'MT3608',
    lcscIds: ['C84817', 'C296295'],
    mpnPatterns: [/MT3608/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'MT3608',
      topology: 'boost',
      vrefV: 0.6,
      vinMinV: 2.0,
      vinMaxV: 24.0,
      ioutMaxA: 2.0,
      vinPins: ['5', 'VIN', 'IN'],
      lxPins: ['1', 'SW', 'LX'],
      fbPins: ['3', 'FB'],
      gndPins: ['2', 'GND'],
      enPins: ['4', 'EN'],
      enRequiresPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'TPS5430',
    lcscIds: ['C7160'],
    mpnPatterns: [/TPS5430/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'TPS5430',
      topology: 'buck',
      vrefV: 1.221,
      vinMinV: 5.5,
      vinMaxV: 36.0,
      ioutMaxA: 3.0,
      vinPins: ['7', 'VIN'],
      lxPins: ['8', 'PH'],
      fbPins: ['4', 'VSENSE', 'FB'],
      gndPins: ['6', 'GND'],
      enPins: ['5', 'ENA', 'EN'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'MP1584',
    lcscIds: ['C22455'],
    mpnPatterns: [/MP1584/i, /MP2359/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'MP1584',
      topology: 'buck',
      vrefV: 0.8,
      vinMinV: 4.5,
      vinMaxV: 28.0,
      ioutMaxA: 3.0,
      vinPins: ['7', 'VIN'],
      lxPins: ['1', 'SW'],
      fbPins: ['4', 'FB'],
      gndPins: ['5', 'GND'],
      enPins: ['2', 'EN'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'TP4056',
    lcscIds: ['C16581', 'C725790'],
    mpnPatterns: [/TP4056/i, /TC4056/i],
    spec: {
      kind: 'charger',
      partFamily: 'TP4056',
      vinMinV: 4.0,
      vinMaxV: 8.0,
      vbatV: 4.2,
      progK: 1200,
      maxChargeCurrentA: 1.0,
      vinPins: ['4', 'VCC'],
      batPins: ['5', 'BAT'],
      progPins: ['2', 'PROG'],
      gndPins: ['3', 'GND', '9', 'EP'],
      enPins: ['8', 'CE'],
      enRequiresPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'STM32G030',
    lcscIds: ['C529331'],
    mpnPatterns: [/STM32G030/i, /STM32G031/i],
    spec: {
      kind: 'ic',
      partFamily: 'STM32G030',
      vddMinV: 2.0,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      fiveVoltTolerantPins: [],
      vddPins: ['4', 'VDD', 'VDD/VDDA'],
      gndPins: ['5', 'VSS', 'VSS/VSSA'],
      resetPins: ['6', 'NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'STM32F103',
    lcscIds: ['C8734'],
    mpnPatterns: [/STM32F103/i],
    spec: {
      kind: 'ic',
      partFamily: 'STM32F103',
      vddMinV: 2.0,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      fiveVoltTolerantPins: [
        'PA8', 'PA9', 'PA10', 'PA11', 'PA12', 'PA15',
        'PB3', 'PB4', 'PB6', 'PB7', 'PB8', 'PB9', 'PB10', 'PB11', 'PB12', 'PB13', 'PB14', 'PB15',
      ],
      vddPins: ['VDD', 'VDDA', 'VDD_1', 'VDD_2', 'VDD_3'],
      gndPins: ['VSS', 'VSSA', 'VSS_1', 'VSS_2', 'VSS_3'],
      resetPins: ['NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'ESP32',
    lcscIds: [],
    mpnPatterns: [/ESP32-C3/i, /ESP32-S3/i, /ESP32-WROOM/i],
    spec: {
      kind: 'ic',
      partFamily: 'ESP32',
      vddMinV: 3.0,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      fiveVoltTolerantPins: [],
      vddPins: ['VDD', '3V3', 'VDD3P3'],
      gndPins: ['GND'],
      resetPins: ['EN', 'CHIP_PU'],
      resetHasInternalPullup: false,
      requiresDecoupling: true,
    },
  },
  {
    id: 'CH32V003',
    lcscIds: [],
    mpnPatterns: [/CH32V003/i, /RP2040/i, /GD32E230/i],
    spec: {
      kind: 'ic',
      partFamily: 'MCU-3V3',
      vddMinV: 2.7,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      fiveVoltTolerantPins: [],
      vddPins: ['VDD', 'DVDD', 'IOVDD'],
      gndPins: ['VSS', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'TLC555',
    lcscIds: ['C6986'],
    mpnPatterns: [/TLC555/i, /LMC555/i],
    spec: {
      kind: 'ic',
      partFamily: 'TLC555',
      vddMinV: 2.0,
      vddMaxV: 15.0,
      nominalVddV: 3.7,
      vddPins: ['8', 'VCC', 'VDD'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'NE555',
    lcscIds: [],
    mpnPatterns: [/NE555/i, /LM555/i],
    spec: {
      kind: 'ic',
      partFamily: 'NE555',
      vddMinV: 4.5,
      vddMaxV: 16.0,
      nominalVddV: 5.0,
      vddPins: ['8', 'VCC'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'AT24C',
    lcscIds: ['C6482'],
    mpnPatterns: [/AT24C\d+/i, /24C\d+/i],
    spec: {
      kind: 'ic',
      partFamily: 'AT24Cxx',
      vddMinV: 1.7,
      vddMaxV: 5.5,
      vddPins: ['8', 'VCC'],
      gndPins: ['4', 'GND'],
      i2cPins: ['5', '6', 'SDA', 'SCL'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'PCF8574',
    lcscIds: [],
    mpnPatterns: [/PCF8574/i],
    spec: {
      kind: 'ic',
      partFamily: 'PCF8574',
      vddMinV: 2.5,
      vddMaxV: 6.0,
      vddPins: ['16', 'VDD'],
      gndPins: ['8', 'VSS'],
      i2cPins: ['14', '15', 'SCL', 'SDA'],
      outputPins: ['4', '5', '6', '7', '9', '10', '11', '12', 'P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'],
      drivesRailVoltage: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'CH340',
    lcscIds: ['C2977777', 'C14267'],
    mpnPatterns: [/CH340/i],
    spec: {
      kind: 'ic',
      partFamily: 'CH340',
      vddMinV: 3.0,
      vddMaxV: 5.5,
      vddPins: ['VCC'],
      gndPins: ['GND'],
      outputPins: ['TXD'],
      drivesRailVoltage: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'I2C-SENSOR-3V3',
    lcscIds: [],
    mpnPatterns: [/MPU6050/i, /SSD1306/i, /SHT30/i, /BMP280/i, /INA219/i],
    spec: {
      kind: 'ic',
      partFamily: 'I2C-Sensor',
      vddMinV: 2.4,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['VDD', 'VCC', 'VDDIO'],
      gndPins: ['GND'],
      i2cPins: ['SDA', 'SCL'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'AO3401',
    lcscIds: ['C15127'],
    mpnPatterns: [/AO3401/i, /SI2301/i, /CJ3401/i],
    spec: {
      kind: 'mosfet',
      partFamily: 'AO3401',
      channel: 'P',
      vdsMaxV: 30,
      gatePin: '1',
      sourcePin: '2',
      drainPin: '3',
    },
  },
  {
    id: 'AO3400',
    lcscIds: ['C20917'],
    mpnPatterns: [/AO3400/i, /SI2302/i, /2N7002/i],
    spec: {
      kind: 'mosfet',
      partFamily: 'AO3400',
      channel: 'N',
      vdsMaxV: 30,
      gatePin: '1',
      sourcePin: '2',
      drainPin: '3',
    },
  },
  {
    id: 'S8050',
    lcscIds: ['C2146'],
    mpnPatterns: [/S8050/i, /SS8050/i],
    spec: {
      kind: 'bjt',
      partFamily: 'S8050',
      polarity: 'NPN',
    },
  },
  {
    id: 'USB-TYPEC',
    lcscIds: ['C165948'],
    mpnPatterns: [/TYPE-C/i, /USB-C/i],
    spec: {
      kind: 'usb_typec',
      partFamily: 'USB-Type-C',
      vbusNominalV: 5.0,
      vbusPins: ['A4B9', 'B4A9', 'VBUS'],
      cc1Pins: ['A5', 'CC1'],
      cc2Pins: ['B5', 'CC2'],
      gndPins: ['A1B12', 'B1A12', '1', '2', '3', '4', 'GND', 'EH'],
    },
  },
];

export function lookupCuratedSpec(
  lcscPart?: string | null,
  mpn?: string | null,
  name?: string | null,
): DatasheetSpec | null {
  const lcsc = (lcscPart ?? '').trim().toUpperCase();
  if (lcsc) {
    for (const entry of CURATED_DATASHEET_DB) {
      if (entry.lcscIds.includes(lcsc)) {
        return entry.spec;
      }
    }
  }
  const textCandidates = [mpn ?? '', name ?? ''].filter((s) => s.trim().length > 0);
  for (const text of textCandidates) {
    for (const entry of CURATED_DATASHEET_DB) {
      if (entry.mpnPatterns.some((re) => re.test(text))) {
        return entry.spec;
      }
    }
  }
  return null;
}
