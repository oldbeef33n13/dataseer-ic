// Build from local, verified renderer assets. DSH serves the resulting client as one same-origin script.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { releaseManifest, verifyReleaseFiles } from '../vendors/dataseer-ui/scripts/verify-renderer.mjs';
import { resolveTheme } from '../vendors/dataseer-ui/apps/dsh/theme.mjs';

const ui = new URL('../vendors/dataseer-ui/', import.meta.url);
const themeFile = process.env.DSH_THEME_FILE || new URL('../runtime/dsh-theme.json', import.meta.url);
const theme = resolveTheme(JSON.parse(await readFile(themeFile, 'utf8')));
const interaction = JSON.parse(await readFile(new URL('../runtime/interaction.json', import.meta.url), 'utf8'));
if (typeof interaction.capabilitiesVisible !== 'boolean') throw Error('Expected a boolean capabilitiesVisible');
const { build } = createRequire(new URL('package.json', ui))('esbuild');
const client = new URL('../vendors/dari/dist/dsh-plugin-dari-client/lib/client.js', import.meta.url);
const plain = await readFile(client, 'utf8');
if (!plain.includes('typeof __DARI_LINE_UI__') || plain.includes('/* dataseer-ui:')) {
  throw Error('Expected a fresh DSH client with the optional line chart adapter');
}
const { root, bytes } = await releaseManifest(fileURLToPath(new URL('dist/web/', ui)));
const { releaseId } = await verifyReleaseFiles(root, bytes);
const manifest = JSON.parse(bytes);
if (manifest.contracts.view !== 1 || manifest.entrypoints.view !== 'view.mjs') {
  throw Error('Unsupported DSH view contract');
}
const result = await build({
  absWorkingDir: fileURLToPath(ui),
  entryPoints: [fileURLToPath(new URL('./dsh-client-entry.mjs', import.meta.url))],
  bundle: true, write: false, metafile: true, minify: true, format: 'iife',
  globalName: 'lineAdapter', platform: 'browser', target: 'es2022',
  loader: { '.css': 'text' }, define: { 'import.meta.url': 'document.baseURI' },
});
if (result.outputFiles.length !== 1 || Object.values(result.metafile.outputs).some(output => output.imports.length)) {
  throw Error('The DSH client must be self-contained');
}
for (const input of Object.keys(result.metafile.inputs)) {
  if (input.startsWith('dist/web/') && !Object.hasOwn(manifest.files, input.slice('dist/web/'.length))) {
    throw Error('Renderer asset missing from verified manifest: ' + input);
  }
}
// Keep the module loader's require calls intact. Defer UI initialization until an eligible delivery arrives.
const output = `/* dataseer-ui:${releaseId} */
(() => {
  function initialize() {
    ${result.outputFiles[0].text}
    return lineAdapter;
  }
  let renderer;
  const theme = ${JSON.stringify(theme)};
  const __DARI_LINE_UI__ = {
    capabilitiesVisible: ${interaction.capabilitiesVisible},
    mount(element, payload, status, drill, host) {
      return (renderer ??= initialize()).mount(element, payload, status, drill, { theme, ...host });
    }
  };
  ${plain}
})();
`;
const temporary = new URL('./client.js.tmp', client);
await writeFile(temporary, output);
await rename(temporary, client);
console.log('DSH interactive client', releaseId, Buffer.byteLength(output), 'bytes');
