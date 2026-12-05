import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ProjectDigest {
  rootSha256: string;
  fileDigests: Record<string, string>;
}

export interface ProjectSnapshot {
  projectDir: string;
  files: Map<string, Buffer>;
  digest: ProjectDigest;
}

function walkRelativeFiles(rootDir: string, currentDir = rootDir, out: string[] = []): string[] {
  if (!fs.existsSync(currentDir)) return out;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      walkRelativeFiles(rootDir, fullPath, out);
    } else if (entry.isFile()) {
      out.push(relPath);
    }
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

/**
 * Compute a deterministic SHA-256 digest of every file inside an `.eprj3` project folder.
 */
export function computeProjectDigest(projectDir: string): ProjectDigest {
  const relFiles = walkRelativeFiles(projectDir);
  const fileDigests: Record<string, string> = {};
  const rootHash = crypto.createHash('sha256');

  for (const relPath of relFiles) {
    const buf = fs.readFileSync(path.join(projectDir, relPath));
    const fileSha = crypto.createHash('sha256').update(buf).digest('hex');
    fileDigests[relPath] = fileSha;
    rootHash.update(`${relPath}\0${buf.length}\0${fileSha}\n`);
  }

  return {
    rootSha256: rootHash.digest('hex'),
    fileDigests,
  };
}

/**
 * Capture an in-memory byte-exact snapshot of an `.eprj3` project directory before mutation.
 */
export function createProjectSnapshot(projectDir: string): ProjectSnapshot {
  const absDir = path.resolve(projectDir);
  const relFiles = walkRelativeFiles(absDir);
  const files = new Map<string, Buffer>();
  const fileDigests: Record<string, string> = {};
  const rootHash = crypto.createHash('sha256');

  for (const relPath of relFiles) {
    const buf = fs.readFileSync(path.join(absDir, relPath));
    files.set(relPath, Buffer.from(buf));
    const fileSha = crypto.createHash('sha256').update(buf).digest('hex');
    fileDigests[relPath] = fileSha;
    rootHash.update(`${relPath}\0${buf.length}\0${fileSha}\n`);
  }

  return {
    projectDir: absDir,
    files,
    digest: {
      rootSha256: rootHash.digest('hex'),
      fileDigests,
    },
  };
}

function pruneExtraFilesAndEmptyDirs(
  rootDir: string,
  allowedFiles: Set<string>,
  currentDir = rootDir,
): void {
  if (!fs.existsSync(currentDir)) return;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      pruneExtraFilesAndEmptyDirs(rootDir, allowedFiles, fullPath);
      if (fs.existsSync(fullPath) && fs.readdirSync(fullPath).length === 0) {
        fs.rmdirSync(fullPath);
      }
    } else if (!allowedFiles.has(relPath)) {
      fs.rmSync(fullPath, { force: true });
    }
  }
}

/**
 * Restore an `.eprj3` directory byte-for-byte from a captured ProjectSnapshot and verify digest identity.
 */
export function restoreProjectSnapshot(snapshot: ProjectSnapshot, projectDir = snapshot.projectDir): void {
  const absDir = path.resolve(projectDir);
  const allowedFiles = new Set(snapshot.files.keys());
  pruneExtraFilesAndEmptyDirs(absDir, allowedFiles);

  for (const [relPath, buf] of snapshot.files.entries()) {
    const dstPath = path.join(absDir, relPath);
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.writeFileSync(dstPath, buf);
  }

  const verified = computeProjectDigest(absDir);
  if (verified.rootSha256 !== snapshot.digest.rootSha256) {
    throw new Error(
      `Snapshot restore verification failed: expected ${snapshot.digest.rootSha256}, got ${verified.rootSha256}`,
    );
  }
}
