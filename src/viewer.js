/**
 * <ios-shortcut-viewer> Shadow-DOM Web Component.
 * Zero dependencies; supports:
 *   - <ios-shortcut-viewer src="MyShortcut.shortcut"></ios-shortcut-viewer>
 *   - <ios-shortcut-viewer> with an embedded application/json child block
 *   - <ios-shortcut-viewer dropzone></ios-shortcut-viewer>
 * Attributes:
 *   - src        URL to a .shortcut, .wflow, .plist, or .json file
 *   - title      Override display title
 *   - theme      "auto" | "light" | "dark" (default: "auto")
 *   - collapsed  Start with all branches folded
 *   - max-height Optional CSS max-height for scrollable embedded card
 *   - dropzone   Show drag-and-drop / file-picker UI when no shortcut is loaded (or add "Open file" button)
 */

import { parseShortcutBytes } from './parser.js';
import { buildShortcutAst } from './ast.js';
import { CATEGORIES } from './catalog.js';

const ICONS = {
  shortcut: '<path d="M12 3l8 4.5-8 4.5L4 7.5 12 3z"/><path d="M4 12l8 4.5 8-4.5"/><path d="M4 16.5L12 21l8-4.5"/>',
  branch: '<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><path d="M6 8.2V15.8M18 8.2c0 4-6 3.5-6 7.6"/>',
  menu: '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="14" y2="18"/>',
  repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="3"/>',
  'circle-slash': '<circle cx="12" cy="12" r="9"/><line x1="8" y1="16" x2="16" y2="8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>',
  play: '<polygon points="6 4 20 12 6 20 6 4"/>',
  'corner-down-right': '<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
  note: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>',
  variable: '<path d="M4 7c0-1.1.9-2 2-2h1"/><path d="M20 7c0-1.1-.9-2-2-2h-1"/><path d="M4 17c0 1.1.9 2 2 2h1"/><path d="M20 17c0 1.1-.9 2-2 2h-1"/><path d="M9 9l6 6M15 9l-6 6"/>',
  'plus-circle': '<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>',
  text: '<polyline points="4 7 4 4 20 4 20 7"/><line x1="12" y1="4" x2="12" y2="20"/><line x1="8" y1="20" x2="16" y2="20"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  globe: '<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  'external-link': '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  hash: '<line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/>',
  braces: '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  'list-check': '<polyline points="3 6 4.5 7.5 7.5 4.5"/><line x1="11" y1="6" x2="21" y2="6"/><polyline points="3 12 4.5 13.5 7.5 10.5"/><line x1="11" y1="12" x2="21" y2="12"/><line x1="11" y1="18" x2="21" y2="18"/>',
  tag: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.2"/>',
  filter: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><line x1="10" y1="12" x2="14" y2="12"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  eye: '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/>',
  prompt: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  clipboard: '<rect x="9" y="2" width="6" height="4" rx="1"/><path d="M9 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3"/>',
  share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><polyline points="22 6 12 13 2 6"/>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2A19.79 19.79 0 0 1 11.19 19a19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  'map-pin': '<path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
  device: '<rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>',
  app: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  chevron: '<polyline points="6 9 12 15 18 9"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  unfold: '<polyline points="7 15 12 20 17 15"/><polyline points="7 9 12 4 17 9"/>',
  fold: '<polyline points="7 20 12 15 17 20"/><polyline points="7 4 12 9 17 4"/>',
};

function svg(name, size = 14) {
  const path = ICONS[name] || ICONS.layers;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STYLES = `
:host {
  display: block;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 14px;
  line-height: 1.45;
  color: var(--sv-fg);
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
  text-align: left;

  --sv-bg: #f5f6f8;
  --sv-surface: #ffffff;
  --sv-surface-alt: #f0f2f5;
  --sv-border: #e2e5ea;
  --sv-border-strong: #cdd2da;
  --sv-fg: #141820;
  --sv-muted: #5e6673;
  --sv-subtle: #8b93a1;
  --sv-accent: #2563eb;
  --sv-accent-soft: #eff4ff;
  --sv-shadow: 0 1px 2px rgba(16, 24, 40, 0.04), 0 1px 3px rgba(16, 24, 40, 0.03);

  --sv-comment-bg: #fef9e7;
  --sv-comment-border: #f2e09d;
  --sv-comment-fg: #6b5312;

  --sv-var-bg: #eaf2ff;
  --sv-var-fg: #1d4ed8;
  --sv-var-border: #cfe0ff;
  --sv-var-named-bg: #fff1e6;
  --sv-var-named-fg: #b44a09;
  --sv-var-named-border: #fdd8b8;
  --sv-var-input-bg: #e6f6ef;
  --sv-var-input-fg: #0e6f45;
  --sv-var-input-border: #bce8d4;
  --sv-var-sys-bg: #f1f3f5;
  --sv-var-sys-fg: #3b4252;
  --sv-var-sys-border: #d8dee6;

  --sv-branch-if: #3b6ea5;
  --sv-branch-else: #64748b;
  --sv-branch-menu: #1d8a7e;
  --sv-branch-repeat: #b86e18;
  --sv-rail: #d8dde6;
  --sv-rail-hover: #7c8aa0;
  --sv-match-bg: #fff6cf;
  --sv-pulse: rgba(37, 99, 235, 0.28);
  --sv-code-bg: #f3f4f6;
}

@media (prefers-color-scheme: dark) {
  :host([theme="auto"]),
  :host(:not([theme])) {
    --sv-bg: #13151a;
    --sv-surface: #1b1e25;
    --sv-surface-alt: #232731;
    --sv-border: #2c313c;
    --sv-border-strong: #3d4454;
    --sv-fg: #eceff4;
    --sv-muted: #9aa3b2;
    --sv-subtle: #6e7787;
    --sv-accent: #60a5fa;
    --sv-accent-soft: rgba(96, 165, 250, 0.14);
    --sv-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);

    --sv-comment-bg: rgba(217, 173, 56, 0.11);
    --sv-comment-border: rgba(217, 173, 56, 0.3);
    --sv-comment-fg: #f0d78c;

    --sv-var-bg: rgba(96, 165, 250, 0.16);
    --sv-var-fg: #93c5fd;
    --sv-var-border: rgba(96, 165, 250, 0.32);
    --sv-var-named-bg: rgba(249, 115, 22, 0.16);
    --sv-var-named-fg: #fdba74;
    --sv-var-named-border: rgba(249, 115, 22, 0.34);
    --sv-var-input-bg: rgba(52, 211, 153, 0.14);
    --sv-var-input-fg: #6ee7b7;
    --sv-var-input-border: rgba(52, 211, 153, 0.32);
    --sv-var-sys-bg: rgba(148, 163, 184, 0.14);
    --sv-var-sys-fg: #cbd5e1;
    --sv-var-sys-border: rgba(148, 163, 184, 0.28);

    --sv-branch-if: #6da0d4;
    --sv-branch-else: #94a3b8;
    --sv-branch-menu: #4db8ac;
    --sv-branch-repeat: #e0a04a;
    --sv-rail: #323846;
    --sv-rail-hover: #6c7a93;
    --sv-match-bg: rgba(250, 204, 21, 0.18);
    --sv-pulse: rgba(96, 165, 250, 0.42);
    --sv-code-bg: #111318;
  }
}

:host([theme="dark"]) {
  --sv-bg: #13151a;
  --sv-surface: #1b1e25;
  --sv-surface-alt: #232731;
  --sv-border: #2c313c;
  --sv-border-strong: #3d4454;
  --sv-fg: #eceff4;
  --sv-muted: #9aa3b2;
  --sv-subtle: #6e7787;
  --sv-accent: #60a5fa;
  --sv-accent-soft: rgba(96, 165, 250, 0.14);
  --sv-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);

  --sv-comment-bg: rgba(217, 173, 56, 0.11);
  --sv-comment-border: rgba(217, 173, 56, 0.3);
  --sv-comment-fg: #f0d78c;

  --sv-var-bg: rgba(96, 165, 250, 0.16);
  --sv-var-fg: #93c5fd;
  --sv-var-border: rgba(96, 165, 250, 0.32);
  --sv-var-named-bg: rgba(249, 115, 22, 0.16);
  --sv-var-named-fg: #fdba74;
  --sv-var-named-border: rgba(249, 115, 22, 0.34);
  --sv-var-input-bg: rgba(52, 211, 153, 0.14);
  --sv-var-input-fg: #6ee7b7;
  --sv-var-input-border: rgba(52, 211, 153, 0.32);
  --sv-var-sys-bg: rgba(148, 163, 184, 0.14);
  --sv-var-sys-fg: #cbd5e1;
  --sv-var-sys-border: rgba(148, 163, 184, 0.28);

  --sv-branch-if: #6da0d4;
  --sv-branch-else: #94a3b8;
  --sv-branch-menu: #4db8ac;
  --sv-branch-repeat: #e0a04a;
  --sv-rail: #323846;
  --sv-rail-hover: #6c7a93;
  --sv-match-bg: rgba(250, 204, 21, 0.18);
  --sv-pulse: rgba(96, 165, 250, 0.42);
  --sv-code-bg: #111318;
}

*, *::before, *::after {
  box-sizing: border-box;
}

button, input {
  font-family: inherit;
  font-size: inherit;
  color: inherit;
}

.sv-shell {
  background: var(--sv-bg);
  border: 1px solid var(--sv-border);
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  color: var(--sv-fg);
}

.sv-header {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 16px 18px 14px;
  background: var(--sv-surface);
  border-bottom: 1px solid var(--sv-border);
}

.sv-app-icon {
  width: 44px;
  height: 44px;
  border-radius: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  flex-shrink: 0;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 2px 6px rgba(0, 0, 0, 0.12);
}

.sv-title-group {
  min-width: 0;
  flex: 1;
}

.sv-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sv-title {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.015em;
  line-height: 1.25;
  color: var(--sv-fg);
}

.sv-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 7px;
}

.sv-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--sv-muted);
  background: var(--sv-surface-alt);
  border: 1px solid var(--sv-border);
  border-radius: 999px;
  padding: 2px 8px;
  white-space: nowrap;
}

.sv-chip-signed {
  color: var(--sv-var-input-fg);
  background: var(--sv-var-input-bg);
  border-color: var(--sv-var-input-border);
}

.sv-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  background: var(--sv-surface);
  border-bottom: 1px solid var(--sv-border);
}

.sv-search-wrap {
  position: relative;
  flex: 1 1 180px;
  min-width: 140px;
  display: flex;
  align-items: center;
}

.sv-search-icon {
  position: absolute;
  left: 9px;
  color: var(--sv-subtle);
  display: flex;
  pointer-events: none;
}

.sv-search {
  width: 100%;
  height: 30px;
  padding: 0 10px 0 30px;
  border-radius: 8px;
  border: 1px solid var(--sv-border);
  background: var(--sv-bg);
  color: var(--sv-fg);
  font-size: 12.5px;
  outline: none;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.sv-search:not(:placeholder-shown) {
  padding-right: 54px;
}

.sv-search:focus {
  border-color: var(--sv-accent);
  background: var(--sv-surface);
}

.sv-search::placeholder {
  color: var(--sv-subtle);
}

.sv-search-count {
  position: absolute;
  right: 26px;
  font-size: 11px;
  color: var(--sv-muted);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.sv-search-clear {
  position: absolute;
  right: 5px;
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  color: var(--sv-subtle);
  border-radius: 5px;
  cursor: pointer;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 0;
}

.sv-search-clear.visible {
  display: flex;
}

.sv-search-clear:hover {
  background: var(--sv-surface-alt);
  color: var(--sv-fg);
}

.sv-controls {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.sv-btn {
  height: 30px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--sv-border);
  background: var(--sv-surface);
  color: var(--sv-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
  white-space: nowrap;
}

.sv-btn:hover {
  background: var(--sv-surface-alt);
  color: var(--sv-fg);
  border-color: var(--sv-border-strong);
}

.sv-btn.active {
  background: var(--sv-accent-soft);
  color: var(--sv-accent);
  border-color: var(--sv-var-border);
}

.sv-body {
  padding: 14px;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.sv-node-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* Action card */
.sv-action {
  background: var(--sv-surface);
  border: 1px solid var(--sv-border);
  border-radius: 10px;
  padding: 8px 11px;
  box-shadow: var(--sv-shadow);
  transition: border-color 0.15s ease, opacity 0.15s ease, box-shadow 0.25s ease;
}

.sv-action:hover {
  border-color: var(--sv-border-strong);
}

.sv-action.sv-comment {
  background: var(--sv-comment-bg);
  border-color: var(--sv-comment-border);
  box-shadow: none;
  padding: 7px 11px;
}

.sv-action.sv-dimmed,
.sv-block.sv-dimmed {
  opacity: 0.34;
}

.sv-action.sv-match {
  background: var(--sv-match-bg);
  border-color: var(--sv-comment-border);
}

.sv-action.sv-pulse {
  border-color: var(--sv-accent);
  box-shadow: 0 0 0 3px var(--sv-pulse);
}

.sv-action-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  min-width: 0;
}

.sv-cat-icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  flex-shrink: 0;
  margin-top: 1px;
}

.sv-action-main {
  min-width: 0;
  flex: 1;
}

.sv-action-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.sv-action-title {
  font-weight: 600;
  font-size: 13px;
  color: var(--sv-fg);
}

.sv-comment .sv-action-title {
  display: none;
}

.sv-comment-text {
  font-size: 12.5px;
  color: var(--sv-comment-fg);
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.45;
}

.sv-summary {
  font-size: 12.5px;
  color: var(--sv-muted);
  display: inline;
  word-break: break-word;
  line-height: 1.55;
}

.sv-badge {
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--sv-surface-alt);
  border: 1px solid var(--sv-border);
  color: var(--sv-fg);
  white-space: nowrap;
}

.sv-output-badge {
  font-size: 11px;
  color: var(--sv-var-fg);
  background: var(--sv-var-bg);
  border: 1px solid var(--sv-var-border);
  border-radius: 5px;
  padding: 0 6px;
  white-space: nowrap;
}

.sv-import-badge {
  font-size: 11px;
  color: var(--sv-comment-fg);
  background: var(--sv-comment-bg);
  border: 1px solid var(--sv-comment-border);
  border-radius: 5px;
  padding: 0 6px;
  white-space: nowrap;
}

.sv-step {
  font-size: 10.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--sv-subtle);
  flex-shrink: 0;
  margin-left: auto;
  padding-top: 2px;
  font-variant-numeric: tabular-nums;
}

/* Inline tokens & magic variable pills */
.sv-tok-op {
  color: var(--sv-muted);
  font-weight: 550;
  padding: 0 3px;
}

.sv-tok-text {
  color: var(--sv-fg);
  white-space: pre-wrap;
}

.sv-var {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0px 6px;
  margin: 1px 1px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 550;
  line-height: 1.5;
  border: 1px solid var(--sv-var-border);
  background: var(--sv-var-bg);
  color: var(--sv-var-fg);
  vertical-align: baseline;
  max-width: 100%;
  word-break: break-word;
}

button.sv-var {
  cursor: pointer;
  transition: filter 0.12s ease, transform 0.08s ease;
}

button.sv-var:hover {
  filter: brightness(0.95);
}

.sv-var-var {
  background: var(--sv-var-named-bg);
  color: var(--sv-var-named-fg);
  border-color: var(--sv-var-named-border);
}

.sv-var-input {
  background: var(--sv-var-input-bg);
  color: var(--sv-var-input-fg);
  border-color: var(--sv-var-input-border);
}

.sv-var-clipboard,
.sv-var-date,
.sv-var-device,
.sv-var-app,
.sv-var-ask {
  background: var(--sv-var-sys-bg);
  color: var(--sv-var-sys-fg);
  border-color: var(--sv-var-sys-border);
}

.sv-var-agg {
  font-weight: 450;
  opacity: 0.82;
}

/* Action details drawer */
.sv-details {
  margin-top: 7px;
  padding-top: 7px;
  border-top: 1px dashed var(--sv-border);
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
}

.sv-details.hidden {
  display: none;
}

.sv-detail-row {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
}

.sv-detail-label {
  color: var(--sv-subtle);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  padding-top: 2px;
}

.sv-detail-val {
  min-width: 0;
  color: var(--sv-fg);
  word-break: break-word;
}

.sv-dict {
  border: 1px solid var(--sv-border);
  border-radius: 7px;
  overflow: hidden;
  background: var(--sv-bg);
}

.sv-dict-row {
  display: grid;
  grid-template-columns: minmax(80px, 34%) minmax(0, 1fr);
  gap: 8px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--sv-border);
  font-size: 11.5px;
  align-items: baseline;
}

.sv-dict-row:last-child {
  border-bottom: none;
}

.sv-dict-key {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--sv-muted);
  word-break: break-word;
}

.sv-dict-type {
  font-size: 10px;
  color: var(--sv-subtle);
  margin-left: 4px;
}

.sv-detail-toggle {
  margin-top: 4px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11.5px;
  color: var(--sv-accent);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.sv-detail-toggle:hover {
  text-decoration: underline;
}

/* Control-flow block & collapsible branches */
.sv-block {
  background: var(--sv-surface);
  border: 1px solid var(--sv-border);
  border-radius: 11px;
  box-shadow: var(--sv-shadow);
  overflow: hidden;
  transition: opacity 0.15s ease;
}

.sv-branch-head {
  width: 100%;
  border: none;
  background: var(--sv-surface);
  padding: 8px 11px;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  transition: background 0.12s ease;
}

.sv-branch-head:hover {
  background: var(--sv-surface-alt);
}

.sv-branch-head.sv-branch-else {
  border-top: 1px solid var(--sv-border);
  background: var(--sv-surface-alt);
}

.sv-branch-head.sv-branch-else:hover {
  filter: brightness(0.97);
}

.sv-branch-head.sv-match {
  background: var(--sv-match-bg);
}

.sv-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 20px;
  color: var(--sv-subtle);
  flex-shrink: 0;
  transition: transform 0.16s ease;
  transform: rotate(0deg);
}

.sv-branch.collapsed > .sv-branch-head .sv-chevron {
  transform: rotate(-90deg);
}

.sv-branch-label {
  font-weight: 650;
  font-size: 12.5px;
  flex-shrink: 0;
  padding-top: 1px;
}

.sv-block-if .sv-branch-label { color: var(--sv-branch-if); }
.sv-branch-head.sv-branch-else .sv-branch-label { color: var(--sv-branch-else); }
.sv-block-menu .sv-branch-label { color: var(--sv-branch-menu); }
.sv-block-repeat .sv-branch-label,
.sv-block-repeat-each .sv-branch-label { color: var(--sv-branch-repeat); }

.sv-branch-cond {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--sv-fg);
  line-height: 1.5;
  word-break: break-word;
}

.sv-fold-pill {
  font-size: 11px;
  color: var(--sv-muted);
  background: var(--sv-surface-alt);
  border: 1px solid var(--sv-border);
  border-radius: 999px;
  padding: 0 7px;
  white-space: nowrap;
  flex-shrink: 0;
  margin-left: auto;
  display: none;
}

.sv-branch.collapsed > .sv-branch-head .sv-fold-pill {
  display: inline-flex;
}

.sv-branch-body {
  display: flex;
  padding: 2px 10px 10px 10px;
  gap: 10px;
  background: var(--sv-bg);
  border-top: 1px solid var(--sv-border);
}

.sv-branch.collapsed > .sv-branch-body {
  display: none;
}

.sv-rail {
  width: 10px;
  flex-shrink: 0;
  position: relative;
  cursor: pointer;
  border: none;
  background: transparent;
  padding: 0;
}

.sv-rail::before {
  content: "";
  position: absolute;
  top: 4px;
  bottom: 2px;
  left: 4px;
  width: 2px;
  border-radius: 2px;
  background: var(--sv-rail);
  transition: background 0.12s ease;
}

.sv-rail:hover::before {
  background: var(--sv-rail-hover);
}

.sv-branch-children {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
}

.sv-empty-branch {
  font-size: 12px;
  color: var(--sv-subtle);
  font-style: italic;
  padding: 2px 4px;
}

.sv-block-end {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 12px;
  font-size: 11px;
  font-weight: 550;
  color: var(--sv-subtle);
  background: var(--sv-surface);
  border-top: 1px solid var(--sv-border);
}

.sv-menu-header {
  padding: 8px 11px;
  background: var(--sv-surface);
  display: flex;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--sv-border);
}

.sv-menu-option-head {
  border-top: 1px solid var(--sv-border);
}

/* Raw JSON view */
.sv-json-wrap {
  padding: 12px 14px;
  background: var(--sv-code-bg);
  position: relative;
  overflow: auto;
}

.sv-json-pre {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--sv-fg);
  white-space: pre;
}

.sv-copy-btn {
  position: sticky;
  top: 0;
  float: right;
  z-index: 2;
}

/* Input types popover */
.sv-info-panel {
  padding: 10px 14px;
  background: var(--sv-surface-alt);
  border-bottom: 1px solid var(--sv-border);
  font-size: 12px;
  color: var(--sv-muted);
  display: none;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
}

.sv-info-panel.open {
  display: flex;
}

.sv-chip-btn {
  cursor: pointer;
}

.sv-chip-btn:hover {
  border-color: var(--sv-border-strong);
  color: var(--sv-fg);
}

/* Dropzone / states */
.sv-dropzone {
  padding: 34px 20px;
  margin: 14px;
  border: 2px dashed var(--sv-border-strong);
  border-radius: 12px;
  background: var(--sv-surface);
  text-align: center;
  cursor: pointer;
  color: var(--sv-muted);
  transition: border-color 0.15s ease, background 0.15s ease;
}

.sv-dropzone:hover,
.sv-dropzone.dragover {
  border-color: var(--sv-accent);
  background: var(--sv-accent-soft);
  color: var(--sv-fg);
}

.sv-dropzone strong {
  display: block;
  font-size: 14px;
  color: var(--sv-fg);
  margin: 8px 0 4px;
}

.sv-dropzone span {
  font-size: 12px;
  color: var(--sv-muted);
}

.sv-error {
  margin: 14px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid rgba(220, 38, 38, 0.35);
  background: rgba(220, 38, 38, 0.08);
  color: var(--sv-fg);
  font-size: 13px;
}

.sv-loading {
  padding: 28px;
  text-align: center;
  color: var(--sv-muted);
  font-size: 13px;
}

.sv-file-input {
  display: none;
}

.sv-footer-note {
  padding: 7px 14px;
  font-size: 11px;
  color: var(--sv-subtle);
  background: var(--sv-surface);
  border-top: 1px solid var(--sv-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 560px) {
  .sv-header {
    padding: 13px 13px 11px;
    gap: 11px;
  }
  .sv-app-icon {
    width: 38px;
    height: 38px;
    border-radius: 9px;
  }
  .sv-title {
    font-size: 15.5px;
  }
  .sv-toolbar {
    padding: 8px 10px;
  }
  .sv-body {
    padding: 10px;
  }
  .sv-branch-body {
    padding: 2px 6px 8px 6px;
    gap: 6px;
  }
  .sv-detail-row {
    grid-template-columns: 1fr;
    gap: 2px;
  }
  .sv-btn-label {
    display: none;
  }
}
`;

function renderTokens(tokens) {
  if (!Array.isArray(tokens) || !tokens.length) return '';
  return tokens.map((tok) => {
    if (tok.t === 'text') {
      return `<span class="sv-tok-text">${escapeHtml(tok.v)}</span>`;
    }
    if (tok.t === 'op') {
      return `<span class="sv-tok-op">${escapeHtml(tok.v)}</span>`;
    }
    if (tok.t === 'var') {
      const cls = `sv-var sv-var-${tok.kind || 'var'}`;
      const agg = Array.isArray(tok.aggs) && tok.aggs.length
        ? `<span class="sv-var-agg"> · ${escapeHtml(tok.aggs.join(' · '))}</span>`
        : '';
      const iconName = tok.kind === 'input'
        ? 'share'
        : tok.kind === 'clipboard'
          ? 'clipboard'
          : tok.kind === 'date'
            ? 'calendar'
            : tok.kind === 'var'
              ? 'variable'
              : tok.kind === 'ask'
                ? 'prompt'
                : 'layers';
      if (tok.uuid) {
        const tip = tok.step ? `Jump to step #${tok.step}` : 'Jump to source action';
        return `<button type="button" class="${cls}" data-jump-uuid="${escapeHtml(tok.uuid)}" title="${escapeHtml(tip)}">${svg(iconName, 11)}<span>${escapeHtml(tok.label)}</span>${agg}</button>`;
      }
      return `<span class="${cls}">${svg(iconName, 11)}<span>${escapeHtml(tok.label)}</span>${agg}</span>`;
    }
    return '';
  }).join('');
}

function renderDictRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return '<span class="sv-empty-branch">Empty dictionary</span>';
  return `<div class="sv-dict">${rows.map((r) => {
    let valHtml;
    if (r.nested) {
      valHtml = renderDictRows(r.nested);
    } else {
      valHtml = renderTokens(r.tokens);
    }
    const keyHtml = r.key && r.key.length ? renderTokens(r.key) : '•';
    const typeTag = r.type && r.type !== 'Text' ? `<span class="sv-dict-type">${escapeHtml(r.type)}</span>` : '';
    return `<div class="sv-dict-row"><div class="sv-dict-key">${keyHtml}${typeTag}</div><div class="sv-detail-val">${valHtml}</div></div>`;
  }).join('')}</div>`;
}

function renderDetails(details) {
  if (!Array.isArray(details) || !details.length) return '';
  return details.map((d) => {
    let body = '';
    if (d.kind === 'dict') body = renderDictRows(d.rows);
    else if (d.kind === 'tokens') body = renderTokens(d.tokens);
    else body = escapeHtml(d.value);
    return `<div class="sv-detail-row"><div class="sv-detail-label">${escapeHtml(d.label)}</div><div class="sv-detail-val">${body}</div></div>`;
  }).join('');
}

function collectSearchText(node) {
  const parts = [];
  if (node.kind === 'action') {
    parts.push(node.title, node.shortId, node.id, node.appName || '', node.customOutputName || '', node.commentText || '', node.badge || '');
    for (const t of node.summary || []) {
      parts.push(t.t === 'var' ? `${t.label} ${(t.aggs || []).join(' ')}` : (t.v || ''));
    }
    for (const d of node.details || []) {
      parts.push(d.label || '', d.value || '');
      if (d.tokens) {
        for (const t of d.tokens) parts.push(t.t === 'var' ? t.label : (t.v || ''));
      }
      if (d.rows) {
        for (const r of d.rows) {
          for (const t of r.key || []) parts.push(t.t === 'var' ? t.label : (t.v || ''));
          for (const t of r.tokens || []) parts.push(t.t === 'var' ? t.label : (t.v || ''));
        }
      }
    }
  }
  return parts.join(' ').toLowerCase();
}

function plural(n, word) {
  if (n === 1) return `${n} ${word}`;
  const suffix = /(?:ch|sh|s|x|z)$/.test(word) ? 'es' : 's';
  return `${n} ${word}${suffix}`;
}

export class IosShortcutViewer extends HTMLElement {
  static get observedAttributes() {
    return ['src', 'title', 'theme', 'collapsed', 'max-height', 'dropzone'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._ast = null;
    this._viewMode = 'visual'; // 'visual' | 'json'
    this._showDetails = false;
    this._searchQuery = '';
    this._allCollapsed = false;
    this._infoOpen = false;
    this._error = null;
    this._loading = false;
    this._branchCounter = 0;
  }

  connectedCallback() {
    this._allCollapsed = this.hasAttribute('collapsed');
    if (!this.hasAttribute('theme')) {
      this.setAttribute('theme', 'auto');
    }
    const inlineJson = this.querySelector('script[type="application/json"]');
    if (inlineJson && inlineJson.textContent.trim()) {
      try {
        const data = JSON.parse(inlineJson.textContent);
        this.setData(data);
        return;
      } catch (err) {
        this._error = `Invalid embedded JSON: ${err.message}`;
        this._render();
        return;
      }
    }
    const src = this.getAttribute('src');
    if (src) {
      this._loadFromUrl(src);
    } else {
      this._render();
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (oldVal === newVal || !this.isConnected) return;
    if (name === 'src' && newVal) {
      this._loadFromUrl(newVal);
    } else if (name === 'title' && this._ast) {
      this._ast.meta.name = newVal;
      this._render();
    } else if (name === 'collapsed') {
      this._allCollapsed = this.hasAttribute('collapsed');
      this._applyCollapseAll(this._allCollapsed);
    } else if (name === 'max-height') {
      this._syncMaxHeight();
    }
  }

  /** Load an already-built AST or raw shortcut plist JSON object. */
  setData(data, nameOverride) {
    this._error = null;
    this._loading = false;
    if (data && Array.isArray(data.tree) && data.meta) {
      this._ast = data;
      if (nameOverride || this.getAttribute('title')) {
        this._ast.meta.name = nameOverride || this.getAttribute('title');
      }
    } else {
      const wrapped = data && data.shortcut ? data : { shortcut: data, format: 'json', signed: false };
      this._ast = buildShortcutAst(wrapped, {
        name: nameOverride || this.getAttribute('title') || wrapped.meta?.name || 'Shortcut',
      });
    }
    this._viewMode = 'visual';
    this._searchQuery = '';
    this._allCollapsed = this.hasAttribute('collapsed');
    this._render();
  }

  /** Parse and display a File/Blob/ArrayBuffer/Uint8Array directly. */
  async loadFile(fileOrBytes, nameOverride) {
    this._error = null;
    this._loading = true;
    this._render();
    try {
      let bytes;
      let guessedName = nameOverride || this.getAttribute('title') || '';
      if (fileOrBytes instanceof Uint8Array) {
        bytes = fileOrBytes;
      } else if (fileOrBytes instanceof ArrayBuffer) {
        bytes = new Uint8Array(fileOrBytes);
      } else if (fileOrBytes && typeof fileOrBytes.arrayBuffer === 'function') {
        bytes = new Uint8Array(await fileOrBytes.arrayBuffer());
        if (!guessedName && fileOrBytes.name) {
          guessedName = fileOrBytes.name.replace(/\.(shortcut|wflow|plist|json)$/i, '');
        }
      } else {
        throw new Error('Unsupported input passed to loadFile()');
      }
      const parsed = await parseShortcutBytes(bytes);
      this._ast = buildShortcutAst(parsed, { name: guessedName || 'Untitled Shortcut' });
      this._viewMode = 'visual';
      this._searchQuery = '';
      this._loading = false;
      this._allCollapsed = this.hasAttribute('collapsed');
      this._render();
    } catch (err) {
      this._loading = false;
      this._error = err?.message || String(err);
      this._render();
    }
  }

  async _loadFromUrl(url) {
    this._error = null;
    this._loading = true;
    this._render();
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
      const buf = await res.arrayBuffer();
      const base = url.split('?')[0].split('/').pop() || 'Shortcut';
      const decodedName = decodeURIComponent(base).replace(/\.(shortcut|wflow|plist|json)$/i, '');
      await this.loadFile(buf, this.getAttribute('title') || decodedName);
    } catch (err) {
      this._loading = false;
      this._error = err?.message || String(err);
      this._render();
    }
  }

  _syncMaxHeight() {
    const body = this.shadowRoot.querySelector('.sv-body, .sv-json-wrap');
    if (!body) return;
    const mh = this.getAttribute('max-height');
    body.style.maxHeight = mh || '';
  }

  _renderNode(node) {
    if (node.kind === 'action') {
      const cat = CATEGORIES[node.category] || CATEGORIES.scripting;
      const isComment = node.shortId === 'comment';
      const hasDetails = Array.isArray(node.details) && node.details.length > 0;
      const searchText = collectSearchText(node);
      const uuidAttr = node.uuid ? `data-uuid="${escapeHtml(node.uuid)}"` : '';
      const detailsOpen = this._showDetails && hasDetails;

      return `
        <div class="sv-action ${isComment ? 'sv-comment' : ''}" data-step="${node.step}" ${uuidAttr} data-search="${escapeHtml(searchText)}">
          <div class="sv-action-row">
            <span class="sv-cat-icon" style="background:${escapeHtml(cat.bg)}" title="${escapeHtml(cat.label)}">${svg(node.icon || 'layers', 13)}</span>
            <div class="sv-action-main">
              ${isComment
                ? `<div class="sv-comment-text">${escapeHtml(node.commentText || '')}</div>`
                : `
                  <div class="sv-action-head">
                    <span class="sv-action-title">${escapeHtml(node.title)}</span>
                    ${node.appName ? `<span class="sv-badge">${escapeHtml(node.appName)}</span>` : ''}
                    ${node.badge ? `<span class="sv-badge">${escapeHtml(node.badge)}</span>` : ''}
                    ${node.summary?.length ? `<span class="sv-summary">${renderTokens(node.summary)}</span>` : ''}
                    ${node.customOutputName ? `<span class="sv-output-badge">→ ${escapeHtml(node.customOutputName)}</span>` : ''}
                    ${node.importQuestion ? `<span class="sv-import-badge" title="Import Question">? ${escapeHtml(node.importQuestion)}</span>` : ''}
                  </div>
                  ${hasDetails ? `
                    <button type="button" class="sv-detail-toggle" data-toggle-detail aria-expanded="${detailsOpen ? 'true' : 'false'}">
                      ${detailsOpen ? 'Hide details' : `Show details (${node.details.length})`}
                    </button>
                    <div class="sv-details ${detailsOpen ? '' : 'hidden'}">${renderDetails(node.details)}</div>
                  ` : ''}
                `
              }
            </div>
            <span class="sv-step">#${node.step}</span>
          </div>
        </div>
      `;
    }

    if (node.kind === 'block') {
      const endLabel = node.blockKind === 'if'
        ? 'End If'
        : node.blockKind === 'menu'
          ? 'End Menu'
          : 'End Repeat';
      const menuHeader = node.blockKind === 'menu'
        ? `<div class="sv-menu-header">
             <span class="sv-cat-icon" style="background:${CATEGORIES.control.bg}">${svg('menu', 13)}</span>
             <span class="sv-branch-label">Menu</span>
             <span class="sv-branch-cond">${renderTokens(node.headerTokens)}</span>
             <span class="sv-step">#${node.step}</span>
           </div>`
        : '';

      const branchesHtml = node.branches.map((br, idx) => {
        const branchId = `br-${++this._branchCounter}`;
        const collapsed = this._allCollapsed;
        const isFirst = idx === 0 && node.blockKind !== 'menu';
        const isMenuOpt = node.blockKind === 'menu';
        const headClass = [
          'sv-branch-head',
          br.isElse ? 'sv-branch-else' : '',
          isMenuOpt ? 'sv-menu-option-head' : '',
        ].filter(Boolean).join(' ');
        const condHtml = isFirst ? renderTokens(node.headerTokens) : '';
        const summaryParts = [plural(br.actionCount, 'action')];
        if (br.nestedBranchCount > 0) summaryParts.push(`${br.nestedBranchCount} nested`);
        const foldText = summaryParts.join(' · ');
        const searchStr = (br.label + ' ' + (isFirst
          ? (node.headerTokens || []).map((t) => (t.t === 'var' ? `${t.label} ${(t.aggs || []).join(' ')}` : (t.v || ''))).join(' ')
          : '')).toLowerCase();

        const childrenHtml = br.children.length
          ? br.children.map((ch) => this._renderNode(ch)).join('')
          : '<div class="sv-empty-branch">No actions</div>';

        return `
          <div class="sv-branch ${collapsed ? 'collapsed' : ''}" data-branch-id="${branchId}">
            <div role="button" tabindex="0" class="${headClass}" aria-expanded="${collapsed ? 'false' : 'true'}" data-toggle-branch data-search="${escapeHtml(searchStr)}">
              <span class="sv-chevron">${svg('chevron', 14)}</span>
              <span class="sv-branch-label">${escapeHtml(br.label)}</span>
              ${condHtml ? `<span class="sv-branch-cond">${condHtml}</span>` : '<span class="sv-branch-cond"></span>'}
              <span class="sv-fold-pill">${escapeHtml(foldText)}</span>
              <span class="sv-step">#${br.step}</span>
            </div>
            <div class="sv-branch-body">
              <button type="button" class="sv-rail" title="Collapse branch" aria-label="Collapse branch" data-rail-collapse></button>
              <div class="sv-branch-children">${childrenHtml}</div>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="sv-block sv-block-${escapeHtml(node.blockKind)}" data-block-step="${node.step}">
          ${menuHeader}
          ${branchesHtml}
          <div class="sv-block-end">
            <span>${endLabel}</span>
            ${node.endStep ? `<span class="sv-step">#${node.endStep}</span>` : ''}
          </div>
        </div>
      `;
    }

    return '';
  }

  _render() {
    this._branchCounter = 0;
    const theme = this.getAttribute('theme') || 'auto';
    const isDarkActive = theme === 'dark'
      || (theme === 'auto' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    const maxHeight = this.getAttribute('max-height') || '';

    let contentHtml = '';
    if (this._loading) {
      contentHtml = `<div class="sv-loading">Parsing shortcut…</div>`;
    } else if (this._error) {
      contentHtml = `
        <div class="sv-error"><strong>Could not load shortcut:</strong> ${escapeHtml(this._error)}</div>
        ${this.hasAttribute('dropzone') ? this._dropzoneHtml() : ''}
      `;
    } else if (!this._ast) {
      contentHtml = this._dropzoneHtml();
    } else {
      const m = this._ast.meta;
      const surfaceChips = m.workflowTypes.map((t) => `<span class="sv-chip">${escapeHtml(t)}</span>`).join('');
      const signedChip = m.signed
        ? `<span class="sv-chip sv-chip-signed" title="${escapeHtml(m.checksumVerified ? 'AEA1 container verified with SHA-256' : 'Signed AEA1 container')}">${svg('shield', 11)} Signed</span>`
        : '';
      const inputChip = m.inputCount > 0
        ? `<button type="button" class="sv-chip sv-chip-btn" data-toggle-inputs aria-expanded="${this._infoOpen ? 'true' : 'false'}">${m.inputCount} input ${m.inputCount === 1 ? 'type' : 'types'}</button>`
        : '';
      const iqChip = m.importQuestionsCount > 0
        ? `<span class="sv-chip">${plural(m.importQuestionsCount, 'import question')}</span>`
        : '';

      const bodyHtml = this._viewMode === 'json'
        ? `<div class="sv-json-wrap" style="${maxHeight ? `max-height:${escapeHtml(maxHeight)}` : ''}">
             <button type="button" class="sv-btn sv-copy-btn" data-copy-json>${svg('copy', 12)} <span>Copy JSON</span></button>
             <pre class="sv-json-pre">${escapeHtml(JSON.stringify(this._ast.raw || this._ast, null, 2))}</pre>
           </div>`
        : `<div class="sv-body" style="${maxHeight ? `max-height:${escapeHtml(maxHeight)}` : ''}">
             <div class="sv-node-list">${this._ast.tree.map((n) => this._renderNode(n)).join('')}</div>
           </div>`;

      contentHtml = `
        <header class="sv-header">
          <div class="sv-app-icon" style="background:${escapeHtml(m.iconColor)}">${svg('shortcut', 22)}</div>
          <div class="sv-title-group">
            <div class="sv-title-row">
              <h2 class="sv-title">${escapeHtml(m.name)}</h2>
            </div>
            <div class="sv-meta">
              <span class="sv-chip">${plural(m.totalActions, 'action')}</span>
              ${m.totalBranches > 0 ? `<span class="sv-chip">${plural(m.totalBranches, 'branch')}</span>` : ''}
              ${surfaceChips}
              ${inputChip}
              ${iqChip}
              ${signedChip}
            </div>
          </div>
          ${this.hasAttribute('dropzone') ? `
            <button type="button" class="sv-btn" data-open-file title="Open another .shortcut file">
              ${svg('upload', 13)}<span class="sv-btn-label">Open</span>
            </button>
          ` : ''}
        </header>
        ${m.inputCount > 0 ? `
          <div class="sv-info-panel ${this._infoOpen ? 'open' : ''}">
            <strong style="color:var(--sv-fg);margin-right:4px;">Accepts:</strong>
            ${m.inputTypes.map((t) => `<span class="sv-chip">${escapeHtml(t)}</span>`).join('')}
          </div>
        ` : ''}
        <div class="sv-toolbar">
          <div class="sv-search-wrap">
            <span class="sv-search-icon">${svg('search', 13)}</span>
            <input type="search" class="sv-search" placeholder="Search actions, variables, text…" value="${escapeHtml(this._searchQuery)}" aria-label="Search shortcut actions" />
            <span class="sv-search-count"></span>
            <button type="button" class="sv-search-clear" title="Clear search" aria-label="Clear search">${svg('x', 12)}</button>
          </div>
          <div class="sv-controls">
            ${this._viewMode === 'visual' ? `
              <button type="button" class="sv-btn" data-collapse-all title="${this._allCollapsed ? 'Expand all branches' : 'Collapse all branches'}">
                ${svg(this._allCollapsed ? 'unfold' : 'fold', 13)}<span class="sv-btn-label">${this._allCollapsed ? 'Expand all' : 'Collapse all'}</span>
              </button>
              <button type="button" class="sv-btn ${this._showDetails ? 'active' : ''}" data-toggle-all-details title="Toggle parameter details">
                ${svg('list', 13)}<span class="sv-btn-label">Details</span>
              </button>
            ` : ''}
            <button type="button" class="sv-btn ${this._viewMode === 'json' ? 'active' : ''}" data-toggle-json title="Toggle raw JSON view">
              ${svg('code', 13)}<span class="sv-btn-label">JSON</span>
            </button>
            <button type="button" class="sv-btn" data-toggle-theme title="Switch light/dark theme" aria-label="Switch theme">
              ${svg(isDarkActive ? 'sun' : 'moon', 13)}
            </button>
          </div>
        </div>
        ${bodyHtml}
        <div class="sv-footer-note">
          <span>${m.clientVersion ? `Shortcuts client v${escapeHtml(m.clientVersion)}` : 'iOS Shortcut'} · ${escapeHtml(m.format.toUpperCase())}</span>
          <span>Click any branch header or guide rail to fold · Click blue variable pills to jump</span>
        </div>
      `;
    }

    this.shadowRoot.innerHTML = `
      <style>${STYLES}</style>
      <div class="sv-shell">
        <input type="file" class="sv-file-input" accept=".shortcut,.wflow,.plist,.json,application/octet-stream" />
        ${contentHtml}
      </div>
    `;

    this._bindEvents();
    if (this._searchQuery) this._applySearch(this._searchQuery);
  }

  _dropzoneHtml() {
    return `
      <div class="sv-dropzone" data-dropzone tabindex="0" role="button" aria-label="Drop or select an iOS shortcut file">
        ${svg('upload', 26)}
        <strong>Drop a .shortcut file here</strong>
        <span>Supports signed iOS 15+ .shortcut, unsigned .wflow / .plist, or JSON — decoded locally in your browser</span>
      </div>
    `;
  }

  _bindEvents() {
    const sr = this.shadowRoot;
    const fileInput = sr.querySelector('.sv-file-input');

    // Dropzone / Open button
    const openBtns = sr.querySelectorAll('[data-open-file], [data-dropzone]');
    openBtns.forEach((el) => {
      el.addEventListener('click', () => fileInput?.click());
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInput?.click();
        }
      });
    });

    const dz = sr.querySelector('[data-dropzone]');
    if (dz) {
      dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file) this.loadFile(file);
      });
    }

    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (file) this.loadFile(file);
        fileInput.value = '';
      });
    }

    // Input types panel
    const inputBtn = sr.querySelector('[data-toggle-inputs]');
    if (inputBtn) {
      inputBtn.addEventListener('click', () => {
        this._infoOpen = !this._infoOpen;
        inputBtn.setAttribute('aria-expanded', String(this._infoOpen));
        sr.querySelector('.sv-info-panel')?.classList.toggle('open', this._infoOpen);
      });
    }

    // Branch fold/unfold
    sr.querySelectorAll('[data-toggle-branch]').forEach((btn) => {
      const toggle = () => {
        const branch = btn.closest('.sv-branch');
        if (!branch) return;
        const willCollapse = !branch.classList.contains('collapsed');
        branch.classList.toggle('collapsed', willCollapse);
        btn.setAttribute('aria-expanded', String(!willCollapse));
      };
      btn.addEventListener('click', (e) => {
        if (e.target.closest?.('button.sv-var')) return;
        toggle();
      });
      btn.addEventListener('keydown', (e) => {
        if (e.target !== btn) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });
    });

    // Clicking guide rail folds branch
    sr.querySelectorAll('[data-rail-collapse]').forEach((rail) => {
      rail.addEventListener('click', () => {
        const branch = rail.closest('.sv-branch');
        if (!branch) return;
        branch.classList.add('collapsed');
        branch.querySelector(':scope > [data-toggle-branch]')?.setAttribute('aria-expanded', 'false');
      });
    });

    // Action detail drawers
    sr.querySelectorAll('[data-toggle-detail]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const details = btn.nextElementSibling;
        if (!details) return;
        const isHidden = details.classList.toggle('hidden');
        btn.setAttribute('aria-expanded', String(!isHidden));
        const count = details.querySelectorAll('.sv-detail-row').length;
        btn.textContent = isHidden ? `Show details (${count})` : 'Hide details';
      });
    });

    // Magic Variable jump links
    sr.querySelectorAll('[data-jump-uuid]').forEach((pill) => {
      pill.addEventListener('click', (e) => {
        e.stopPropagation();
        const uuid = pill.getAttribute('data-jump-uuid');
        this._jumpToUuid(uuid);
      });
    });

    // Collapse / Expand All
    const collapseBtn = sr.querySelector('[data-collapse-all]');
    if (collapseBtn) {
      collapseBtn.addEventListener('click', () => {
        this._allCollapsed = !this._allCollapsed;
        this._applyCollapseAll(this._allCollapsed);
        collapseBtn.innerHTML = `${svg(this._allCollapsed ? 'unfold' : 'fold', 13)}<span class="sv-btn-label">${this._allCollapsed ? 'Expand all' : 'Collapse all'}</span>`;
        collapseBtn.title = this._allCollapsed ? 'Expand all branches' : 'Collapse all branches';
      });
    }

    // All details toggle
    const detBtn = sr.querySelector('[data-toggle-all-details]');
    if (detBtn) {
      detBtn.addEventListener('click', () => {
        this._showDetails = !this._showDetails;
        detBtn.classList.toggle('active', this._showDetails);
        sr.querySelectorAll('[data-toggle-detail]').forEach((btn) => {
          const details = btn.nextElementSibling;
          if (!details) return;
          details.classList.toggle('hidden', !this._showDetails);
          btn.setAttribute('aria-expanded', String(this._showDetails));
          const count = details.querySelectorAll('.sv-detail-row').length;
          btn.textContent = this._showDetails ? 'Hide details' : `Show details (${count})`;
        });
      });
    }

    // JSON toggle
    const jsonBtn = sr.querySelector('[data-toggle-json]');
    if (jsonBtn) {
      jsonBtn.addEventListener('click', () => {
        this._viewMode = this._viewMode === 'json' ? 'visual' : 'json';
        this._render();
      });
    }

    // Copy JSON
    const copyBtn = sr.querySelector('[data-copy-json]');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const text = JSON.stringify(this._ast?.raw || this._ast || {}, null, 2);
        try {
          await navigator.clipboard.writeText(text);
          const span = copyBtn.querySelector('span');
          if (span) {
            span.textContent = 'Copied!';
            setTimeout(() => { span.textContent = 'Copy JSON'; }, 1400);
          }
        } catch {
          // ignore
        }
      });
    }

    // Theme toggle
    const themeBtn = sr.querySelector('[data-toggle-theme]');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        const cur = this.getAttribute('theme') || 'auto';
        const sysDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
        const currentlyDark = cur === 'dark' || (cur === 'auto' && sysDark);
        this.setAttribute('theme', currentlyDark ? 'light' : 'dark');
        themeBtn.innerHTML = svg(currentlyDark ? 'moon' : 'sun', 13);
      });
    }

    // Search
    const search = sr.querySelector('.sv-search');
    const clearBtn = sr.querySelector('.sv-search-clear');
    if (search) {
      search.addEventListener('input', () => {
        this._searchQuery = search.value;
        this._applySearch(search.value);
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        this._searchQuery = '';
        if (search) { search.value = ''; search.focus(); }
        this._applySearch('');
      });
    }
  }

  _applyCollapseAll(collapse) {
    this.shadowRoot.querySelectorAll('.sv-branch').forEach((br) => {
      br.classList.toggle('collapsed', collapse);
      br.querySelector(':scope > [data-toggle-branch]')?.setAttribute('aria-expanded', String(!collapse));
    });
  }

  _jumpToUuid(uuid) {
    if (!uuid) return;
    const target = this.shadowRoot.querySelector(`[data-uuid="${CSS.escape(uuid)}"]`);
    if (!target) return;
    // Expand any collapsed ancestor branches
    let el = target.parentElement;
    while (el) {
      if (el.classList?.contains('sv-branch') && el.classList.contains('collapsed')) {
        el.classList.remove('collapsed');
        el.querySelector(':scope > [data-toggle-branch]')?.setAttribute('aria-expanded', 'true');
      }
      el = el.parentElement;
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('sv-pulse');
    void target.offsetWidth;
    target.classList.add('sv-pulse');
    setTimeout(() => target.classList.remove('sv-pulse'), 1800);
  }

  _applySearch(rawQuery) {
    const q = (rawQuery || '').trim().toLowerCase();
    const sr = this.shadowRoot;
    const countEl = sr.querySelector('.sv-search-count');
    const clearEl = sr.querySelector('.sv-search-clear');
    if (clearEl) clearEl.classList.toggle('visible', q.length > 0);

    const actions = sr.querySelectorAll('.sv-action');
    const branchHeads = sr.querySelectorAll('[data-toggle-branch]');
    const blocks = sr.querySelectorAll('.sv-block');

    if (!q) {
      actions.forEach((a) => a.classList.remove('sv-dimmed', 'sv-match'));
      branchHeads.forEach((h) => h.classList.remove('sv-match'));
      blocks.forEach((b) => b.classList.remove('sv-dimmed'));
      if (countEl) countEl.textContent = '';
      return;
    }

    let matches = 0;
    const matchingBranches = new Set();

    actions.forEach((a) => {
      const hay = a.getAttribute('data-search') || '';
      const hit = hay.includes(q);
      a.classList.toggle('sv-match', hit);
      a.classList.toggle('sv-dimmed', !hit);
      if (hit) {
        matches++;
        let p = a.parentElement;
        while (p) {
          if (p.classList?.contains('sv-branch')) matchingBranches.add(p);
          p = p.parentElement;
        }
      }
    });

    branchHeads.forEach((h) => {
      const hay = h.getAttribute('data-search') || '';
      const hit = hay.includes(q);
      h.classList.toggle('sv-match', hit);
      if (hit) {
        matches++;
        let p = h.closest('.sv-branch');
        while (p) {
          matchingBranches.add(p);
          p = p.parentElement?.closest?.('.sv-branch') || null;
        }
      }
    });

    // Expand branches containing matches
    matchingBranches.forEach((br) => {
      br.classList.remove('collapsed');
      br.querySelector(':scope > [data-toggle-branch]')?.setAttribute('aria-expanded', 'true');
    });

    blocks.forEach((b) => {
      const hasHit = b.querySelector('.sv-match') !== null;
      b.classList.toggle('sv-dimmed', !hasHit);
    });

    if (countEl) countEl.textContent = matches > 0 ? `${matches}` : '0';
  }
}

export function registerShortcutViewer(tagName = 'ios-shortcut-viewer') {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, IosShortcutViewer);
  }
}
