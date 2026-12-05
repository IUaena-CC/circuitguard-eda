export interface Eprj3ProjectManifest {
  projectName: string;
  projectDir: string;
  eprj3Path: string;
  rawManifest: Record<string, unknown>;
  schematicPages: Array<{
    uuid: string;
    title: string;
    schematicName: string;
    filePath: string;
  }>;
  pcbs: Array<{
    uuid: string;
    title: string;
    filePath: string;
  }>;
}

export interface HsgSchematicPin {
  symbolPinId: string;
  pinNumber: string;
  pinName: string;
  pinType: string;
  x: number;
  y: number;
  rotation: number;
  noConnect: boolean;
  net: string;
  floating: boolean;
}

export interface HsgPcbPad {
  padId: string;
  padNumber: string;
  padShape: string;
  layerId: number;
  plated: boolean;
  relXMil: number;
  relYMil: number;
  xMil: number;
  yMil: number;
  xMm: number;
  yMm: number;
  widthMil: number;
  heightMil: number;
  net: string;
}

export interface HsgComponent {
  uniqueId: string;
  designator: string;
  lcscPart: string | null;
  mpn: string | null;
  value: string | null;
  packageName: string | null;
  partClass: string | null;
  datasheetUrl: string | null;
  attributes: Record<string, string>;
  schematic: {
    pageUuid: string;
    pageTitle: string;
    componentIds: string[];
    x: number;
    y: number;
    rotation: number;
    isMirror: boolean;
    pins: HsgSchematicPin[];
  } | null;
  pcb: {
    pcbComponentId: string;
    layerId: number;
    xMil: number;
    yMil: number;
    xMm: number;
    yMm: number;
    angle: number;
    footprintUuid: string | null;
    footprintTitle: string | null;
    pads: HsgPcbPad[];
  } | null;
}

export interface HsgPcbTrack {
  id: string;
  net: string;
  layerId: number;
  startXMil: number;
  startYMil: number;
  endXMil: number;
  endYMil: number;
  widthMil: number;
  widthMm: number;
  lengthMil: number;
  lengthMm: number;
}

export interface HsgPcbVia {
  id: string;
  net: string;
  xMil: number;
  yMil: number;
  xMm: number;
  yMm: number;
  holeDiameterMil: number;
  holeDiameterMm: number;
  viaDiameterMil: number;
  viaDiameterMm: number;
}

export interface HsgPcbPour {
  id: string;
  name: string;
  net: string;
  layerId: number;
}

export interface HsgBoardOutline {
  id: string;
  minXMil: number;
  minYMil: number;
  maxXMil: number;
  maxYMil: number;
  widthMil: number;
  heightMil: number;
  widthMm: number;
  heightMm: number;
}

export interface HsgNet {
  name: string;
  isSynthetic: boolean;
  schematicPins: Array<{
    uniqueId: string;
    designator: string;
    pinNumber: string;
    pinName: string;
    pinType: string;
    x: number;
    y: number;
  }>;
  pcbPads: Array<{
    uniqueId: string;
    designator: string;
    padNumber: string;
    xMil: number;
    yMil: number;
    xMm: number;
    yMm: number;
    layerId: number;
  }>;
  tracks: HsgPcbTrack[];
  vias: HsgPcbVia[];
  pours: HsgPcbPour[];
}

export interface HsgDiscrepancies {
  missingInPcb: string[];
  extraInPcb: string[];
  padNetMismatches: Array<{
    uniqueId: string;
    designator: string;
    pinNumber: string;
    schematicNet: string;
    pcbNet: string;
  }>;
  netNameConflicts: Array<{
    nets: string[];
    point: { x: number; y: number };
  }>;
  floatingPins: Array<{
    uniqueId: string;
    designator: string;
    pinNumber: string;
    pinName: string;
    x: number;
    y: number;
  }>;
}

export interface HardwareSemanticGraph {
  projectName: string;
  projectDir: string;
  eprj3Path: string;
  buildDurationMs: number;
  components: HsgComponent[];
  componentsByDesignator: Record<string, HsgComponent>;
  componentsByUniqueId: Record<string, HsgComponent>;
  nets: Record<string, HsgNet>;
  netList: HsgNet[];
  boardOutlines: HsgBoardOutline[];
  summary: {
    componentCount: number;
    netCount: number;
    schematicPinCount: number;
    noConnectPinCount: number;
    floatingPinCount: number;
    pcbTrackCount: number;
    pcbViaCount: number;
    pcbPourCount: number;
  };
  discrepancies: HsgDiscrepancies;
}

export interface NetTraceWidthStats {
  net: string;
  segmentCount: number;
  minWidthMil: number | null;
  maxWidthMil: number | null;
  minWidthMm: number | null;
  maxWidthMm: number | null;
  totalLengthMil: number;
  totalLengthMm: number;
  layersUsed: number[];
  hasCopperPour: boolean;
}

export interface PadDistanceResult {
  from: { designator: string; padNumber: string; xMil: number; yMil: number; xMm: number; yMm: number };
  to: { designator: string; padNumber: string; xMil: number; yMil: number; xMm: number; yMm: number };
  distanceMil: number;
  distanceMm: number;
}
