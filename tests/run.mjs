/**
 * Minimal test runner: bundles the TypeScript tests with the esbuild that is
 * already a dependency and imports the result straight from memory, so no
 * extra test framework and no temporary files are needed.
 *
 * `obsidian` only exists inside the Obsidian runtime, so it is aliased to a
 * stub that provides just the names our source files import.
 */
import esbuild from 'esbuild';

const result = await esbuild.build({
  entryPoints: ['tests/all.test.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  write: false,
  logLevel: 'warning',
  alias: { obsidian: './tests/obsidianStub.ts' },
});

const code = Buffer.from(result.outputFiles[0].text).toString('base64');
await import(`data:text/javascript;base64,${code}`);
