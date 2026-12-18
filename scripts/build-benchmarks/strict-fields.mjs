import fs from 'node:fs';

// Only for generated fixtures. Preserve the original stream bytes outside missing UI fields.
export function completeFixtureFields(file) {
  const input = fs.readFileSync(file, 'utf8');
  let visible;
  const output = input.replace(/^\{"type":"(?:DOCHEAD|PREFERENCE|PRIMITIVE)".*$/gm, line => {
    const split = line.indexOf('||');
    const header = JSON.parse(line.slice(0, split));
    if (header.type === 'DOCHEAD') {
      visible = undefined;
      return line;
    }
    if (!line.endsWith('}|') || header.delete) return line;
    const body = JSON.parse(line.slice(split + 2, -1));
    if (header.type === 'PREFERENCE' && !('preferenceConfig' in body)) {
      // Empty source is the editor's existing value on the other library footprints.
      return line.slice(0, -2) + ',"preferenceConfig":""}|';
    }
    if (header.type === 'PRIMITIVE') {
      const [kind, name, layer] = JSON.parse(header.id);
      if (kind !== 'PRIMITIVE' || layer !== 0) return line;
      if (name === 'ALL') visible = body.display;
      if (['DRC', 'PROHIBITEDREGION', 'PARTITION'].includes(name) && !('display' in body)) {
        if (typeof visible !== 'boolean') throw new Error('Missing ALL display for ' + file);
        return line.slice(0, -2) + ',"display":' + visible + '}|';
      }
    }
    return line;
  });
  if (input !== output) fs.writeFileSync(file, output);
}
