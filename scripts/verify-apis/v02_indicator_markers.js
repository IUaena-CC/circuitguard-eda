const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('t-' + Math.random(), ms, r));
const toB64 = async (blob) => {
  if (!blob) return null;
  return await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.readAsDataURL(blob);
  });
};

// 1. Schematic indicator markers
const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
const pageUuid = schematics[0].page[0].uuid;
const schTab = await eda.dmt_EditorControl.openDocument(pageUuid);
await eda.dmt_EditorControl.waitForDocumentReady(schTab, 60000);
await eda.dmt_EditorControl.activateDocument(schTab);
await eda.dmt_EditorControl.zoomToAllPrimitives(schTab);
await sleep(500);

// U1 TP4056 is at (380, 560), J1 is at (180, 600) in 0.01inch
const schGen = await eda.dmt_EditorControl.generateIndicatorMarkers(
  [
    { type: 'rectangle', left: 310, right: 450, top: 640, bottom: 470 },
    { type: 'circle', x: 180, y: 600, r: 90 },
    { type: 'point', x: 380, y: 560 },
  ],
  { r: 255, g: 50, b: 50, alpha: 1 },
  3,
  false,
  schTab,
);
await sleep(600);
const schBlob = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(schTab);
const schB64 = await toB64(schBlob);
const schRemoved = await eda.dmt_EditorControl.removeIndicatorMarkers(schTab);

// 2. PCB indicator markers
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000);
await eda.dmt_EditorControl.activateDocument(pcbTab);
await eda.pcb_Document.zoomToBoardOutline();
await sleep(500);

// U1 is at (670, -520) mil, J1 is at (185, -590) mil
const pcbGen = await eda.dmt_EditorControl.generateIndicatorMarkers(
  [
    { type: 'rectangle', left: 560, right: 780, top: -390, bottom: -650 },
    { type: 'circle', x: 185, y: -590, r: 210 },
    { type: 'point', x: 670, y: -520 },
  ],
  { r: 255, g: 40, b: 40, alpha: 1 },
  8,
  false,
  pcbTab,
);
await sleep(600);
const pcbBlob = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(pcbTab);
const pcbB64 = await toB64(pcbBlob);
const pcbRemoved = await eda.dmt_EditorControl.removeIndicatorMarkers(pcbTab);

return {
  schGen,
  schRemoved,
  schImageSize: schBlob?.size || 0,
  pcbGen,
  pcbRemoved,
  pcbImageSize: pcbBlob?.size || 0,
  schB64,
  pcbB64,
};
