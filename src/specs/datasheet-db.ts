export interface RegulatorFixedSpec {
  kind: 'regulator_fixed';
  partFamily: string;
  voutV: number;
  vinMinV: number;
  vinMaxV: number;
  vinOperatingMinV?: number;
  vinOperatingMaxV?: number;
  vinAbsMaxV?: number;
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
  vinOperatingMinV?: number;
  vinOperatingMaxV?: number;
  vinAbsMaxV?: number;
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
  vinOperatingMinV?: number;
  vinOperatingMaxV?: number;
  vinAbsMaxV?: number;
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
  vddAbsMaxV?: number;
  nominalVddV?: number;
  defaultIoMaxV?: number;
  fiveVoltTolerantPins?: string[];
  conditionalFiveVoltTolerantPins?: string[];
  fiveVoltTolerantConditions?: string;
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
 * Curated database of 69 verified, high-frequency LCSC / OSHWHub semiconductor families.
 * Ordered so fixed/specific variants always precede generic adjustable/suffix patterns.
 */
export const CURATED_DATASHEET_DB: CuratedDbEntry[] = [
  // === Group 1: Fixed & Adjustable Linear Regulators (12 families) ===
  {
    id: 'AMS1117-5.0',
    lcscIds: ['C6187'],
    mpnPatterns: [/\bAMS1117-5\.0(?!\d)/i, /\bLM1117[A-Z0-9-]*5\.0(?!\d)/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'AMS1117-5.0',
      voutV: 5.0,
      vinMinV: 6.5,
      vinMaxV: 15.0,
      vinAbsMaxV: 15.0,
      ioutMaxA: 1.0,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', '4', 'VOUT'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
      notes: '15V is absolute maximum input voltage (AMS datasheet p2), not confirmed continuous operating maximum.',
    },
  },
  {
    id: 'AMS1117-3.3',
    lcscIds: ['C6186'],
    mpnPatterns: [/\bAMS1117-3\.3(?!\d)/i, /\bLM1117[A-Z0-9-]*3\.3(?!\d)/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'AMS1117-3.3',
      voutV: 3.3,
      vinMinV: 4.5,
      vinMaxV: 15.0,
      vinAbsMaxV: 15.0,
      ioutMaxA: 1.0,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', '4', 'VOUT'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
      notes: '15V is absolute maximum input voltage (AMS family datasheet p2), not confirmed continuous operating maximum.',
    },
  },
  {
    id: 'AMS1117-1.8',
    lcscIds: ['C9231'],
    mpnPatterns: [/\bAMS1117-1\.8(?!\d)/i, /\bLM1117[A-Z0-9-]*1\.8(?!\d)/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'AMS1117-1.8',
      voutV: 1.8,
      vinMinV: 3.2,
      vinMaxV: 15.0,
      vinAbsMaxV: 15.0,
      ioutMaxA: 1.0,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', '4', 'VOUT'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
      notes: '15V is absolute maximum input voltage (AMS family datasheet).',
    },
  },
  {
    id: 'AMS1117-1.2',
    lcscIds: ['C347222'],
    mpnPatterns: [/\bAMS1117-1\.2(?!\d)/i, /\bLM1117[A-Z0-9-]*1\.2(?!\d)/i],
    spec: {
      kind: 'regulator_fixed',
      partFamily: 'AMS1117-1.2',
      voutV: 1.2,
      vinMinV: 2.7,
      vinMaxV: 15.0,
      vinAbsMaxV: 15.0,
      ioutMaxA: 1.0,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', '4', 'VOUT'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
      notes: '15V is absolute maximum input voltage (AMS family datasheet).',
    },
  },
  {
    id: 'AMS1117-ADJ',
    lcscIds: ['C6188'],
    mpnPatterns: [/\bAMS1117-ADJ\b/i, /\bLM1117[A-Z0-9-]*ADJ\b/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'AMS1117-ADJ',
      topology: 'ldo',
      vrefV: 1.25,
      vinMinV: 4.5,
      vinMaxV: 15.0,
      vinAbsMaxV: 15.0,
      ioutMaxA: 1.0,
      vinPins: ['3', 'VIN'],
      voutPins: ['2', '4', 'VOUT'],
      fbPins: ['1', 'ADJ', 'FB'],
      gndPins: [],
      requiresDecoupling: true,
      notes: '15V is absolute maximum input voltage (AMS family datasheet).',
    },
  },
  {
    id: 'ME6211C33',
    lcscIds: ['C82942'],
    mpnPatterns: [/\bME6211C33(?!\d)/i],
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
    mpnPatterns: [
      /\bAP2112[A-Z-]*3\.3(?!\d)/i,
      /\bRT9013[A-Z-]*33(?!\d)/i,
      /\bLP5907[A-Z-]*3\.3(?!\d)/i,
      /\bMIC5205[A-Z-]*3\.3(?!\d)/i,
    ],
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
    mpnPatterns: [/\bXC6206P33(?:2(?!\d)|(?!\d))/i],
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
    mpnPatterns: [/\bHT7333(?!\d)/i, /\bHT7533(?!\d)/i, /\bME6203A33(?!\d)/i],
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
    mpnPatterns: [/\bL?M?7805(?!\d)/i, /\b78M05(?!\d)/i],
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
    mpnPatterns: [/\bL?M?7812(?!\d)/i],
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
    mpnPatterns: [/\bLM317(?!\d)/i],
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
    mpnPatterns: [/\bSY8089(?!\d)/i, /\bSY8088(?!\d)/i],
    spec: {
      kind: 'regulator_adj',
      partFamily: 'SY8089',
      topology: 'buck',
      vrefV: 0.6,
      vinMinV: 2.7,
      vinMaxV: 5.5,
      vinOperatingMinV: 2.7,
      vinOperatingMaxV: 5.5,
      ioutMaxA: 2.0,
      vinPins: ['4', 'IN', 'VIN'],
      lxPins: ['3', 'LX', 'SW'],
      fbPins: ['5', 'FB'],
      gndPins: ['2', 'GND'],
      enPins: ['1', 'EN'],
      enRequiresPullup: true,
      requiresDecoupling: true,
      notes: '2.7V-5.5V is recommended operating input range; abs max not encoded unless confirmed.',
    },
  },
  {
    id: 'TLV62569',
    lcscIds: ['C134121'],
    mpnPatterns: [/\bTLV62569(?!\d)/i, /\bTPS62569(?!\d)/i, /\bRY3420(?!\d)/i],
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
    mpnPatterns: [/\bMT2492(?!\d)/i, /\bSY8120(?!\d)/i, /\bSY8113(?!\d)/i],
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
    mpnPatterns: [/\bMT3608(?!\d)/i, /\bSX1308(?!\d)/i],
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
    mpnPatterns: [/\bTPS5430(?!\d)/i],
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
    mpnPatterns: [/\bTPS54331(?!\d)/i],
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
    mpnPatterns: [/\bTPS54560(?!\d)/i, /\bTPS54540(?!\d)/i],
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
    mpnPatterns: [/\bMP1584(?!\d)/i],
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
    mpnPatterns: [/\bMP2359(?!\d)/i],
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
    mpnPatterns: [/\bMP2315(?!\d)/i, /\bMP2307(?!\d)/i],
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
    mpnPatterns: [/\bLM2596[A-Z0-9-]*-5\.0(?!\d)/i],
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
    mpnPatterns: [/\bLM2596[A-Z0-9-]*-3\.3(?!\d)/i],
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
    mpnPatterns: [/\bLM2596(?:[A-Z0-9-]*-?ADJ\b|[A-Z]*(?![A-Z0-9.-]|-\d))/i],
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
    mpnPatterns: [/\bXL4015(?!\d)/i, /\bXL4005(?!\d)/i],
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
    mpnPatterns: [/\bTP4056(?!\d)/i, /\bTC4056(?!\d)/i, /\bME4057(?!\d)/i],
    spec: {
      kind: 'charger',
      partFamily: 'TP4056',
      vinMinV: 4.0,
      vinMaxV: 8.0,
      vinAbsMaxV: 8.0,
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
      notes: '8.0V is absolute maximum VCC rating (TP4056 PDF p2), not continuous operating maximum.',
    },
  },
  {
    id: 'MCP73831',
    lcscIds: ['C424093'],
    mpnPatterns: [/\bMCP73831(?!\d)/i, /\bMCP73832(?!\d)/i],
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

  // === Group 3: 32-bit / 8-bit MCUs & Wireless SoCs (15 families) ===
  {
    id: 'STM32F103',
    lcscIds: ['C8734', 'C9014'],
    mpnPatterns: [/\bSTM32F103(?!\d)/i],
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
    mpnPatterns: [/\bSTM32F40[157](?!\d)/i, /\bSTM32F41[12](?!\d)/i, /\bSTM32F429(?!\d)/i],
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
    mpnPatterns: [/\bSTM32G03[01](?!\d)/i],
    spec: {
      kind: 'ic',
      partFamily: 'STM32G030',
      vddMinV: 2.0,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      // Digital FT / FT_f pins with no ADC analog channel in STM32G030 (DS12991 Table 12).
      fiveVoltTolerantPins: [
        'PA8', 'PA9', 'PA10', 'PA15',
        'PB3', 'PB4', 'PB5', 'PB6', 'PB8', 'PB9',
        'PC6',
      ],
      // FT_a / FT_fa / FT_ea / reset-pull / RTC-switch pins: 5V tolerance is conditional (do NOT assume unconditional 5V-safe).
      conditionalFiveVoltTolerantPins: [
        'PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7',
        'PA11', 'PA12', 'PA13', 'PA14',
        'PB0', 'PB1', 'PB2', 'PB7',
        'PC14', 'PC15',
      ],
      fiveVoltTolerantConditions:
        'ST DS12991 Table 18: FT_xx VIN max = VDD + 4.0V; internal pull-up/pull-down must be disabled to sustain >4V; FT_a pins used by analog peripherals (e.g. ADC) are limited to VIN <= 4V. PA13/PA14 have reset pull-up/down; PC14/PC15 are RTC-domain switch-limited.',
      vddPins: ['4', 'VDD', 'VDD/VDDA'],
      gndPins: ['5', 'VSS', 'VSS/VSSA'],
      resetPins: ['6', 'NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
      notes: 'Split from STM32G070/G4 so LQFP-32 DS12991 FT pin classification does not leak to other families. Exact per-pin Table 12 suffixes pending direct PDF audit.',
    },
  },
  {
    id: 'STM32G070_G4',
    lcscIds: [],
    mpnPatterns: [/\bSTM32G07[01](?!\d)/i, /\bSTM32G4[37][14](?!\d)/i],
    spec: {
      kind: 'ic',
      partFamily: 'STM32G070/G4',
      vddMinV: 2.0,
      vddMaxV: 3.6,
      nominalVddV: 3.3,
      defaultIoMaxV: 3.6,
      fiveVoltTolerantPins: [],
      vddPins: ['VDD', 'VDDA', 'VDD/VDDA'],
      gndPins: ['VSS', 'VSSA', 'VSS/VSSA'],
      resetPins: ['NRST'],
      resetHasInternalPullup: true,
      requiresDecoupling: true,
    },
  },
  {
    id: 'STM32H7',
    lcscIds: ['C431540'],
    mpnPatterns: [/\bSTM32H7[45][03](?!\d)/i],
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
    mpnPatterns: [/\bSTM32L[04]\d{2}(?!\d)/i],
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
    mpnPatterns: [/\bGD32F[13]03(?!\d)/i],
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
    mpnPatterns: [/\bGD32E230(?!\d)/i, /\bPY32F002(?!\d)/i, /\bHK32F030(?!\d)/i],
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
    mpnPatterns: [/\bCH32V003(?!\d)/i],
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
    mpnPatterns: [/\bCH32V[123]0[378](?!\d)/i],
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
    mpnPatterns: [/\bRP2040(?!\d)/i, /\bRP2350(?!\d)/i],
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
    mpnPatterns: [/\bESP32-C[36](?!\d)/i, /\bESP32-S[23](?!\d)/i, /\bESP32-WROOM(?!\d)/i, /\bESP32-PICO(?!\d)/i],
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
    mpnPatterns: [/\bESP8266(?!\d)/i, /\bESP-12[EF](?![A-Z0-9])/i, /\bESP-01S?(?![A-Z0-9])/i],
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
    mpnPatterns: [/\bNRF52832(?!\d)/i, /\bNRF52840(?!\d)/i, /\bNRF52833(?!\d)/i],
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
    mpnPatterns: [/\bATMEGA328(?!\d)/i, /\bATMEGA32U4(?!\d)/i, /\bATTINY85(?!\d)/i, /\bSTC8[GH]/i],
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
    mpnPatterns: [/\bCH340(?:[GCNEKB](?![A-Z0-9])|(?![A-Z0-9]))/i],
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
    mpnPatterns: [/\bCH343(?!\d)/i, /\bCP2102(?!\d)/i, /\bCP2104(?!\d)/i],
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
    mpnPatterns: [/\bFT232R(?!\d)/i],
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
    mpnPatterns: [/\bCH224[KQ](?![A-Z0-9])/i, /\bIP2721(?!\d)/i],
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
    mpnPatterns: [/\bSP3485(?!\d)/i, /\bMAX3485(?!\d)/i, /\bSIT3485(?!\d)/i],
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
    mpnPatterns: [/\bMAX485(?!\d)/i, /\bSP485(?!\d)/i],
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
    mpnPatterns: [/\bSN65HVD23[012](?!\d)/i, /\bSIT65HVD230(?!\d)/i],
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
    mpnPatterns: [/\bTJA1050(?!\d)/i, /\bTJA1051(?!\d)/i, /\bMCP2551(?!\d)/i],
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
    mpnPatterns: [/\bW5500(?!\d)/i],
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
    mpnPatterns: [/\bPCF8574(?!\d)/i, /\bPCA9555(?!\d)/i],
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
    mpnPatterns: [
      /\bW25Q(?:10|20|40|80|16|32|64|128|256|512)(?!\d)/i,
      /\bGD25Q(?:10|20|40|80|16|32|64|128|256|512)(?!\d)/i,
    ],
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
    mpnPatterns: [
      /\bAT24C(?:01|02|04|08|16|32|64|128|256|512)(?!\d)/i,
      /\bBL24C(?:02|04|08|16|32|64|128|256|512)(?!\d)/i,
      /\b24C(?:02|04|08|16|32|64|128|256|512)(?!\d)/i,
    ],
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
    mpnPatterns: [/\bDS3231(?!\d)/i, /\bPCF8563(?!\d)/i, /\bRX8025(?!\d)/i],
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
    mpnPatterns: [/\bSHT3[015](?!\d)/i, /\bSHT4[015](?!\d)/i, /\bAHT2[01](?!\d)/i],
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
    mpnPatterns: [
      /\bMPU6050(?!\d)/i,
      /\bICM42688(?!\d)/i,
      /\bLSM6DS/i,
      /\bBMP280(?!\d)/i,
      /\bBME280(?!\d)/i,
      /\bSPL06(?!\d)/i,
      /\bSSD1306(?!\d)/i,
      /\bVL53L0X(?!\d)/i,
    ],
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
    mpnPatterns: [/\bINA219(?!\d)/i, /\bINA226(?!\d)/i, /\bADS1115(?!\d)/i],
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
    mpnPatterns: [/\bTLC555(?!\d)/i, /\bLMC555(?!\d)/i, /\bICM7555(?!\d)/i],
    spec: {
      kind: 'ic',
      partFamily: 'TLC555',
      vddMinV: 2.0,
      vddMaxV: 15.0,
      nominalVddV: 3.7,
      vddPins: ['8', 'VCC', 'VDD'],
      gndPins: ['1', 'GND'],
      requiresDecoupling: true,
      notes: '2V-15V is recommended operating supply range (TI TLC555 datasheet p4).',
    },
  },
  {
    id: 'NE555',
    lcscIds: ['C7593'],
    mpnPatterns: [/\bNE555(?!\d)/i, /\bLM555(?!\d)/i, /\bSA555(?!\d)/i],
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
    mpnPatterns: [/\bLM358(?!\d)/i, /\bLM393(?!\d)/i, /\bLM2904(?!\d)/i],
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
    mpnPatterns: [/\bWS2812(?!\d)/i, /\bSK6812(?!\d)/i],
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

  // === Group 6: Power MOSFETs, BJTs & Connectors (6 families — Total = 69) ===
  {
    id: 'AO3401_PMOS',
    lcscIds: ['C15127'],
    mpnPatterns: [/\bAO3401(?!\d)/i, /\bSI2301(?!\d)/i, /\bCJ3401(?!\d)/i, /\bIRLML6402(?!\d)/i],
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
    mpnPatterns: [/\bAO4407(?!\d)/i, /\bAOD403(?!\d)/i, /\bIRF9540(?!\d)/i],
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
    mpnPatterns: [/\bAO3400(?!\d)/i, /\bSI2302(?!\d)/i, /\b2N7002(?!\d)/i, /\bBSS138(?!\d)/i],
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
    mpnPatterns: [/\bS8050(?!\d)/i, /\bSS8050(?!\d)/i, /\bMMBT3904(?!\d)/i, /\b2N2222(?!\d)/i],
    spec: {
      kind: 'bjt',
      partFamily: 'S8050/2N3904',
      polarity: 'NPN',
    },
  },
  {
    id: 'S8550_PNP',
    lcscIds: ['C2148', 'C18538'],
    mpnPatterns: [/\bS8550(?!\d)/i, /\bSS8550(?!\d)/i, /\bMMBT3906(?!\d)/i],
    spec: {
      kind: 'bjt',
      partFamily: 'S8550/2N3906',
      polarity: 'PNP',
    },
  },
  {
    id: 'USB_TYPEC',
    lcscIds: ['C165948', 'C2765186'],
    mpnPatterns: [/\bTYPE-C(?![A-Z0-9])/i, /\bUSB-C(?![A-Z0-9])/i],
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
