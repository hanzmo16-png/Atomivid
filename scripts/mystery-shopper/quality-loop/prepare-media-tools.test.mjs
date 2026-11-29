/** Controlled executable doubles test worker setup, never media integrity or production. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, statSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareExecutable } from './prepare-media-tools.mjs';

test('ignore-scripts permission counterexample: existing0644 executable fails, then owner+x repair runs it without changing bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'media-tool-setup-'));
  try {
    const modules = join(root, 'node_modules'); mkdirSync(modules);
    const file = join(modules, 'ffprobe');
    writeFileSync(file, '#!/bin/sh\nprintf "ffprobe version SYNTHETIC-SETUP-DOUBLE\\n"\n'); chmodSync(file, 0o644);
    const bytes = readFileSync(file);
    assert.throws(() => execFileSync(file, ['-version']), error => error.code === 'EACCES');
    const result = prepareExecutable(file, modules);
    assert.equal(result.beforeMode, '644'); assert.equal(result.afterMode, '744');
    assert.match(result.version, /SYNTHETIC-SETUP-DOUBLE/);
    assert.deepEqual(readFileSync(file), bytes);
    assert.equal(statSync(file).mode & 0o777, 0o744);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing executable, outside-root symlink and nonzero native exit fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'media-tool-negative-'));
  try {
    const modules = join(root, 'node_modules'); mkdirSync(modules);
    assert.throws(() => prepareExecutable(join(modules, 'missing'), modules), /ENOENT/);
    const outside = join(root, 'outside'); writeFileSync(outside, '#!/bin/sh\nexit 0\n'); chmodSync(outside, 0o644);
    const link = join(modules, 'link'); symlinkSync(outside, link);
    assert.throws(() => prepareExecutable(link, modules), /OUTSIDE_PINNED_ROOT/);
    assert.equal(statSync(outside).mode & 0o777, 0o644);
    const failed = join(modules, 'failed'); writeFileSync(failed, '#!/bin/sh\nexit 23\n'); chmodSync(failed, 0o644);
    assert.throws(() => prepareExecutable(failed, modules), error => error.status === 23);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
