import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  lzfseDecompress,
  parseAea1Container,
  listAppleArchive,
  parseShortcutBytes,
} from '../src/parser.js';
import { buildShortcutAst, splitTokenString } from '../src/ast.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-test-'));

function cleanup() {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function lzfseEncodeCli(rawBuf) {
  const inF = path.join(tmpDir, 'in.bin');
  const outF = path.join(tmpDir, 'out.lzfse');
  fs.writeFileSync(inF, rawBuf);
  execFileSync('lzfse', ['-encode', '-i', inF, '-o', outF]);
  return fs.readFileSync(outF);
}

function lzfseDecodeCli(compBuf) {
  const inF = path.join(tmpDir, 'in.lzfse');
  const outF = path.join(tmpDir, 'out.bin');
  fs.writeFileSync(inF, compBuf);
  execFileSync('lzfse', ['-decode', '-i', inF, '-o', outF]);
  return fs.readFileSync(outF);
}

function magic4(buf) {
  return buf.subarray(0, 4).toString('ascii');
}

try {
  // 1. Pastebin.shortcut byte-for-byte vs lzfse CLI
  const pastebin = fs.readFileSync(path.join(root, 'examples', 'Pastebin.shortcut'));
  const aea = parseAea1Container(pastebin);
  assert.equal(aea.segments.length, 1);
  const seg = aea.segments[0];
  assert.equal(magic4(Buffer.from(seg.data)), 'bvx2', 'Pastebin.shortcut should be bvx2');
  const jsDecoded = lzfseDecompress(seg.data, seg.rawSize);
  const cliDecoded = lzfseDecodeCli(seg.data);
  assert.equal(Buffer.compare(Buffer.from(jsDecoded), cliDecoded), 0, 'JS LZFSE output must match lzfse CLI byte-for-byte');
  const sha = crypto.createHash('sha256').update(jsDecoded).digest('hex');
  assert.equal(sha, Buffer.from(seg.sha256).toString('hex'), 'SHA-256 must match AEA1 segment header');
  const aaEntries = listAppleArchive(jsDecoded);
  assert.ok(aaEntries.some((e) => e.type === 'F' && e.path === 'Shortcut.wflow'));
  const parsedPastebin = await parseShortcutBytes(pastebin);
  assert.equal(parsedPastebin.signed, true);
  assert.equal(parsedPastebin.checksumVerified, true);
  assert.equal(parsedPastebin.shortcut.WFWorkflowActions.length, 144);
  const ast = buildShortcutAst(parsedPastebin, { name: 'Pastebin' });
  assert.equal(ast.meta.totalBranches, 24);
  assert.equal(ast.meta.leafActions, 80);
  assert.equal(ast.meta.iconColor, '#5856D6');
  console.log('PASS 1: Pastebin.shortcut bvx2 byte-for-byte & AST verified');

  // 2a. Synthetic LZVN (bvxn) payload
  const smallText = Buffer.from(
    'Hello iOS Shortcuts! '.repeat(10) +
    'Repeating pattern ABCDEFGH 12345678 ABCDEFGH 12345678! ' +
    'Testing LZVN decompression with emojis 😀🎉 and UTF-8 東京.',
    'utf8'
  );
  const smallComp = lzfseEncodeCli(smallText);
  assert.equal(magic4(smallComp), 'bvxn', `Expected bvxn for small payload, got ${magic4(smallComp)}`);
  const smallDec = Buffer.from(lzfseDecompress(smallComp, smallText.length));
  assert.equal(Buffer.compare(smallDec, smallText), 0, 'LZVN bvxn roundtrip mismatch');
  console.log(`PASS 2a: Synthetic bvxn (${smallText.length}B -> ${smallComp.length}B) verified`);

  // 2b. Synthetic large bvx2 payload (~35KB)
  const medParts = [];
  for (let i = 0; i < 600; i++) {
    medParts.push(`Action ${i}: is.workflow.actions.conditional mode=${i % 3} value="hello_${i % 17}"\n`);
  }
  const medText = Buffer.from(medParts.join(''), 'utf8');
  const medComp = lzfseEncodeCli(medText);
  assert.equal(magic4(medComp), 'bvx2', `Expected bvx2 for medium payload, got ${magic4(medComp)}`);
  const medDec = Buffer.from(lzfseDecompress(medComp, medText.length));
  assert.equal(Buffer.compare(medDec, medText), 0, 'LZFSE bvx2 roundtrip mismatch');
  console.log(`PASS 2b: Synthetic bvx2 (${medText.length}B -> ${medComp.length}B) verified`);

  // 2c. Synthetic incompressible random bytes + explicit bvx- uncompressed block
  const randBytes = crypto.randomBytes(10000);
  const randComp = lzfseEncodeCli(randBytes);
  const randDec = Buffer.from(lzfseDecompress(randComp, randBytes.length));
  assert.equal(Buffer.compare(randDec, randBytes), 0, `Random roundtrip mismatch (${magic4(randComp)})`);
  const rawPayload = Buffer.from('Uncompressed raw LZFSE block test data!');
  const rawBlock = Buffer.alloc(8 + rawPayload.length + 4);
  rawBlock.write('bvx-', 0, 'ascii');
  rawBlock.writeUInt32LE(rawPayload.length, 4);
  rawPayload.copy(rawBlock, 8);
  rawBlock.write('bvx$', 8 + rawPayload.length, 'ascii');
  const rawBlockDec = Buffer.from(lzfseDecompress(rawBlock, rawPayload.length));
  assert.equal(Buffer.compare(rawBlockDec, rawPayload), 0, 'Explicit bvx- block mismatch');
  console.log(`PASS 2c: Random bytes (${magic4(randComp)}) & explicit bvx- block verified`);

  // 2d. Empty/tiny LZVN edge cases (various lengths)
  for (const len of [1, 7, 8, 16, 100, 512, 2048]) {
    const buf = Buffer.from('A'.repeat(Math.ceil(len / 2)) + 'B'.repeat(Math.floor(len / 2)), 'utf8').subarray(0, len);
    const comp = lzfseEncodeCli(buf);
    const dec = Buffer.from(lzfseDecompress(comp, buf.length));
    assert.equal(Buffer.compare(dec, buf), 0, `Roundtrip failed for len=${len} (${magic4(comp)})`);
  }
  console.log('PASS 2d: Multi-size LZFSE/LZVN/raw edge cases verified');

  // 3. Unsigned bplist00 + signed 64-bit int + UTF-16 emoji + date + XML plist
  const pyOut = path.join(tmpDir, 'test.bplist');
  const pyXml = path.join(tmpDir, 'test.xml.plist');
  execFileSync('python3', ['-c', `
import plistlib, datetime
obj = {
  "WFWorkflowClientVersion": "4000",
  "WFWorkflowIcon": {"WFWorkflowIconStartColor": -2873601, "WFWorkflowIconGlyphNumber": 61440},
  "WFWorkflowActions": [
    {
      "WFWorkflowActionIdentifier": "is.workflow.actions.gettext",
      "WFWorkflowActionParameters": {
        "UUID": "U1",
        "WFTextActionText": "Hello 😀 東京 \\u2603"
      }
    },
    {
      "WFWorkflowActionIdentifier": "is.workflow.actions.choosefrommenu",
      "WFWorkflowActionParameters": {
        "GroupingIdentifier": "G1",
        "WFControlFlowMode": 0,
        "WFMenuPrompt": "Pick one",
        "WFMenuItems": ["Alpha", "Beta"]
      }
    },
    {
      "WFWorkflowActionIdentifier": "is.workflow.actions.choosefrommenu",
      "WFWorkflowActionParameters": {
        "GroupingIdentifier": "G1",
        "WFControlFlowMode": 1,
        "WFMenuItemTitle": "Alpha"
      }
    },
    {
      "WFWorkflowActionIdentifier": "is.workflow.actions.repeat.count",
      "WFWorkflowActionParameters": {
        "GroupingIdentifier": "G2",
        "WFControlFlowMode": 0,
        "WFRepeatCount": 3
      }
    },
    {
      "WFWorkflowActionIdentifier": "is.workflow.actions.notification",
      "WFWorkflowActionParameters": {"WFNotificationActionBody": "Hi"}
    },
    {
      "WFWorkflowActionIdentifier": "is.workflow.actions.repeat.count",
      "WFWorkflowActionParameters": {"GroupingIdentifier": "G2", "WFControlFlowMode": 2}
    },
    {
      "WFWorkflowActionIdentifier": "is.workflow.actions.choosefrommenu",
      "WFWorkflowActionParameters": {
        "GroupingIdentifier": "G1",
        "WFControlFlowMode": 1,
        "WFMenuItemTitle": "Beta"
      }
    },
    {
      "WFWorkflowActionIdentifier": "is.workflow.actions.choosefrommenu",
      "WFWorkflowActionParameters": {"GroupingIdentifier": "G1", "WFControlFlowMode": 2}
    }
  ],
  "NegInt": -42,
  "BigNeg": -900000000000000000,
  "FloatVal": 3.5,
  "DateVal": datetime.datetime(2026, 12, 26, 8, 0, 0),
  "RawData": b"\\x01\\x02\\x03"
}
open(${JSON.stringify(pyOut)}, "wb").write(plistlib.dumps(obj, fmt=plistlib.FMT_BINARY))
open(${JSON.stringify(pyXml)}, "wb").write(plistlib.dumps(obj, fmt=plistlib.FMT_XML))
`]);

  const bp = await parseShortcutBytes(fs.readFileSync(pyOut));
  assert.equal(bp.format, 'bplist');
  assert.equal(bp.signed, false);
  assert.equal(bp.shortcut.NegInt, -42);
  assert.equal(bp.shortcut.BigNeg, '-900000000000000000');
  assert.equal(bp.shortcut.FloatVal, 3.5);
  assert.equal(bp.shortcut.WFWorkflowActions[0].WFWorkflowActionParameters.WFTextActionText, 'Hello 😀 東京 ☃');
  const bpAst = buildShortcutAst(bp, { name: 'MenuTest' });
  assert.equal(bpAst.tree[1].kind, 'block');
  assert.equal(bpAst.tree[1].blockKind, 'menu');
  assert.equal(bpAst.tree[1].branches.length, 2);
  assert.equal(bpAst.tree[1].branches[0].label, 'Alpha');
  assert.equal(bpAst.tree[1].branches[0].nestedBranchCount, 1);
  console.log('PASS 3: Unsigned bplist00 (signed ints, UTF-16 emoji, menu + repeat) verified');

  const xp = await parseShortcutBytes(fs.readFileSync(pyXml));
  assert.equal(xp.format, 'xml-plist');
  assert.equal(xp.shortcut.NegInt, -42);
  assert.equal(xp.shortcut.WFWorkflowActions[0].WFWorkflowActionParameters.WFTextActionText, 'Hello 😀 東京 ☃');
  console.log('PASS 4: Unsigned XML plist verified');

  // 5. UTF-16 emoji offset splitting in WFTextTokenString
  const tokRes = splitTokenString({
    WFSerializationType: 'WFTextTokenString',
    Value: {
      string: 'https://example.com/?q=😀東京\uFFFC&lang=ja',
      attachmentsByRange: { '{27, 1}': { Type: 'Clipboard' } },
    },
  }, new Map());
  assert.equal(tokRes.length, 3);
  assert.equal(tokRes[0].v, 'https://example.com/?q=😀東京');
  assert.equal(tokRes[1].t, 'var');
  assert.equal(tokRes[1].label, 'Clipboard');
  assert.equal(tokRes[2].v, '&lang=ja');
  console.log('PASS 5: UTF-16 emoji offset splitting verified');

  // 6. CLI format checks
  const cliScript = path.join(root, 'visualize-shortcut.mjs');
  const sample = path.join(root, 'examples', 'Pastebin.shortcut');
  const htmlOut = execFileSync('node', [cliScript, sample, '--format', 'html', '-o', '-'], { encoding: 'utf8' });
  assert.ok(htmlOut.includes('<!DOCTYPE html>') && htmlOut.includes('<ios-shortcut-viewer'));
  const embedOut = execFileSync('node', [cliScript, sample, '--format', 'embed', '--script-url', '/js/sv.js', '-o', '-'], { encoding: 'utf8' });
  assert.ok(embedOut.includes('src="/js/sv.js"') && !embedOut.includes('<!DOCTYPE html>'));
  const inlineOut = execFileSync('node', [cliScript, sample, '--format', 'embed-inline', '-o', '-'], { encoding: 'utf8' });
  assert.ok(inlineOut.includes('customElements.define') && !inlineOut.includes('<!DOCTYPE html>'));
  const jsonOut = JSON.parse(execFileSync('node', [cliScript, sample, '--format', 'json', '-o', '-'], { encoding: 'utf8' }));
  assert.equal(jsonOut.meta.totalActions, 144);
  const rawOut = JSON.parse(execFileSync('node', [cliScript, sample, '--format', 'json', '--raw', '-o', '-'], { encoding: 'utf8' }));
  assert.equal(rawOut.WFWorkflowActions.length, 144);
  console.log('PASS 6: CLI formats (html, embed, embed-inline, json, json --raw) verified');

  console.log('\nALL PARSER & CLI TESTS PASSED');
} finally {
  cleanup();
}
