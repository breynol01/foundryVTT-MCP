/** Every item of this type the current user can see, with its data: the Items tab first, then the compendiums. */
export async function allItems(type) {
  const found = game.items.filter((i) => i.type === type && i.visible);
  const packs = [...game.packs].filter((p) => p.documentName === "Item" && p.visible && [...p.index].some((e) => e.type === type));
  for (const documents of await Promise.all(packs.map((p) => p.getDocuments({ type })))) found.push(...documents);
  return found;
}
