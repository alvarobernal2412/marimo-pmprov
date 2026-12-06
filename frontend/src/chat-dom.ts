// DOM helpers of the chat drawer and of the parts it wires in (chat-framing-view.ts, chat-plan.ts): elements from createElement, 16 px line
// icons, a growing text area, and light Markdown as elements. Every piece of text goes in through textContent or text nodes, never as markup.
import { parseMarkdown, type Inline } from "./chat-items";

const SVG_NS = "http://www.w3.org/2000/svg";

export function div(className: string, tag = "div"): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

export function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

// A 16 px line icon from SVG path data (or a filled square for Stop)
export function icon(paths: string[], size = 16, filled = false): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", filled ? "currentColor" : "none");
  svg.setAttribute("stroke", filled ? "none" : "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

export const ICONS = {
  send: ["M8 13V3", "M3.5 7.5 8 3l4.5 4.5"],
  stop: ["M4.5 3.5h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z"],
  chevronRight: ["M6 4l4 4-4 4"],
  chevronDown: ["M4.5 6.5 8 10l3.5-3.5"],
  close: ["M4 4l8 8", "M12 4l-8 8"],
  pencil: ["M10.5 3.5l2 2L6 12l-3 1 1-3 6.5-6.5z"],
  trash: ["M3 4.5h10", "M6.5 4.5V3h3v1.5", "M4.5 4.5l.5 8h6l.5-8"],
  chat: ["M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11a1.5 1.5 0 0 1-1-1.5z"],
  lock: ["M4 7.5h8v6H4z", "M5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5"],
  lockOpen: ["M4 7.5h8v6H4z", "M5.5 7.5V5a2.5 2.5 0 0 1 4.8-1"],
  plus: ["M8 3.5v9", "M3.5 8h9"],
  paperclip: ["M12.5 7.5 7.8 12.2a3 3 0 0 1-4.3-4.2l5-5a2 2 0 0 1 2.8 2.8l-5 5a1 1 0 0 1-1.4-1.4L10 5.5"],
  check: ["M3.5 8.5 6.5 11.5 12.5 5"],
  sparkle: ["M8 2.5 9.2 6.8 13.5 8 9.2 9.2 8 13.5 6.8 9.2 2.5 8 6.8 6.8z"],
};

export function iconButton(name: keyof typeof ICONS, label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "icon-btn";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.appendChild(icon(ICONS[name]));
  b.addEventListener("click", onClick);
  return b;
}

// A text area that grows with its text up to `maxPx`
export function autoGrow(field: HTMLTextAreaElement, maxPx: number): void {
  field.style.height = "auto";
  const wanted = field.scrollHeight;
  field.style.height = `${Math.min(wanted, maxPx)}px`;
  field.style.overflowY = wanted > maxPx ? "auto" : "hidden";
}

function inlineNodes(inlines: Inline[]): Node[] {
  return inlines.map((part) => {
    if (part.kind === "text") return document.createTextNode(part.text);
    const node = document.createElement(part.kind === "bold" ? "strong" : part.kind === "italic" ? "em" : "code");
    if (part.kind === "code") node.className = "inline";
    node.textContent = part.text;
    return node;
  });
}

function codeBlock(lang: string, text: string): HTMLElement {
  const block = div("codeblock");
  const head = div("code-head");
  const name = div("", "span");
  name.textContent = lang;
  const copy = button("Copy", "copy", () => {
    const done = (label: string): void => {
      copy.textContent = label;
      setTimeout(() => (copy.textContent = "Copy"), 1500);
    };
    if (!navigator.clipboard) done("Copy failed"); // plain http on a remote host has no clipboard
    else navigator.clipboard.writeText(text).then(() => done("Copied"), () => done("Copy failed"));
  });
  copy.setAttribute("aria-label", "Copy the code");
  head.append(name, copy);
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  code.textContent = text;
  pre.appendChild(code);
  block.append(head, pre);
  return block;
}

// Light Markdown as elements (the tree is chat-items.parseMarkdown); every piece of text goes in through textContent
export function renderMarkdown(into: HTMLElement, text: string): void {
  for (const block of parseMarkdown(text)) {
    if (block.kind === "code") {
      into.appendChild(codeBlock(block.lang, block.text));
    } else if (block.kind === "list") {
      const list = document.createElement(block.ordered ? "ol" : "ul");
      for (const inlines of block.items) {
        const li = document.createElement("li");
        li.append(...inlineNodes(inlines));
        list.appendChild(li);
      }
      into.appendChild(list);
    } else {
      const p = document.createElement("p");
      if (block.kind === "heading") p.className = "h";
      p.append(...inlineNodes(block.inlines));
      into.appendChild(p);
    }
  }
}

