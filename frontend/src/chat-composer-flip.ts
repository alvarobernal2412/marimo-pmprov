// Where the chat composer lives and how it moves there, without DOM so that it is tested with `npm test`. In an empty conversation the
// composer is the first thing of the "Ask the agent for help" card; once a message is sent it returns to the bottom of the drawer. The move
// is a FLIP: the element is moved, then shown where it was with a translate that transitions to nothing (transform only: no layout work).

export const FLIP_MS = 240;
export const FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)"; // ease-out
export const LEAVE_MS = 160; // the card fades this long before it goes

export type ComposerPlace = "card" | "dock";

// The composer is in the card only in an empty conversation, and never for a reviewer (who has no card).
export function composerPlace(chatEmpty: boolean, reviewer: boolean): ComposerPlace {
  return chatEmpty && !reviewer ? "card" : "dock";
}

export interface Point {
  left: number;
  top: number;
  width?: number;
  height?: number;
}

// The translate that puts an element that is now at `after` back where it was at `before`; null when there is nothing to animate (it did
// not move by half a pixel, or one of the two places was not on screen: a hidden drawer measures as an empty box).
export function flipDelta(before: Point, after: Point): { dx: number; dy: number } | null {
  const offscreen = (p: Point): boolean => p.width === 0 && p.height === 0;
  if (offscreen(before) || offscreen(after)) return null;
  const dx = before.left - after.left;
  const dy = before.top - after.top;
  return Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 ? null : { dx, dy };
}

export const flipTransform = (d: { dx: number; dy: number }): string => `translate(${Math.round(d.dx * 10) / 10}px, ${Math.round(d.dy * 10) / 10}px)`;

// Play the move: the element starts at the inverse translate and transitions to none. The inverted place is committed (a forced layout read), then the next frame starts the transition. A new move cancels the one running. Returns nothing; the style is cleared when it ends.
const running = new WeakMap<HTMLElement, () => void>();

// Stop a move that is running, leaving the element where it is now (the drawer is being taken down)
export function cancelFlip(el: HTMLElement): void {
  running.get(el)?.();
}

export function playFlip(el: HTMLElement, delta: { dx: number; dy: number }): void {
  running.get(el)?.();
  el.style.transition = "none";
  el.style.transform = flipTransform(delta);
  el.style.willChange = "transform";
  void el.offsetWidth; // the inverted place is committed before the transition starts
  function clear(): void {
    running.delete(el);
    el.removeEventListener("transitionend", onEnd);
    clearTimeout(timer);
    el.style.transition = "";
    el.style.transform = "";
    el.style.willChange = "";
  }
  const onEnd = (event: Event): void => {
    if (event.target === el) clear();
  };
  const timer = setTimeout(clear, FLIP_MS + 80); // transitionend does not fire when the element is hidden meanwhile
  running.set(el, clear);
  el.addEventListener("transitionend", onEnd);
  requestAnimationFrame(() => {
    if (running.get(el) !== clear) return;
    el.style.transition = `transform ${FLIP_MS}ms ${FLIP_EASING}`;
    el.style.transform = "none";
  });
}
