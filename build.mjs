#!/usr/bin/env node
/**
 * Bundles src/*.js into a single zero-dependency browser script: shortcut-viewer.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const files = ['src/parser.js', 'src/catalog.js', 'src/ast.js', 'src/viewer.js'];

function stripModuleSyntax(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^\s*export\s+(?=(?:async\s+)?function|class|const|let|var)/gm, '');
}

const chunks = files.map((rel) => {
  const full = path.join(root, rel);
  const src = fs.readFileSync(full, 'utf8');
  return `// ---- ${rel} ----\n${stripModuleSyntax(src).trim()}\n`;
});

const bundle = `/*! ios-shortcut-viewer — zero-dependency embeddable iOS Shortcut visualizer */
(function (global) {
  'use strict';

${chunks.join('\n')}

  registerShortcutViewer('ios-shortcut-viewer');

  global.ShortcutViewer = {
    parseShortcutBytes,
    lzfseDecompress,
    parseBplist,
    parseXmlPlist,
    listAppleArchive,
    buildShortcutAst,
    IosShortcutViewer,
    registerShortcutViewer,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
`;

const unsafeMatches = [
  ['<!--', /<!--/],
  ['-->', /-->/],
  ['<script', /<script/i],
  ['</script', /<\/script/i],
].filter(([, re]) => re.test(bundle));
if (unsafeMatches.length) {
  throw new Error(
    `Unsafe HTML sequence(s) in bundle (would break inline <script> embedding): ${unsafeMatches.map(([s]) => s).join(', ')}`
  );
}

const outPath = path.join(root, 'shortcut-viewer.js');
fs.writeFileSync(outPath, bundle, 'utf8');
console.log(`Built ${outPath} (${(Buffer.byteLength(bundle) / 1024).toFixed(1)} KB)`);
