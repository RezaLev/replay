import { useEffect, useLayoutEffect, type MouseEvent, type RefObject } from 'react';

const GAP = 4;
const EDGE = 8;

/**
 * For onMouseDown. Safari does not focus a button that is clicked: focus would leave the field and close the popup
 * before the click arrives. Focusing the pressed button ourselves makes every browser behave the same.
 */
export function focusPressed(e: MouseEvent) {
  e.preventDefault();
  (e.target as Element).closest('button')?.focus({ preventScroll: true });
}

/**
 * Places an open popup next to its trigger, below it or above when there is more room. The popup is a manual popover
 * (top layer), so a scrolling dialog does not clip it. It must be a child of the same dialog, or it would be inert.
 */
export function useFloating(open: boolean, trigger: RefObject<HTMLElement | null>, popup: RefObject<HTMLElement | null>, close: () => void, maxHeight: number) {
  useLayoutEffect(() => {
    const at = trigger.current;
    const pop = popup.current;
    if (!open || !at || !pop) return;
    pop.showPopover?.(); // older browsers show it as a normal fixed element
    const place = (e?: Event) => {
      if (e && e.target instanceof Node && pop.contains(e.target)) return; // scrolling the popup itself
      const r = at.getBoundingClientRect();
      pop.style.minWidth = `${r.width}px`;
      pop.style.maxHeight = `${maxHeight}px`;
      const height = pop.offsetHeight;
      const below = window.innerHeight - r.bottom - GAP - EDGE;
      const above = r.top - GAP - EDGE;
      const up = height > below && above > below;
      const room = Math.min(maxHeight, Math.max(120, up ? above : below));
      pop.style.maxHeight = `${room}px`;
      pop.style.top = `${up ? r.top - GAP - Math.min(height, room) : r.bottom + GAP}px`;
      pop.style.left = `${Math.max(EDGE, Math.min(r.left, window.innerWidth - pop.offsetWidth - EDGE))}px`;
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!trigger.current?.contains(target) && !popup.current?.contains(target)) close();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);
}
