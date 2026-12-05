const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000);
await eda.dmt_EditorControl.activateDocument(pcbTab);

const findR1 = async () => {
  const comps = await eda.pcb_PrimitiveComponent.getAll();
  return comps.find((c) => c.getState_Designator() === 'R1');
};

const r1Before = await findR1();
if (!r1Before) throw new Error('R1 not found on PCB');
const r1Id = r1Before.getState_PrimitiveId();
const beforeX = r1Before.getState_X();
const beforeY = r1Before.getState_Y();
const linesBefore = (await eda.pcb_PrimitiveLine.getAllPrimitiveId(undefined, 1)).length;
const drcBefore = await eda.pcb_Drc.check(true, false, false);

// Test 1: Atomic rollback of component move + track creation
const { groupId } = await eda.pcb_Document.beginCommandGroup('CG_Test_Rollback');
await eda.pcb_PrimitiveComponent.modify(r1Id, { x: 670, y: -520 }); // intentionally overlap U1 pad
await eda.pcb_PrimitiveLine.create('VBUS', 1, 650, -520, 750, -520, 25, false);

const r1During = await eda.pcb_PrimitiveComponent.get(r1Id);
const linesDuring = (await eda.pcb_PrimitiveLine.getAllPrimitiveId(undefined, 1)).length;
const drcDuring = await eda.pcb_Drc.check(true, false, false);

const rollbackOk = await eda.pcb_Document.rollbackCommandGroup(groupId);

const r1After = await eda.pcb_PrimitiveComponent.get(r1Id);
const linesAfter = (await eda.pcb_PrimitiveLine.getAllPrimitiveId(undefined, 1)).length;
const drcAfter = await eda.pcb_Drc.check(true, false, false);

// Test 2: Boundary check — does rollbackCommandGroup undo PCB_Drc.createNetClass?
const g2 = await eda.pcb_Document.beginCommandGroup('CG_Test_Rule_Rollback');
await eda.pcb_Drc.createNetClass('CG_RB_PROBE', ['VBAT'], { r: 0, g: 200, b: 255, alpha: 1 });
const rb2Ok = await eda.pcb_Document.rollbackCommandGroup(g2.groupId);
const classesAfterRb2 = await eda.pcb_Drc.getAllNetClasses();
const netClassStillExists = classesAfterRb2.some((c) => c.name === 'CG_RB_PROBE');
if (netClassStillExists) {
  await eda.pcb_Drc.deleteNetClass('CG_RB_PROBE');
}
await eda.pcb_Document.save();

return {
  groupId,
  before: { x: beforeX, y: beforeY, lines: linesBefore, drc: drcBefore },
  during: { x: r1During?.getState_X(), y: r1During?.getState_Y(), lines: linesDuring, drc: drcDuring },
  after: { rollbackOk, x: r1After?.getState_X(), y: r1After?.getState_Y(), lines: linesAfter, drc: drcAfter },
  restoredExact: Math.abs(beforeX - r1After?.getState_X()) < 0.01 && Math.abs(beforeY - r1After?.getState_Y()) < 0.01 && linesBefore === linesAfter && drcAfter === true,
  netClassRollbackBoundary: { rb2Ok, netClassUndoneByCommandGroup: !netClassStillExists },
};
