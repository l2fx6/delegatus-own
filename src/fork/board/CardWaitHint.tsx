"use client";

import { useCallback, useEffect, useRef, useState, type FocusEvent, type PointerEvent, type RefObject } from "react";

import { TooltipBubble } from "@/components/TooltipBubble";

/** How long the pointer rests on a card before its hint opens. */
export const WAIT_HINT_DELAY_MS = 300;
const MIN_WIDTH = 240;

/*
 * The yellow card's one-line hint (docs/design/board-columns.md §4.3): the
 * shared portalled bubble, above or below the card and inside the window. It
 * opens after the pointer rests on the card and on the card's own keyboard
 * focus, and closes on leave, blur and any press (a press may start a drag).
 */
export function useWaitHint(text: string | null, id: string, ref: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => {
    if (!text) clear();
  }, [text, clear]);
  useEffect(() => clear, [clear]);
  const handlers = text ? {
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "mouse" || timer.current) return;
      timer.current = setTimeout(() => { timer.current = null; setOpen(true); }, WAIT_HINT_DELAY_MS);
    },
    onPointerLeave: () => { clear(); setOpen(false); },
    onPointerDownCapture: () => { clear(); setOpen(false); },
    onFocus: (event: FocusEvent<HTMLElement>) => { if (event.target === event.currentTarget) setOpen(true); },
    onBlur: (event: FocusEvent<HTMLElement>) => { if (event.target === event.currentTarget) setOpen(false); },
  } : {};
  const place = useCallback((bubble: HTMLElement) => {
    const card = ref.current;
    if (!card) return null;
    const anchor = card.getBoundingClientRect();
    const column = (card.closest(".column") ?? card).getBoundingClientRect();
    /* The bubble stays in its card's column, in the part of it the window shows; a column pushed mostly off-screen lends the bubble a readable width. */
    const min = Math.min(MIN_WIDTH, window.innerWidth - 16);
    const room = { left: Math.max(8, column.left), right: Math.min(window.innerWidth - 8, column.right) };
    if (room.right - room.left < min) { room.right = Math.min(window.innerWidth - 8, Math.max(room.right, room.left + min)); room.left = room.right - min; }
    const maxWidth = Math.min(room.right - room.left, column.width);
    bubble.style.maxWidth = `${maxWidth}px`;
    const size = bubble.getBoundingClientRect();
    const ink: DOMRect[] = [];
    const board = card.closest(".kb") ?? card;
    const walker = document.createTreeWalker(board, window.NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim() || node.parentElement?.closest(".sr-only")) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const clip = node.parentElement?.closest(".col-body")?.getBoundingClientRect();
      for (const box of range.getClientRects()) if (box.width > 1 && box.height > 1 && box.bottom > 0 && box.top < window.innerHeight
        && (!clip || box.top >= clip.top && box.bottom <= clip.bottom)) ink.push(box);
    }
    const xs = [anchor.left, anchor.right - size.width].map(x => Math.max(room.left, Math.min(x, room.right - size.width)));
    const ys = [anchor.top - size.height, anchor.bottom, ...ink.map(box => box.bottom + 1)]
      .filter(y => y >= 8 && y + size.height <= window.innerHeight - 8 && (y + size.height <= anchor.top || y >= anchor.bottom))
      .sort((a, b) => Math.min(Math.abs(a - anchor.bottom), Math.abs(a + size.height - anchor.top)) - Math.min(Math.abs(b - anchor.bottom), Math.abs(b + size.height - anchor.top)));
    for (const top of ys) for (const left of xs) {
      if (!ink.some(box => box.left < left + size.width && box.right > left && box.top < top + size.height && box.bottom > top)) return { left, top, maxWidth };
    }
    return null;
  }, [ref]);
  const describedBy = text ? id : undefined;
  const description = text ? <span id={id} className="sr-only" data-wait-hint-text="">{text}</span> : null;
  const bubble = text && open ? (
    <TooltipBubble anchorRef={ref} side="top" align="left" className="board-wait-hint" place={place}>
      <span data-wait-hint="">{text}</span>
    </TooltipBubble>
  ) : null;
  return { handlers, describedBy, description, bubble };
}
