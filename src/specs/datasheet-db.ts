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

/**
 * Curated database of 68 verified, high-frequency LCSC / OSHWHub semiconductor families.
 * Ordered so fixed/specific variants always precede generic adjustable/suffix patterns.
 */
export const CURATED_DATASHEET_DB: CuratedDbEntry[] = [
  // === Group 1: Fixed & Adjustable Linear Regulators (12 families) ===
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
    id: 'AMS1117-1.8',
    lcscIds: ['C9231'],
    mpnPatterns: [/AMS1117-1\.8/i, /LM1117.*1\.8/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'AMS1117-1.8',
      voutV: 1.8,
      vinMinV: 3.2,
      vinMaxV: 15.0,
      ioutMaxA: 1.0,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', '4', 'VOUT'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'AMS1117-1.2',
    lcscIds: ['C347222'],
    mpnPatterns: [/AMS1117-1\.2/i, /LM1117.*1\.2/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'AMS1117-1.2',
      voutV: 1.2,
      vinMinV: 2.7,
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
    lcscIds: ['C82942'],
    mpnPatterns: [/ME6211C33/i],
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
    id: 'AP2112K-3.3',
    lcscIds: ['C51118', 'C47773', 'C80670'],
    mpnPatterns: [/AP2112.*3\.3/i, /RT9013.*33/i, /LP5907.*3\.3/i, /MIC5205.*3\.3/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'AP2112K-3.3',
      voutV: 3.3,
      vinMinV: 3.6,
      vinMaxV: 6.0,
      ioutMaxA: 0.6,
      vinPins: ['1', 'VIN'],
      voutPins: ['5', 'VOUT'],
      gndPins: ['2', 'GND'],
      enPins: ['3', 'EN', 'CE'],
      enRequiresPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'XC6206P332',
    lcscIds: ['C5446'],
    mpnPatterns: [/XC6206P33/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'XC6206P332',
      voutV: 3.3,
      vinMinV: 3.6,
      vinMaxV: 6.0,
      ioutMaxA: 0.2,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', 'VOUT'],
      gndPins: ['1', 'VSS', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'HT7333',
    lcscIds: ['C21576', 'C14289'],
    mpnPatterns: [/HT7333/i, /HT7533/i, /ME6203A33/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'HT7333',
      voutV: 3.3,
      vinMinV: 3.6,
      vinMaxV: 12.0,
      ioutMaxA: 0.25,
      vinPins: ['2', 'VIN', 'IN'],
      voutPins: ['3', 'VOUT', 'OUT'],
      gndPins: ['1', 'GND', 'VSS'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'L7805',
    lcscIds: ['C7113', 'C2699'],
    mpnPatterns: [/\bL?M?7805/i, /\b78M05/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'L7805',
      voutV: 5.0,
      vinMinV: 7.0,
      vinMaxV: 35.0,
      ioutMaxA: 1.5,
      vinPins: ['1', 'IN', 'VIN'],
      gndPins: ['2', 'GND'],
      voutPins: ['3', 'OUT', 'VOUT'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'L7812',
    lcscIds: ['C71137'],
    mpnPatterns: [/\bL?M?7812/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'L7812',
      voutV: 12.0,
      vinMinV: 14.5,
      vinMaxV: 35.0,
      ioutMaxA: 1.5,
      vinPins: ['1', 'IN', 'VIN'],
      gndPins: ['2', 'GND'],
      voutPins: ['3', 'OUT', 'VOUT'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'LM317',
    lcscIds: ['C2698', 'C58246'],
    mpnPatterns: [/\bLM317/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'LM317',
      topology: 'ldo',
      vrefV: 1.25,
      vinMinV: 4.2,
      vinMaxV: 40.0,
      ioutMaxA: 1.5,
      fbPins: ['1', 'ADJ'],
      voutPins: ['2', 'VOUT', 'OUT'],
      vinPins: ['3', 'VIN', 'IN'],
      gndPins: [],
      requiresDecoupling: true,
    },
  },

  // === Group 2: Switching DC-DC Regulators & Battery Chargers (16 families) ===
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
    id: 'TLV62569',
    lcscIds: ['C134121'],
    mpnPatterns: [/TLV62569/i, /TPS62569/i, /RY3420/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'TLV62569',
      topology: 'buck',
      vrefV: 0.6,
      vinMinV: 2.5,
      vinMaxV: 5.5,
      ioutMaxA: 2.0,
      vinPins: ['4', 'VIN'],
      lxPins: ['3', 'SW'],
      fbPins: ['5', 'FB'],
      gndPins: ['2', 'GND'],
      enPins: ['1', 'EN'],
      enRequiresPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'MT2492',
    lcscIds: ['C89358'],
    mpnPatterns: [/MT2492/i, /SY8120/i, /SY8113/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'MT2492',
      topology: 'buck',
      vrefV: 0.6,
      vinMinV: 4.5,
      vinMaxV: 16.0,
      ioutMaxA: 2.0,
      vinPins: ['5', 'IN', 'VIN'],
      lxPins: ['6', 'LX', 'SW'],
      fbPins: ['3', 'FB'],
      gndPins: ['2', 'GND'],
      enPins: ['4', 'EN'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'MT3608',
    lcscIds: ['C84817', 'C296295'],
    mpnPatterns: [/MT3608/i, /SX1308/i],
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
    lcscIds: ['C7160', 'C9864'],
    mpnPatterns: [/TPS5430\b/i, /TPS5430DDA/i],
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
    id: 'TPS54331',
    lcscIds: ['C9865'],
    mpnPatterns: [/TPS54331/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'TPS54331',
      topology: 'buck',
      vrefV: 0.8,
      vinMinV: 3.5,
      vinMaxV: 28.0,
      ioutMaxA: 3.0,
      vinPins: ['2', 'VIN'],
      lxPins: ['1', 'PH', 'BOOT'],
      fbPins: ['5', 'VSENSE', 'FB'],
      gndPins: ['7', 'GND'],
      enPins: ['3', 'EN'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'TPS54560',
    lcscIds: ['C27739'],
    mpnPatterns: [/TPS54560/i, /TPS54540/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'TPS54560',
      topology: 'buck',
      vrefV: 0.8,
      vinMinV: 4.5,
      vinMaxV: 60.0,
      ioutMaxA: 5.0,
      vinPins: ['VIN'],
      lxPins: ['SW'],
      fbPins: ['FB'],
      gndPins: ['GND'],
      enPins: ['EN'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'MP1584',
    lcscIds: ['C22455'],
    mpnPatterns: [/MP1584/i],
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
    id: 'MP2359',
    lcscIds: ['C14259'],
    mpnPatterns: [/MP2359/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'MP2359',
      topology: 'buck',
      vrefV: 0.81,
      vinMinV: 4.5,
      vinMaxV: 24.0,
      ioutMaxA: 1.2,
      vinPins: ['5', 'IN', 'VIN'],
      lxPins: ['6', 'SW'],
      fbPins: ['3', 'FB'],
      gndPins: ['2', 'GND'],
      enPins: ['4', 'EN'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'MP2315',
    lcscIds: ['C47791'],
    mpnPatterns: [/MP2315/i, /MP2307/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'MP2315',
      topology: 'buck',
      vrefV: 0.8,
      vinMinV: 4.5,
      vinMaxV: 24.0,
      ioutMaxA: 3.0,
      vinPins: ['2', 'IN', 'VIN'],
      lxPins: ['3', 'SW'],
      fbPins: ['8', 'FB'],
      gndPins: ['4', 'GND'],
      enPins: ['6', 'EN'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'LM2596-5.0',
    lcscIds: ['C347422'],
    mpnPatterns: [/LM2596.*-5\.0/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'LM2596-5.0',
      voutV: 5.0,
      vinMinV: 7.0,
      vinMaxV: 40.0,
      ioutMaxA: 3.0,
      vinPins: ['1', 'VIN'],
      voutPins: ['2', 'OUT', 'VOUT'],
      gndPins: ['3', 'GND'],
      enPins: ['5', 'ON/OFF', 'EN'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'LM2596-3.3',
    lcscIds: ['C347421'],
    mpnPatterns: [/LM2596.*-3\.3/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'LM2596-3.3',
      voutV: 3.3,
      vinMinV: 4.8,
      vinMaxV: 40.0,
      ioutMaxA: 3.0,
      vinPins: ['1', 'VIN'],
      voutPins: ['2', 'OUT', 'VOUT'],
      gndPins: ['3', 'GND'],
      enPins: ['5', 'ON/OFF', 'EN'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'LM2596-ADJ',
    lcscIds: ['C29781'],
    mpnPatterns: [/LM2596(?:.*ADJ|\b)/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'LM2596-ADJ',
      topology: 'buck',
      vrefV: 1.23,
      vinMinV: 4.5,
      vinMaxV: 40.0,
      ioutMaxA: 3.0,
      vinPins: ['1', 'VIN'],
      lxPins: ['2', 'OUT'],
      fbPins: ['4', 'FB'],
      gndPins: ['3', 'GND'],
      enPins: ['5', 'ON/OFF'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'XL4015',
    lcscIds: ['C51661'],
    mpnPatterns: [/XL4015/i, /XL4005/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'XL4015',
      topology: 'buck',
      vrefV: 1.25,
      vinMinV: 8.0,
      vinMaxV: 36.0,
      ioutMaxA: 5.0,
      vinPins: ['5', 'VIN'],
      lxPins: ['3', 'SW'],
      fbPins: ['2', 'FB'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'TP4056',
    lcscIds: ['C16581', 'C725790'],
    mpnPatterns: [/TP4056/i, /TC4056/i, /ME4057/i],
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
    id: 'MCP73831',
    lcscIds: ['C424093'],
    mpnPatterns: [/MCP73831/i, /MCP73832/i],
    spec: {
      kind: 'charger',
      partFamily: 'MCP73831',
      vinMinV: 3.75,
      vinMaxV: 6.0,
      vbatV: 4.2,
      progK: 1000,
      maxChargeCurrentA: 0.5,
      vinPins: ['4', 'VDD'],
      batPins: ['3', 'VBAT'],
      progPins: ['5', 'PROG'],
      gndPins: ['2', 'VSS'],
      requiresDecoupling: true,
    },
  },

  // === Group 3: 32-bit / 8-bit MCUs & Wireless SoCs (14 families) ===
  {
    id: 'STM32F103',
    lcscIds: ['C8734', 'C9014'],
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
    id: 'STM32F4',
    lcscIds: ['C15742', 'C12345', 'C94355'],
    mpnPatterns: [/STM32F40[157]/i, /STM32F41[12]/i, /STM32F429/i],
    spec: {
      kind: 'ic',
      partFamily: 'STM32F4',
      vddMinV: 1.8,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      fiveVoltTolerantPins: [],
      vddPins: ['VDD', 'VDDA', 'VDD_1', 'VDD_2'],
      gndPins: ['VSS', 'VSSA', 'VSS_1', 'VSS_2'],
      resetPins: ['NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'STM32G030',
    lcscIds: ['C529331'],
    mpnPatterns: [/STM32G0[37][01]/i, /STM32G4[37][14]/i],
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
    id: 'STM32H7',
    lcscIds: ['C431540'],
    mpnPatterns: [/STM32H7[45][03]/i],
    spec: {
      kind: 'ic',
      partFamily: 'STM32H7',
      vddMinV: 1.62,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['VDD', 'VDDA', 'VDDLDO'],
      gndPins: ['VSS', 'VSSA'],
      resetPins: ['NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'STM32L0_L4',
    lcscIds: ['C95264'],
    mpnPatterns: [/STM32L[04]\d+/i],
    spec: {
      kind: 'ic',
      partFamily: 'STM32L0/L4',
      vddMinV: 1.71,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['VDD', 'VDDA'],
      gndPins: ['VSS', 'VSSA'],
      resetPins: ['NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'GD32F103_F303',
    lcscIds: ['C46461', 'C264516'],
    mpnPatterns: [/GD32F[13]03/i],
    spec: {
      kind: 'ic',
      partFamily: 'GD32F103/F303',
      vddMinV: 2.6,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      fiveVoltTolerantPins: [
        'PA8', 'PA9', 'PA10', 'PA11', 'PA12', 'PA15',
        'PB6', 'PB7', 'PB8', 'PB9', 'PB10', 'PB11', 'PB12', 'PB13', 'PB14', 'PB15',
      ],
      vddPins: ['VDD', 'VDDA'],
      gndPins: ['VSS', 'VSSA'],
      resetPins: ['NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'GD32E230',
    lcscIds: ['C443856'],
    mpnPatterns: [/GD32E230/i, /PY32F002/i, /HK32F030/i],
    spec: {
      kind: 'ic',
      partFamily: 'GD32E230',
      vddMinV: 1.8,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['VDD', 'VDDA'],
      gndPins: ['VSS', 'VSSA'],
      resetPins: ['NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'CH32V003',
    lcscIds: ['C5329980'],
    mpnPatterns: [/CH32V003/i],
    spec: {
      kind: 'ic',
      partFamily: 'CH32V003',
      vddMinV: 2.7,
      vddMaxV: 5.5,
      defaultIoMaxV: 5.5,
      vddPins: ['VDD'],
      gndPins: ['VSS', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'CH32V203_V307',
    lcscIds: ['C2982610', 'C2930992'],
    mpnPatterns: [/CH32V[123]0[378]/i],
    spec: {
      kind: 'ic',
      partFamily: 'CH32V203/V307',
      vddMinV: 2.5,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['VDD', 'VDDA'],
      gndPins: ['VSS', 'VSSA'],
      resetPins: ['NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'RP2040',
    lcscIds: ['C2040'],
    mpnPatterns: [/RP2040/i, /RP2350/i],
    spec: {
      kind: 'ic',
      partFamily: 'RP2040',
      vddMinV: 1.8,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      fiveVoltTolerantPins: [],
      vddPins: ['IOVDD', 'VDD', 'DVDD'],
      gndPins: ['GND', 'VSS'],
      resetPins: ['RUN'],
      resetHasInternalPullup: false,
      requiresDecoupling: true,
    },
  },
  {
    id: 'ESP32',
    lcscIds: ['C2838502', 'C2913202'],
    mpnPatterns: [/ESP32-C[36]/i, /ESP32-S[23]/i, /ESP32-WROOM/i, /ESP32-PICO/i],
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
    id: 'ESP8266',
    lcscIds: ['C82891'],
    mpnPatterns: [/ESP8266/i, /ESP-12[EF]/i, /ESP-01S?/i],
    spec: {
      kind: 'ic',
      partFamily: 'ESP8266',
      vddMinV: 3.0,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['VCC', '3V3', 'VDD'],
      gndPins: ['GND'],
      resetPins: ['EN', 'CH_PD'],
      resetHasInternalPullup: false,
      requiresDecoupling: true,
    },
  },
  {
    id: 'NRF52',
    lcscIds: ['C96999', 'C190794'],
    mpnPatterns: [/NRF52832/i, /NRF52840/i, /NRF52833/i],
    spec: {
      kind: 'ic',
      partFamily: 'nRF52',
      vddMinV: 1.7,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['VDD', 'VDDH'],
      gndPins: ['VSS', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'ATMEGA_AVR',
    lcscIds: ['C14877', 'C44854'],
    mpnPatterns: [/ATMEGA328/i, /ATMEGA32U4/i, /ATTINY85/i, /STC8[GH]/i],
    spec: {
      kind: 'ic',
      partFamily: 'ATmega/AVR',
      vddMinV: 2.7,
      vddMaxV: 5.5,
      nominalVddV: 5.0,
      vddPins: ['VCC', 'AVCC'],
      gndPins: ['GND'],
      drivesRailVoltage: true,
      requiresDecoupling: true,
    },
  },

  // === Group 4: USB / UART / RS485 / CAN / Ethernet / PD Transceivers (10 families) ===
  {
    id: 'CH340',
    lcscIds: ['C14267', 'C84681', 'C2977777'],
    mpnPatterns: [/CH340[GCNEKB]?/i],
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
    id: 'CH343_CP2102',
    lcscIds: ['C2839957', 'C6568'],
    mpnPatterns: [/CH343/i, /CP2102/i, /CP2104/i],
    spec: {
      kind: 'ic',
      partFamily: 'CH343/CP2102',
      vddMinV: 3.0,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['VDD', 'VIO'],
      gndPins: ['GND'],
      outputPins: ['TXD', 'TX'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'FT232RL',
    lcscIds: ['C8690'],
    mpnPatterns: [/FT232R/i],
    spec: {
      kind: 'ic',
      partFamily: 'FT232RL',
      vddMinV: 3.3,
      vddMaxV: 5.25,
      vddPins: ['VCC', 'VCCIO'],
      gndPins: ['GND'],
      outputPins: ['TXD'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'CH224K',
    lcscIds: ['C970725'],
    mpnPatterns: [/CH224[KQ]/i, /IP2721/i],
    spec: {
      kind: 'ic',
      partFamily: 'CH224K',
      vddMinV: 3.0,
      vddMaxV: 5.5,
      vddPins: ['VDD', 'VIN'],
      gndPins: ['GND', 'EP'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'SP3485_3V3',
    lcscIds: ['C8963'],
    mpnPatterns: [/SP3485/i, /MAX3485/i, /SIT3485/i],
    spec: {
      kind: 'ic',
      partFamily: 'SP3485/MAX3485',
      vddMinV: 3.0,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['8', 'VCC'],
      gndPins: ['5', 'GND'],
      outputPins: ['1', 'RO'],
      drivesRailVoltage: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'MAX485_5V',
    lcscIds: ['C19738'],
    mpnPatterns: [/\bMAX485/i, /\bSP485/i],
    spec: {
      kind: 'ic',
      partFamily: 'MAX485',
      vddMinV: 4.75,
      vddMaxV: 5.25,
      nominalVddV: 5.0,
      vddPins: ['8', 'VCC'],
      gndPins: ['5', 'GND'],
      outputPins: ['1', 'RO'],
      drivesRailVoltage: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'SN65HVD230_3V3',
    lcscIds: ['C12084'],
    mpnPatterns: [/SN65HVD23[012]/i, /SIT65HVD230/i],
    spec: {
      kind: 'ic',
      partFamily: 'SN65HVD230',
      vddMinV: 3.0,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['3', 'VCC'],
      gndPins: ['2', 'GND'],
      outputPins: ['4', 'R', 'RXD'],
      drivesRailVoltage: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'TJA1050_5V',
    lcscIds: ['C8923', 'C38700'],
    mpnPatterns: [/TJA1050/i, /TJA1051/i, /MCP2551/i],
    spec: {
      kind: 'ic',
      partFamily: 'TJA1050',
      vddMinV: 4.75,
      vddMaxV: 5.25,
      nominalVddV: 5.0,
      vddPins: ['3', 'VCC'],
      gndPins: ['2', 'GND'],
      outputPins: ['4', 'RXD'],
      drivesRailVoltage: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'W5500',
    lcscIds: ['C32843'],
    mpnPatterns: [/W5500/i],
    spec: {
      kind: 'ic',
      partFamily: 'W5500',
      vddMinV: 2.97,
      vddMaxV: 3.63,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['VDD', 'AVDD'],
      gndPins: ['GND', 'AGND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'PCF8574',
    lcscIds: ['C86832'],
    mpnPatterns: [/PCF8574/i, /PCA9555/i],
    spec: {
      kind: 'ic',
      partFamily: 'PCF8574',
      vddMinV: 2.5,
      vddMaxV: 6.0,
      vddPins: ['16', 'VDD', 'VCC'],
      gndPins: ['8', 'VSS', 'GND'],
      i2cPins: ['14', '15', 'SCL', 'SDA'],
      outputPins: ['4', '5', '6', '7', '9', '10', '11', '12', 'P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'],
      drivesRailVoltage: true,
      requiresDecoupling: true,
    },
  },

  // === Group 5: Memory, RTC, Sensors, Analog & Drivers (10 families) ===
  {
    id: 'W25Q_SPI_FLASH',
    lcscIds: ['C179171', 'C179173', 'C38526', 'C82344'],
    mpnPatterns: [/W25Q\d+/i, /GD25Q\d+/i],
    spec: {
      kind: 'ic',
      partFamily: 'W25Qxx',
      vddMinV: 2.7,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      vddPins: ['8', 'VCC'],
      gndPins: ['4', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'AT24C_EEPROM',
    lcscIds: ['C6482'],
    mpnPatterns: [/AT24C\d+/i, /BL24C\d+/i, /\b24C\d+/i],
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
    id: 'DS3231_RTC',
    lcscIds: ['C9760', 'C7438'],
    mpnPatterns: [/DS3231/i, /PCF8563/i, /RX8025/i],
    spec: {
      kind: 'ic',
      partFamily: 'DS3231/PCF8563',
      vddMinV: 2.3,
      vddMaxV: 5.5,
      vddPins: ['VCC', 'VDD'],
      gndPins: ['GND', 'VSS'],
      i2cPins: ['SDA', 'SCL'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'SHT3X_SENSOR',
    lcscIds: ['C74619'],
    mpnPatterns: [/SHT3[015]/i, /SHT4[015]/i, /AHT2[01]/i],
    spec: {
      kind: 'ic',
      partFamily: 'SHT3x/AHT20',
      vddMinV: 2.15,
      vddMaxV: 5.5,
      vddPins: ['VDD', 'VCC'],
      gndPins: ['VSS', 'GND'],
      i2cPins: ['SDA', 'SCL'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'IMU_BARO_3V3',
    lcscIds: ['C24112', 'C83293', 'C92489'],
    mpnPatterns: [/MPU6050/i, /ICM42688/i, /LSM6DS/i, /BMP280/i, /BME280/i, /SPL06/i, /SSD1306/i, /VL53L0X/i],
    spec: {
      kind: 'ic',
      partFamily: 'I2C-Sensor-3V3',
      vddMinV: 1.71,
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
    id: 'INA219_ADC',
    lcscIds: ['C80567', 'C51006', 'C37603'],
    mpnPatterns: [/INA219/i, /INA226/i, /ADS1115/i],
    spec: {
      kind: 'ic',
      partFamily: 'INA219/ADS1115',
      vddMinV: 2.7,
      vddMaxV: 5.5,
      vddPins: ['VS', 'VDD', 'VCC'],
      gndPins: ['GND'],
      i2cPins: ['SDA', 'SCL'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'TLC555',
    lcscIds: ['C6986'],
    mpnPatterns: [/TLC555/i, /LMC555/i, /ICM7555/i],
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
    lcscIds: ['C7593'],
    mpnPatterns: [/NE555/i, /LM555/i, /SA555/i],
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
    id: 'LM358_LM393',
    lcscIds: ['C7950', 'C7948'],
    mpnPatterns: [/\bLM358/i, /\bLM393/i, /\bLM2904/i],
    spec: {
      kind: 'ic',
      partFamily: 'LM358/LM393',
      vddMinV: 3.0,
      vddMaxV: 32.0,
      vddPins: ['8', 'V+', 'VCC'],
      gndPins: ['4', 'V-', 'GND'],
      requiresDecoupling: true,
    },
  },
  {
    id: 'WS2812B',
    lcscIds: ['C114586', 'C2761795'],
    mpnPatterns: [/WS2812/i, /SK6812/i],
    spec: {
      kind: 'ic',
      partFamily: 'WS2812B',
      vddMinV: 3.5,
      vddMaxV: 5.3,
      nominalVddV: 5.0,
      vddPins: ['VDD', 'VCC'],
      gndPins: ['VSS', 'GND'],
      requiresDecoupling: true,
    },
  },

  // === Group 6: Power MOSFETs, BJTs & Connectors (6 families — Total = 68) ===
  {
    id: 'AO3401_PMOS',
    lcscIds: ['C15127'],
    mpnPatterns: [/AO3401/i, /SI2301/i, /CJ3401/i, /IRLML6402/i],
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
    id: 'AO4407_PMOS',
    lcscIds: ['C15460'],
    mpnPatterns: [/AO4407/i, /AOD403/i, /IRF9540/i],
    spec: {
      kind: 'mosfet',
      partFamily: 'AO4407',
      channel: 'P',
      vdsMaxV: 30,
      gatePin: 'G',
      sourcePin: 'S',
      drainPin: 'D',
    },
  },
  {
    id: 'AO3400_NMOS',
    lcscIds: ['C20917', 'C8545', 'C78284'],
    mpnPatterns: [/AO3400/i, /SI2302/i, /2N7002/i, /BSS138/i],
    spec: {
      kind: 'mosfet',
      partFamily: 'AO3400/2N7002',
      channel: 'N',
      vdsMaxV: 30,
      gatePin: '1',
      sourcePin: '2',
      drainPin: '3',
    },
  },
  {
    id: 'S8050_NPN',
    lcscIds: ['C2146', 'C20526'],
    mpnPatterns: [/S8050/i, /SS8050/i, /MMBT3904/i, /2N2222/i],
    spec: {
      kind: 'bjt',
      partFamily: 'S8050/2N3904',
      polarity: 'NPN',
    },
  },
  {
    id: 'S8550_PNP',
    lcscIds: ['C2148', 'C18538'],
    mpnPatterns: [/S8550/i, /SS8550/i, /MMBT3906/i],
    spec: {
      kind: 'bjt',
      partFamily: 'S8550/2N3906',
      polarity: 'PNP',
    },
  },
  {
    id: 'USB_TYPEC',
    lcscIds: ['C165948', 'C2765186'],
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

export function getCuratedDbStats(): { totalFamilies: number; byKind: Record<string, number> } {
  const byKind: Record<string, number> = {};
  for (const entry of CURATED_DATASHEET_DB) {
    byKind[entry.spec.kind] = (byKind[entry.spec.kind] ?? 0) + 1;
  }
  return {
    totalFamilies: CURATED_DATASHEET_DB.length,
    byKind,
  };
}
