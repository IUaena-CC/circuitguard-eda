import fs from 'node:fs';
import path from 'node:path';

// Resolve even a new destination through its nearest existing parent (including junctions).
function canonicalDestination(dir: string): string {
  const resolved = path.resolve(dir);
  if (fs.existsSync(resolved)) return fs.realpathSync.native(resolved);
  const parent = path.dirname(resolved);
  if (parent === resolved) throw new Error('Cannot locate the destination volume');
  return path.join(canonicalDestination(parent), path.basename(resolved));
}

function contains(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

export function copyProjectToEmptyDir(source: string, destination: string): void {
  if (!destination.trim()) throw new Error('Expected a working copy directory');
  const src = fs.realpathSync.native(source);
  const dst = canonicalDestination(destination);
  if (contains(src, dst) || contains(dst, src)) {
    throw new Error('Source and working copy must be separate, non-overlapping directories');
  }
  if (fs.existsSync(dst) && (!fs.statSync(dst).isDirectory() || fs.readdirSync(dst).length)) {
    throw new Error('Working copy destination must be new or empty. Existing files were preserved.');
  }
  fs.cpSync(src, dst, {
    recursive: true,
    force: false,
    errorOnExist: true,
    filter: (entry) => {
      if (fs.lstatSync(entry).isSymbolicLink()) throw new Error('Cannot isolate a linked project entry: ' + entry);
      return true;
    },
  });
}
