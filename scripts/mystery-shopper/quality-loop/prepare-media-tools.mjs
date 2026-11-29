/** Prepare only npm-lock-pinned local multimedia executables; no lifecycle scripts or network. */
import { accessSync, chmodSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function prepareExecutable(file, permittedRoot) {
  const root = realpathSync(permittedRoot), target = realpathSync(file);
  if (!target.startsWith(root + sep) || !statSync(target).isFile()) throw new Error('MEDIA_TOOL_OUTSIDE_PINNED_ROOT');
  const beforeMode = statSync(target).mode & 0o777;
  const sha256 = createHash('sha256').update(readFileSync(target)).digest('hex');
  // npm ci --ignore-scripts intentionally skips the installer's chmod u+x.
  // Preserve every other permission bit and every byte of the locked package.
  chmodSync(target, beforeMode | 0o100);
  accessSync(target, constants.X_OK);
  const version = execFileSync(target, ['-version'], { timeout: 5000, maxBuffer: 32768, encoding: 'utf8' }).split('\n')[0];
  if (!/^(ffmpeg|ffprobe) version /.test(version)) throw new Error('MEDIA_TOOL_VERSION_UNVERIFIED');
  return { sha256, beforeMode: beforeMode.toString(8), afterMode: (statSync(target).mode & 0o777).toString(8), version };
}

function main() {
  const require = createRequire(import.meta.url);
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../../node_modules');
  for (const name of ['@ffmpeg-installer/ffmpeg', '@ffprobe-installer/ffprobe']) {
    const tool = require(name);
    console.log(JSON.stringify({ package: name, ...prepareExecutable(tool.path, root) }));
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
