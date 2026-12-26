#!/usr/bin/env node
/**
 * CLI tool to visualize iOS .shortcut / .wflow / .plist / .json files.
 *
 * Usage:
 *   node visualize-shortcut.mjs <input.shortcut> [options]
 *
 * Options:
 *   -o, --output <path>       Output file path (use "-" for stdout; default: <name>.html)
 *   --format <mode>           html | embed | embed-inline | json (default: html)
 *   --title <name>            Override shortcut title (default: filename)
 *   --theme <mode>            auto | light | dark (default: auto)
 *   --collapsed               Start with all branches collapsed
 *   --max-height <css>        Optional max-height on embed (e.g. 640px)
 *   --script-url <url>        URL for shortcut-viewer.js in --format embed
 *   --raw                     With --format json, output raw decoded plist JSON
 *   --no-raw-embed            Omit raw plist from HTML/embed JSON payload (smaller file)
 *   -h, --help                Show help
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseShortcutBytes } from './src/parser.js';
import { buildShortcutAst } from './src/ast.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function printHelp() {
  console.log(`Usage: visualize-shortcut.mjs <input.shortcut> [options]

Options:
  -o, --output <path>     Output path ("-" for stdout; default: <basename>.html / .json)
  --format <fmt>          html | embed | embed-inline | json (default: html)
  --title <name>          Override display title
  --theme <theme>         auto | light | dark (default: auto)
  --collapsed             Start with all branches folded
  --max-height <css>      Optional CSS max-height (e.g. 650px)
  --script-url <url>      Script src URL for --format embed (default: ./shortcut-viewer.js)
  --raw                   Output raw decoded plist when --format json
  --no-raw-embed          Exclude raw plist inside HTML/embed payload (smaller output)
  -h, --help              Show this help`);
}

function escapeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeJsForInlineScript(js) {
  return js.replace(/<\/script/gi, '<\\/script');
}

function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseArgs(argv) {
  const opts = {
    input: null,
    output: null,
    format: 'html',
    title: null,
    theme: 'auto',
    collapsed: false,
    maxHeight: null,
    scriptUrl: './shortcut-viewer.js',
    raw: false,
    includeRawEmbed: true,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-o' || a === '--output') opts.output = argv[++i];
    else if (a === '--format') opts.format = argv[++i];
    else if (a === '--title') opts.title = argv[++i];
    else if (a === '--theme') opts.theme = argv[++i];
    else if (a === '--collapsed') opts.collapsed = true;
    else if (a === '--max-height') opts.maxHeight = argv[++i];
    else if (a === '--script-url') opts.scriptUrl = argv[++i];
    else if (a === '--raw') opts.raw = true;
    else if (a === '--no-raw-embed') opts.includeRawEmbed = false;
    else if (a.startsWith('-')) throw new Error(`Unknown flag: ${a}`);
    else if (!opts.input) opts.input = a;
    else throw new Error(`Unexpected extra argument: ${a}`);
  }
  return opts;
}

function viewerTag(ast, opts) {
  const attrs = [`theme="${escapeAttr(opts.theme)}"`];
  if (opts.collapsed) attrs.push('collapsed');
  if (opts.maxHeight) attrs.push(`max-height="${escapeAttr(opts.maxHeight)}"`);
  return `<ios-shortcut-viewer ${attrs.join(' ')}>\n  <script type="application/json">${escapeJsonForScript(ast)}</script>\n</ios-shortcut-viewer>`;
}

function buildStandaloneHtml(ast, viewerJs, opts) {
  const safeTitle = escapeAttr(ast.meta.name);
  const bg = opts.theme === 'dark' ? '#0c0d11' : opts.theme === 'light' ? '#eef0f4' : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle} — iOS Shortcut Visualizer</title>
  <style>
    :root {
      color-scheme: light dark;
    }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: ${bg || '#eef0f4'};
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", Roboto, sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      html, body {
        background: ${opts.theme === 'light' ? '#eef0f4' : '#0c0d11'};
      }
    }
    .page {
      max-width: 820px;
      margin: 0 auto;
      padding: 24px 16px 40px;
    }
    @media (max-width: 560px) {
      .page {
        padding: 12px 8px 24px;
      }
    }
  </style>
</head>
<body>
  <main class="page">
    ${viewerTag(ast, opts)}
  </main>
  <script>${escapeJsForInlineScript(viewerJs)}</script>
</body>
</html>
`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.input) {
    printHelp();
    process.exit(opts.help ? 0 : 1);
  }
  if (!['html', 'embed', 'embed-inline', 'json'].includes(opts.format)) {
    throw new Error(`Invalid --format "${opts.format}". Expected html, embed, embed-inline, or json.`);
  }

  const inputBytes = fs.readFileSync(opts.input);
  const parsed = await parseShortcutBytes(inputBytes);
  const defaultTitle = path.basename(opts.input).replace(/\.(shortcut|wflow|plist|json)$/i, '');
  const ast = buildShortcutAst(parsed, {
    name: opts.title || defaultTitle,
    includeRaw: opts.raw || opts.includeRawEmbed,
  });

  let outputText = '';
  if (opts.format === 'json') {
    const payload = opts.raw ? ast.raw : ast;
    outputText = JSON.stringify(payload, null, 2) + '\n';
  } else if (opts.format === 'embed') {
    outputText = `${viewerTag(ast, opts)}\n<script src="${escapeAttr(opts.scriptUrl)}" defer></script>\n`;
  } else if (opts.format === 'embed-inline') {
    const viewerJs = fs.readFileSync(path.join(__dirname, 'shortcut-viewer.js'), 'utf8');
    outputText = `${viewerTag(ast, opts)}\n<script>${escapeJsForInlineScript(viewerJs)}</script>\n`;
  } else {
    const viewerJs = fs.readFileSync(path.join(__dirname, 'shortcut-viewer.js'), 'utf8');
    outputText = buildStandaloneHtml(ast, viewerJs, opts);
  }

  if (opts.output === '-') {
    process.stdout.write(outputText);
    return;
  }

  const ext = opts.format === 'json' ? '.json' : '.html';
  const outPath = opts.output || path.join(path.dirname(opts.input), `${defaultTitle}${opts.format === 'embed' || opts.format === 'embed-inline' ? '-embed' : ''}${ext}`);
  fs.writeFileSync(outPath, outputText, 'utf8');
  console.error(`Wrote ${outPath} (${(Buffer.byteLength(outputText) / 1024).toFixed(1)} KB) — ${ast.meta.totalActions} actions, ${ast.meta.totalBranches} branches`);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
