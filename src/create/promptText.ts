/** Chromium may keep the first line inline and put later lines in separate divs. */
export function promptText(node: Node): string {
  if (node.nodeName === "#text") return node.textContent ?? "";
  const reference = (node as HTMLElement).dataset?.referenceId;
  if (reference) return `[[ref:${reference}]]`;
  if (node.nodeName === "BR") return "\n";

  const lines: string[] = [];
  const inline: Node[] = [];
  function flushLine() {
    if (!inline.length) return;
    // An editable empty line ends in a browser-inserted caret placeholder.
    if (inline[inline.length - 1].nodeName === "BR") inline.pop();
    lines.push(inline.map(promptText).join(""));
    inline.length = 0;
  }
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeName === "DIV" || child.nodeName === "P") {
      flushLine();
      lines.push(promptText(child));
    } else if (child.nodeName !== "#text" || child.textContent) inline.push(child);
  }
  flushLine();
  return lines.join("\n");
}
