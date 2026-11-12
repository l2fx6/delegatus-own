"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** A press held for half a second (or the browser's own long press, which arrives as contextmenu) opens a row's menu; the click it ends in does nothing else. */
export function LongPress({ onLong, children, project }: { onLong: () => void; children: ReactNode; project: string }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const fire = () => { if (fired.current) return; fired.current = true; clear(); onLong(); };
  useEffect(() => clear, []);
  return (
    <div
      data-mobile2-longpress={project}
      className="select-none [-webkit-touch-callout:none]"
      onPointerDown={(event) => { fired.current = false; start.current = { x: event.clientX, y: event.clientY }; clear(); timer.current = setTimeout(fire, 500); }}
      onPointerMove={(event) => { if (start.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 8) clear(); }}
      onPointerUp={clear}
      onPointerCancel={clear}
      onContextMenu={(event) => { event.preventDefault(); fire(); }}
    >
      {children}
    </div>
  );
}
