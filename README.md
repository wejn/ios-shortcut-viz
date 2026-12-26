# iOS Shortcut Visualizer

A zero-dependency toolkit to parse, visualize, and embed Apple iOS/macOS Shortcuts (`.shortcut`, `.wflow`, `.plist`, or JSON) with interactive foldable branches, live search, and clickable Magic Variable links.

Works identically in modern browsers and Node.js 22+ — including **signed iOS 15+ `.shortcut` files** (`AEA1` profile 0 → pure-JS `LZFSE`/`LZVN` → `AA01` → `bplist00`).

## Features

- **Zero dependencies** — single self-contained `shortcut-viewer.js` (~141 KB unminified)
- **Shadow DOM Web Component** (`<ios-shortcut-viewer>`) — host site CSS never leaks in or out
- **Foldable / unfoldable branches** — `If` / `Otherwise`, `Choose from Menu`, `Repeat`, and `Repeat with Each` with collapsed action/nested counts and clickable guide rails
- **Live search** — highlights matching actions/conditions and auto-expands ancestor branches
- **Clickable Magic Variables** — clicking an action-output pill unfolds parent branches, scrolls to the producing action, and highlights it
- **Compact & Detailed views** — toggle HTTP headers, Form/JSON dictionaries, and multiline text blocks
- **Light / Dark / Auto themes** + raw **JSON view** with Copy button
- **Drag-and-drop browser inspector** (`dropzone` attribute)

## Files

- `shortcut-viewer.js` — bundled zero-dependency browser script (registers `<ios-shortcut-viewer>`)
- `visualize-shortcut.mjs` — Node.js CLI to generate standalone HTML, embed snippets, or JSON
- `demo.html` — interactive preview with drag-and-drop file loading (`Pastebin.shortcut` preloaded)
- `src/` — modular source files (`parser.js`, `catalog.js`, `ast.js`, `viewer.js`)
- `build.mjs` — rebuilds `shortcut-viewer.js` from `src/`
- `examples/` — sample `Pastebin.shortcut`, generated `Pastebin.html`, and `Pastebin-embed.html`

## CLI Usage

```bash
# Generate a completely self-contained interactive HTML page
node visualize-shortcut.mjs MyShortcut.shortcut -o MyShortcut.html

# Generate a lightweight website embed snippet (uses external shortcut-viewer.js)
node visualize-shortcut.mjs MyShortcut.shortcut --format embed --script-url /assets/shortcut-viewer.js -o embed.html

# Generate a self-contained HTML fragment you can paste into any blog post / Markdown page
node visualize-shortcut.mjs MyShortcut.shortcut --format embed-inline -o embed-inline.html

# Dump decoded AST or raw plist as JSON
node visualize-shortcut.mjs MyShortcut.shortcut --format json -o shortcut.json
node visualize-shortcut.mjs MyShortcut.shortcut --format json --raw -o raw.json
```

Useful flags:
- `--title "Custom Name"` — override the shortcut title (Shortcuts files do not store a name inside the plist)
- `--theme auto|light|dark` — set initial color theme
- `--collapsed` — start with all branches folded
- `--max-height 650px` — cap embed height with internal scrolling
- `--no-raw-embed` — omit the raw plist from the JSON view inside HTML/embed outputs for smaller files

## Embedding on a Website

### Option 1: Load a `.shortcut` file client-side
```html
<script src="shortcut-viewer.js" defer></script>
<ios-shortcut-viewer src="Pastebin.shortcut" title="Pastebin"></ios-shortcut-viewer>
```
*(The target `.shortcut` file must be served from the same origin or with CORS enabled.)*

### Option 2: Static pre-parsed embed (zero extra network requests)
Use `--format embed` to bake the parsed JSON directly inside `<ios-shortcut-viewer>`:
```html
<ios-shortcut-viewer theme="auto">
  <script type="application/json">{ ... }</script>
</ios-shortcut-viewer>
<script src="/assets/shortcut-viewer.js" defer></script>
```

### Option 3: Zero-asset paste-in fragment or `<iframe>`
- Use `--format embed-inline` to get a single HTML fragment with JS and data inlined.
- Or host the standalone `--format html` file and embed it via `<iframe src="Pastebin.html" style="width:100%;height:700px;border:0;"></iframe>`.

### Option 4: Interactive dropzone
```html
<script src="shortcut-viewer.js" defer></script>
<ios-shortcut-viewer dropzone></ios-shortcut-viewer>
```

## Security & Privacy Note

When sharing or publishing a visualization of a shortcut, review its actions first — shortcuts occasionally contain hardcoded API tokens, URLs, or personal text (which this viewer displays faithfully). Also note that signed `.shortcut` files exported with "People Who Know Me" include hashes of contact info in their AEA1 metadata; the viewer does not render those hashes, though the raw file contains them.

## Supported Formats

| Format | Support |
| --- | --- |
| Signed iOS 15+ `.shortcut` (`AEA1` profile 0) | Full pure-JS extraction (`LZFSE` `bvx2`/`bvx1`, `LZVN` `bvxn`, raw `bvx-`, `AA01`, `bplist00`) |
| Unsigned `.shortcut` / `.wflow` (`bplist00`) | Full support |
| Unsigned XML plist | Full support |
| Pre-decoded JSON | Full support |

*(SHA-256 segment checksums are verified automatically in Node.js and over HTTPS/`localhost`; on `file://` origins where browsers disable `crypto.subtle`, verification is skipped cleanly.)*

## Rebuilding & Testing

```bash
node build.mjs
node test/test-parser.mjs
```

## LLM disclosure

No LLMs were harmed during development of this software.

But, I also haven't written a single line of it[^1]; this is all one-shotted using Gemini Neon High, to scratch my itch.

[^1]: Except for the [Pastebin.shortcut](https://github.com/wejn/ios-shortcut-viz/blob/master/examples/Pastebin.shortcut) and the disclosure itself.
