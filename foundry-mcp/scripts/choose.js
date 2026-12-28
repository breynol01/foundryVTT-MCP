/**
 * One dialog for every "choose from the compendiums" question: a radio list where each entry opens to
 * show its rules text. Resolves to the chosen uuid, the action of an extra button, or null if closed.
 */
export async function chooseFrom({ title, intro, choices, ok = "Choose", buttons = [], classes = [] }) {
  const root = document.createElement("div");
  root.className = "foundry-mcp-choices";
  root.style.cssText = "max-height: 60vh; overflow-y: auto;";
  if (intro) root.append(Object.assign(document.createElement("p"), { textContent: intro }));
  const first = choices.find((c) => !c.locked);
  for (const choice of choices) {
    const row = document.createElement("div");
    row.style.cssText = `margin: 0.35rem 0;${choice.locked ? " opacity: 0.6;" : ""}`;
    const label = document.createElement("label");
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "choice" });
    radio.setAttribute("value", choice.uuid);
    radio.toggleAttribute("disabled", !!choice.locked);
    radio.toggleAttribute("checked", choice === first);
    const name = Object.assign(document.createElement("strong"), { textContent: choice.label });
    label.append(radio, " ", name);
    const meta = [choice.meta, choice.locked].filter(Boolean).join(" · ");
    if (meta) label.append(Object.assign(document.createElement("small"), { textContent: ` ${meta}` }));
    row.append(label);
    if (choice.html) {
      const details = document.createElement("details");
      const body = document.createElement("div");
      body.innerHTML = choice.html;
      details.append(Object.assign(document.createElement("summary"), { textContent: "What it does" }), body);
      row.append(details);
    }
    root.append(row);
  }
  const confirm = { action: "choose", label: ok, default: true, callback: (_event, button) => button.form.querySelector('[name="choice"]:checked')?.value ?? null };
  return foundry.applications.api.DialogV2.wait({
    window: { title, resizable: true },
    position: { width: 560 },
    classes: ["wod5e", "dialog", ...classes],
    content: root.outerHTML,
    buttons: [...(first ? [confirm] : []), ...buttons],
    rejectClose: false
  });
}
