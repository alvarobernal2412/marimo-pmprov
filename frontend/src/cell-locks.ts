// Lock buttons on the notebook's cells (marimo edit mode): the analyst chooses which cells the agent may edit. One small button is
// attached to every `.marimo-cell[data-cell-id]`; a MutationObserver re-attaches them when marimo re-renders a cell (run all) and
// gives a cell that appears later its own. The buttons live in marimo's page, so they carry inline styles. A click only asks for a
// new set (`send`); the icon changes when the provider echoes the accepted set (`refresh`). The set logic is lock-set.ts (tested).
// Started and stopped by the chat drawer's owner, so there is never a second set of icons; stop removes everything it added.

export interface CellLockState {
  unlocked: readonly string[];
  busy: boolean;
}

export interface CellLocksOptions {
  state(): CellLockState;
  // the cell ids on the page now are passed so the caller can work out the set to ask for
  onToggle(id: string, pageIds: string[]): void;
  // how the cell is spoken of on its button ("cell 1", see lock-set.cellPhrase)
  label(id: string): string;
  // true when cell elements exist on the page, false when none was found within the wait
  onAvailability(available: boolean): void;
  waitMs?: number;
}

export interface CellLocks {
  refresh(): void;
  pageIds(): string[];
  stop(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ATTR = "data-pmprov-lock";
const SIZE_PX = 16;

function svgLock(unlocked: boolean): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const body = document.createElementNS(SVG_NS, "rect");
  body.setAttribute("x", "3");
  body.setAttribute("y", "7");
  body.setAttribute("width", "10");
  body.setAttribute("height", "7");
  body.setAttribute("rx", "1.5");
  const shackle = document.createElementNS(SVG_NS, "path");
  shackle.setAttribute("d", unlocked ? "M5 7V4.5a3 3 0 0 1 5.8-1" : "M5 7V4.5a3 3 0 0 1 6 0V7");
  svg.append(body, shackle);
  return svg;
}

function styleButton(button: HTMLButtonElement): void {
  Object.assign(button.style, {
    position: "absolute",
    top: "4px",
    left: "4px",
    zIndex: "2",
    width: `${SIZE_PX}px`,
    height: `${SIZE_PX}px`,
    padding: "0",
    margin: "0",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    border: "none",
    background: "transparent",
    color: "inherit",
    cursor: "pointer",
    lineHeight: "1",
  });
}

export function startCellLocks(options: CellLocksOptions): CellLocks {
  const waitMs = options.waitMs ?? 3000;
  const restyled = new Map<HTMLElement, string>(); // cells made `position: relative`, with their old inline position
  let stopped = false;
  let available: boolean | null = null;
  let scheduled = false;

  const cells = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".marimo-cell[data-cell-id]")];
  const pageIds = (): string[] => cells().map((c) => c.dataset.cellId ?? "").filter(Boolean);

  function paint(button: HTMLButtonElement, id: string): void {
    const { unlocked, busy } = options.state();
    const open = unlocked.includes(id);
    button.setAttribute("aria-pressed", String(open));
    button.setAttribute("aria-label", `Let the agent edit ${options.label(id)}`);
    button.title = busy
      ? "The agent is working; locks can change when it is idle"
      : open ? "Unlocked: the agent may edit this cell. Click to lock it." : "Locked: the agent cannot edit this cell. Click to unlock it.";
    button.disabled = busy;
    button.style.opacity = busy ? "0.3" : open ? "1" : "0.45";
    button.style.cursor = busy ? "default" : "pointer";
    const wanted = open ? "open" : "closed";
    if (button.dataset.state !== wanted) {
      button.dataset.state = wanted;
      button.textContent = "";
      button.appendChild(svgLock(open));
    }
  }

  function attach(cell: HTMLElement): void {
    const id = cell.dataset.cellId;
    if (!id) return;
    let button = cell.querySelector<HTMLButtonElement>(`:scope > button[${ATTR}]`);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.setAttribute(ATTR, id);
      styleButton(button);
      const own = button;
      // marimo listens for clicks on a cell (to focus it); the lock is not part of that
      for (const type of ["mousedown", "pointerdown", "dblclick"]) own.addEventListener(type, (e) => e.stopPropagation());
      own.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!own.disabled) options.onToggle(id, pageIds());
      });
      cell.appendChild(button);
    }
    if (getComputedStyle(cell).position === "static") {
      if (!restyled.has(cell)) restyled.set(cell, cell.style.position);
      cell.style.position = "relative";
    }
    paint(button, id);
  }

  function sync(): void {
    scheduled = false;
    if (stopped) return;
    const found = cells();
    found.forEach(attach);
    if (found.length > 0 && available !== true) {
      available = true;
      options.onAvailability(true);
    }
  }
  function schedule(): void {
    if (scheduled || stopped) return;
    scheduled = true;
    requestAnimationFrame(sync);
  }

  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  sync();
  // No cell element within the wait (app mode, or a marimo whose page differs): the drawer offers a checklist instead.
  const giveUp = setTimeout(() => {
    if (!stopped && available === null) {
      available = false;
      options.onAvailability(false);
    }
  }, waitMs);

  return {
    refresh: () => {
      for (const cell of cells()) attach(cell);
    },
    pageIds,
    stop() {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      clearTimeout(giveUp);
      document.querySelectorAll(`button[${ATTR}]`).forEach((b) => b.remove());
      for (const [cell, position] of restyled) cell.style.position = position;
      restyled.clear();
    },
  };
}
