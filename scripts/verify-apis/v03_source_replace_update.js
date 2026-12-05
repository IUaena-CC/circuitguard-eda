const proj = await eda.dmt_Project.getCurrentProjectInfo();
const projectId = proj.uuid;
const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
const sch = schematics[0];
const page = sch.page[0];
const identity = { projectId, schematicName: sch.name, pageName: page.name };

const schTab = await eda.dmt_EditorControl.openDocument(page.uuid);
await eda.dmt_EditorControl.waitForDocumentReady(schTab, 60000);
await eda.dmt_EditorControl.activateDocument(schTab);

// Find C1 primitiveId via canvas list + Source get
const allIds = await eda.sch_PrimitiveComponent.getAllPrimitiveId();
let c1Id = null;
let c1Before = null;
for (const pid of allIds) {
  const g = await eda.sch_SourcePrimitiveComponent.get({ ...identity, primitiveId: pid });
  if (g.ok && g.value?.designator === 'C1') {
    c1Id = pid;
    c1Before = g.value;
    break;
  }
}
if (!c1Id) throw new Error('C1 not found');

// Fetch C45783 (22uF 25V 0805) and C15850 (10uF 25V 0805)
const dev22u = await eda.lib_Device.getByLcscIds('C45783');
const dev10u = await eda.lib_Device.getByLcscIds('C15850');
if (!dev22u || !dev10u) throw new Error('Target devices not found');

// 1. Test replace() preserving Unique ID
const replaceRes = await eda.sch_SourcePrimitiveComponent.replace({
  ...identity,
  primitiveId: c1Id,
  libraryUuid: dev22u.libraryUuid,
  name: dev22u.name,
});
if (!replaceRes.ok) {
  throw new Error('replace to 22uF failed: ' + JSON.stringify(replaceRes.error));
}
await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 60000 });
await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });

const c1AfterReplace = await eda.sch_SourcePrimitiveComponent.get({ ...identity, primitiveId: c1Id });
const netlistAfterReplace = await eda.sch_Netlist.getNetlist('Protel2');

// 2. Test updateAttribute() (visibility/position) and update() (business property)
const updAttrRes = await eda.sch_SourcePrimitiveComponent.updateAttribute({
  ...identity,
  primitiveId: c1Id,
  key: 'Value',
  valueVisible: true,
});

const RESERVED = new Set([
  'Symbol', 'SymbolName', 'Device', 'DeviceName', 'Devices',
  'Footprint', 'FootprintName', 'Footprints', 'Unique ID',
]);
const cleanProps = {};
for (const [k, v] of Object.entries(c1AfterReplace.value?.properties || {})) {
  if (!RESERVED.has(k)) cleanProps[k] = String(v ?? '');
}
cleanProps['Comment'] = 'CG_TEST_COMMENT';
const updRes = await eda.sch_SourcePrimitiveComponent.update({
  ...identity,
  primitiveId: c1Id,
  properties: cleanProps,
});
const c1AfterUpdate = await eda.sch_SourcePrimitiveComponent.get({ ...identity, primitiveId: c1Id });

// 3. Restore C1 back to C15850 (10uF) and original clean properties
const restoreReplace = await eda.sch_SourcePrimitiveComponent.replace({
  ...identity,
  primitiveId: c1Id,
  libraryUuid: dev10u.libraryUuid,
  name: dev10u.name,
});
if (!restoreReplace.ok) {
  throw new Error('restore replace to 10uF failed: ' + JSON.stringify(restoreReplace.error));
}
const origPropsClean = {};
for (const [k, v] of Object.entries(c1Before.properties || {})) {
  if (!RESERVED.has(k)) origPropsClean[k] = String(v ?? '');
}
await eda.sch_SourcePrimitiveComponent.update({
  ...identity,
  primitiveId: c1Id,
  properties: origPropsClean,
});
await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 60000 });
await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
await eda.sch_Document.save();
const c1Restored = await eda.sch_SourcePrimitiveComponent.get({ ...identity, primitiveId: c1Id });

return {
  c1Id,
  before: {
    designator: c1Before.designator,
    uniqueId: c1Before.properties?.['Unique ID'],
    supplierPart: c1Before.properties?.['Supplier Part'],
    value: c1Before.properties?.Value,
    device: c1Before.properties?.Device,
  },
  afterReplace: {
    ok: replaceRes.ok,
    designator: c1AfterReplace.value?.designator,
    uniqueId: c1AfterReplace.value?.properties?.['Unique ID'],
    supplierPart: c1AfterReplace.value?.properties?.['Supplier Part'],
    value: c1AfterReplace.value?.properties?.Value,
    device: c1AfterReplace.value?.properties?.Device,
    uniqueIdPreserved: c1Before.properties?.['Unique ID'] === c1AfterReplace.value?.properties?.['Unique ID'],
    vbusHasC1: netlistAfterReplace.includes('C1-1 CL21A226MAQNNNE'),
    gndHasC1: netlistAfterReplace.includes('C1-2 CL21A226MAQNNNE'),
  },
  updateTests: {
    updAttrOk: updAttrRes.ok,
    updOk: updRes.ok,
    commentWritten: c1AfterUpdate.value?.properties?.Comment === 'CG_TEST_COMMENT',
  },
  restored: {
    uniqueId: c1Restored.value?.properties?.['Unique ID'],
    supplierPart: c1Restored.value?.properties?.['Supplier Part'],
    value: c1Restored.value?.properties?.Value,
  },
};
