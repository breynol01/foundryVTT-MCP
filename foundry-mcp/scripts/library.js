/** Every item of this type the current user can see, with its data: the Items tab first, then the compendiums. */
export async function allItems(type) {
  const found = game.items.filter((i) => i.type === type && i.visible);
  const packs = [...game.packs].filter((p) => p.documentName === "Item" && p.visible && [...p.index].some((e) => e.type === type));
  for (const documents of await Promise.all(packs.map((p) => p.getDocuments({ type })))) found.push(...documents);
  return found;
}

/** Rules text as this user may read it: players do not get Foundry's secret blocks unless they were revealed. */
export function readable(html) {
  if (!html || game.user?.isGM || !html.includes("secret")) return html ?? "";
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const block of template.content.querySelectorAll("section.secret:not(.revealed)")) block.remove();
  return template.innerHTML;
}

/** What a hover card shows of a long entry: everything above its first divider. */
export const summary = (html) => (html ?? "").split(/<hr[^>]*>/i)[0];
