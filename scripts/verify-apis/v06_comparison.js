const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
const schUuid = schematics[0].uuid;
const pcbUuid = pcbs[0].uuid;

// 1. Self-comparison (expected empty array)
const selfNetlistDiff = await eda.sys_Tool.netlistComparison(pcbUuid, pcbUuid);

// 2. Create temporary empty schematic & PCB to compare against populated ones
const tempSchUuid = await eda.dmt_Schematic.createSchematic();
const tempPcbUuid = await eda.dmt_Pcb.createPcb();
await eda.dmt_Project.waitForReady(undefined, 15000);

const crossNetlistDiff = await eda.sys_Tool.netlistComparison(pcbUuid, tempPcbUuid);
const schComp = await eda.sys_Tool.schematicComparison(schUuid, tempSchUuid);
const pcbComp = await eda.sys_Tool.pcbComparison(pcbUuid, tempPcbUuid);

// 3. Clean up temporary docs
await eda.dmt_Pcb.deletePcb(tempPcbUuid);
await eda.dmt_Schematic.deleteSchematic(tempSchUuid);
await eda.dmt_Project.waitForReady(undefined, 15000);

// 4. Final health check of sandbox project
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000);
await eda.dmt_EditorControl.activateDocument(pcbTab);
const finalPcbDrc = await eda.pcb_Drc.check(true, false, false);
const finalRatlines = await eda.pcb_Document.getRatlines({ limit: 50 });

const schTab = await eda.dmt_EditorControl.openDocument(schematics[0].page[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(schTab, 60000);
await eda.dmt_EditorControl.activateDocument(schTab);
const finalSchDrc = await eda.sch_Drc.check(true, false, true);

return {
  selfNetlistDiffCount: Array.isArray(selfNetlistDiff) ? selfNetlistDiff.length : selfNetlistDiff,
  crossNetlistDiffCount: Array.isArray(crossNetlistDiff) ? crossNetlistDiff.length : crossNetlistDiff,
  crossNetlistDiffSample: Array.isArray(crossNetlistDiff) ? crossNetlistDiff.slice(0, 5) : crossNetlistDiff,
  schCompSummary: { success: schComp?.success, error: schComp?.error, dataKeys: schComp?.data ? Object.keys(schComp.data) : null },
  pcbCompSummary: { success: pcbComp?.success, error: pcbComp?.error, dataKeys: pcbComp?.data ? Object.keys(pcbComp.data) : null },
  finalHealth: {
    pcbDrcPassed: finalPcbDrc,
    ratlineTotal: finalRatlines?.total ?? finalRatlines?.items?.length ?? 0,
    schDrcErrors: (finalSchDrc || []).filter((e) => e.type !== 'warn').length,
    schDrcWarns: (finalSchDrc || []).filter((e) => e.type === 'warn').length,
  },
};
