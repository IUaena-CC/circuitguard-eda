const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000);
await eda.dmt_EditorControl.activateDocument(pcbTab);

const origCfg = await eda.pcb_Drc.getCurrentRuleConfiguration();
const origNetRules = await eda.pcb_Drc.getNetRules();
const drcBefore = await eda.pcb_Drc.check(true, false, false);

// 1. Add custom track width rule CG_PWR_20MIL (min=0.381mm=15mil, default=0.508mm=20mil, max=2.54mm=100mil)
const newConfig = JSON.parse(JSON.stringify(origCfg.config));
const template = JSON.parse(JSON.stringify(newConfig.Physics.Track.copperThickness1oz));
template.editName = 'CG_PWR_20MIL';
template.isSetDefault = false;
for (const layerKey of Object.keys(template.form?.data || {})) {
  template.form.data[layerKey].minValue = 0.381;
  template.form.data[layerKey].defaultValue = 0.508;
  template.form.data[layerKey].maxValue = 2.54;
}
newConfig.Physics.Track.CG_PWR_20MIL = template;
const cfgWritten = await eda.pcb_Drc.overwriteCurrentRuleConfiguration(newConfig);

// 2. Create NetClass CG_TEST_PWR for VBUS
const ncCreated = await eda.pcb_Drc.createNetClass('CG_TEST_PWR', ['VBUS'], { r: 255, g: 120, b: 0, alpha: 1 });
const netRulesMid = await eda.pcb_Drc.getNetRules();
for (const entry of netRulesMid) {
  if (entry.type === 'netClass' && entry.name === 'CG_TEST_PWR') {
    entry.Track = 'CG_PWR_20MIL';
    if (Array.isArray(entry.sub)) {
      for (const s of entry.sub) s.Track = 'CG_PWR_20MIL';
    }
  }
}
const netRulesWritten = await eda.pcb_Drc.overwriteNetRules(netRulesMid);
const netRulesReadback = await eda.pcb_Drc.getNetRules();
const testClassReadback = netRulesReadback.find((r) => r.type === 'netClass' && r.name === 'CG_TEST_PWR');

// 3. Run DRC check to verify the 10mil (0.254mm) VBUS traces are now flagged!
const drcDuringPassed = await eda.pcb_Drc.check(true, false, false);
const drcDuringDetails = await eda.pcb_Drc.check(true, false, true);

// 4. Restore original NetClass & rules
const ncDeleted = await eda.pcb_Drc.deleteNetClass('CG_TEST_PWR');
const cfgRestored = await eda.pcb_Drc.overwriteCurrentRuleConfiguration(origCfg.config);
const netRulesRestored = await eda.pcb_Drc.overwriteNetRules(origNetRules);
await eda.pcb_Document.save();
const drcAfter = await eda.pcb_Drc.check(true, false, false);

return {
  drcBefore,
  cfgWritten,
  ncCreated,
  netRulesWritten,
  testClassReadback,
  drcDuringPassed,
  drcDuringViolationCategories: Array.isArray(drcDuringDetails) ? drcDuringDetails.map((c) => ({ name: c.name, count: c.count })) : drcDuringDetails,
  ncDeleted,
  cfgRestored,
  netRulesRestored,
  drcAfter,
};
