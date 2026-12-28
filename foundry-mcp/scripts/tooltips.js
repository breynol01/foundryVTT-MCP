/**
 * Rules keywords show what they mean on hover, wherever they appear: sheets, dialogs, chat and journals.
 * Definitions come from the world itself: journals flagged as a glossary, then every clan, predator type,
 * Resonance, feature, power and piece of gear in the compendiums and Items tab.
 * A term flagged labelOnly is also an ordinary word ("Turn", "Mask"): it is explained as a label, never inside a sentence.
 */
import { allItems, readable, summary } from "./library.js";

const FLAG = "foundry-mcp";
const ITEM_TYPES = ["clan", "predatorType", "resonance", "feature", "power", "weapon", "armor", "gear"];
/** Text the user edits, or that already explains itself. */
const SKIP = "input, textarea, select, button, script, style, prose-mirror, code-mirror, [contenteditable='true'], .window-header, a.content-link, [data-tooltip], [data-tooltip-html], .foundry-mcp-term";
/** The windows and messages worth annotating; everything else in Foundry is left alone. */
const WINDOWS = ".wod5e, .journal-sheet, .journal-entry-page";

let glossary = null;
let loading = null;

const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const card = (name, html, book, page) =>
  `<div style="max-width: 24rem; text-align: left;"><strong>${escapeHtml(name)}</strong>${html}${page ? `<small>${escapeHtml(`${book} p. ${page}`)}</small>` : ""}</div>`;

async function glossaryPages() {
  const journals = game.journal.filter((j) => j.visible && j.flags?.[FLAG]?.glossary);
  for (const pack of game.packs) {
    if (pack.documentName !== "JournalEntry" || !pack.visible) continue;
    const index = await pack.getIndex({ fields: [`flags.${FLAG}.glossary`] });
    if ([...index].some((e) => e.flags?.[FLAG]?.glossary)) journals.push(...(await pack.getDocuments()).filter((j) => j.flags?.[FLAG]?.glossary));
  }
  return journals.flatMap((j) => [...j.pages]).filter((p) => p.testUserPermission?.(game.user, "OBSERVER") ?? true);
}

/** Collects every keyword once. The glossary wins over an item of the same name. */
export async function loadTerms() {
  const terms = new Map();
  const inText = [];
  const add = (name, html, labelOnly) => {
    if (!name || terms.has(name)) return;
    terms.set(name, html);
    if (!labelOnly) inText.push(name);
  };
  for (const page of await glossaryPages()) {
    const { aliases = [], book, page: number, labelOnly } = page.flags?.[FLAG]?.term ?? {};
    const html = card(page.name, readable(page.text?.content), book, number);
    for (const name of [page.name, ...aliases]) add(name, html, labelOnly);
  }
  for (const type of ITEM_TYPES) {
    for (const { name, system, flags } of await allItems(type)) {
      const html = readable([summary(system.description), system.bane].filter(Boolean).join(""));
      if (html) add(name.trim(), card(name, html, system.source?.book, system.source?.page), flags?.[FLAG]?.labelOnly);
    }
  }
  // Longest first, so "Blood Potency" is never read as something shorter.
  const names = inText.sort((a, b) => b.length - a.length).map(escapeRegex);
  const pattern = names.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`, "gu") : null;
  return { terms, pattern };
}

export function refreshTerms() {
  glossary = null;
  const task = loadTerms().then((loaded) => {
    if (loading === task) glossary = loaded;
    return loaded;
  });
  loading = task;
  return task;
}

const explain = (element, html) => {
  // On its own: an empty data-tooltip beside it makes Foundry look for an aria-label and show nothing.
  element.dataset.tooltipHtml = html;
  // The browser's own title would appear on top of the tooltip.
  element.removeAttribute("title");
};

function annotate(root, { terms, pattern }) {
  if (!terms.size) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const parent = node.parentElement;
    if (!node.data.trim() || !parent || parent.closest(SKIP)) continue;
    const text = node.data.trim();
    const label = text.replace(/:$/, "");
    const onlyText = ![...parent.childNodes].some((n) => n !== node && n.nodeType === 3 && n.data.trim());
    const isLabel = terms.has(label) && onlyText;
    if (isLabel && parent.textContent.trim() === text) {
      explain(parent, terms.get(label));
      continue;
    }
    const found = isLabel ? [{ 0: label, index: node.data.indexOf(label) }] : pattern ? [...node.data.matchAll(pattern)] : [];
    if (!found.length) continue;
    // Clickable labels keep their exact structure: some handlers read the element that was clicked.
    if (parent.closest("[data-action], a, .rollable")) {
      explain(parent, terms.get(found[0][0]));
      continue;
    }
    const line = document.createElement("span");
    let from = 0;
    for (const match of found) {
      const word = document.createElement("span");
      word.className = "foundry-mcp-term";
      word.style.cssText = "text-decoration: underline dotted; text-underline-offset: 0.15em; cursor: help;";
      word.textContent = match[0];
      explain(word, terms.get(match[0]));
      line.append(node.data.slice(from, match.index), word);
      from = match.index + match[0].length;
    }
    line.append(node.data.slice(from));
    // One element per original piece of text, so rows laid out as flex boxes keep their shape.
    node.replaceWith(line);
  }
}

/** For checking a live world: how many keywords are known, and how many are explained on screen now. */
export const tooltipStatus = () => ({ keywords: glossary?.terms.size ?? 0, onScreen: document.querySelectorAll("[data-tooltip-html]").length });

/** Adds the tooltips under this element. Safe to run again after a re-render. */
export function addTooltips(root) {
  if (glossary) annotate(root, glossary);
  else if (loading) loading.then((loaded) => annotate(root, loaded)).catch(() => {});
}

export function onRenderWindow(app, element) {
  const root = element instanceof HTMLElement ? element : app.element;
  if (root?.matches?.(WINDOWS)) addTooltips(root);
}

/** Reloads the definitions when one changes. Items on characters do not define anything. */
export function onDefinitionChanged(document) {
  if (document.documentName === "Item" ? document.parent : !(document.parent ?? document).flags?.[FLAG]?.glossary) return;
  refreshSoon();
}

let timer = null;
function refreshSoon() {
  clearTimeout(timer);
  timer = setTimeout(() => refreshTerms().catch((error) => console.error("[foundry-mcp]", error)), 500);
}
