import { Cancel01Icon, ZoomInIcon, ZoomOutIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useAtom } from "jotai/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { imageLightboxAtom } from "../atoms";

/** Full-screen lightbox for an image preview (e.g. composer attachments). */
export function ImageLightbox() {
  const [lightbox, setLightbox] = useAtom(imageLightboxAtom);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback(() => setLightbox(null), [setLightbox]);

  useEffect(() => {
    if (!lightbox) return;
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [lightbox]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox, close]);

  useEffect(() => {
    const element = hostRef.current;
    if (!element || !lightbox) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      setScale((value) => Math.min(4, Math.max(0.25, value - event.deltaY * 0.001)));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [lightbox]);

  if (!lightbox) return null;

  return (
    <>
      <button
        type="button"
        aria-label="Close image"
        className="fixed inset-0 z-100 cursor-zoom-out bg-black/80"
        onClick={close}
      />
      <div className="pointer-events-none fixed inset-0 z-101 flex items-center justify-center">
        <div className="pointer-events-auto relative flex max-h-[92vh] max-w-[92vw] flex-col overflow-hidden rounded-lg bg-neutral-900">
          <div className="absolute left-2 top-2 z-10 flex gap-1 rounded-md bg-black/50 p-0.5">
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-white/70 hover:bg-white/10 hover:text-white"
              aria-label="Zoom in"
              onClick={() => setScale((value) => Math.min(4, value + 0.25))}
            >
              <HugeiconsIcon icon={ZoomInIcon} strokeWidth={2} />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-white/70 hover:bg-white/10 hover:text-white"
              aria-label="Zoom out"
              onClick={() => setScale((value) => Math.max(0.25, value - 0.25))}
            >
              <HugeiconsIcon icon={ZoomOutIcon} strokeWidth={2} />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-white/70 hover:bg-rose-500/20 hover:text-rose-200"
              aria-label="Close image"
              onClick={close}
            >
              <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} />
            </Button>
          </div>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: drag-to-pan is supplementary to the zoom controls. */}
          <div
            ref={hostRef}
            className="flex min-h-0 flex-1 cursor-grab items-center justify-center overflow-hidden active:cursor-grabbing"
            onMouseDown={(event) => {
              dragRef.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
            }}
            onMouseMove={(event) => {
              if (!dragRef.current) return;
              setOffset({
                x: dragRef.current.ox + (event.clientX - dragRef.current.x),
                y: dragRef.current.oy + (event.clientY - dragRef.current.y),
              });
            }}
            onMouseUp={() => {
              dragRef.current = null;
            }}
            onMouseLeave={() => {
              dragRef.current = null;
            }}
          >
            <img
              src={lightbox.url}
              alt={lightbox.name}
              draggable={false}
              className="max-h-[88vh] max-w-[90vw] select-none object-contain"
              style={{
                transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
                transformOrigin: "center center",
              }}
            />
          </div>
          <div className="shrink-0 truncate bg-black/60 px-3 py-1.5 text-center text-xs text-white/80">
            {lightbox.name}
          </div>
        </div>
      </div>
    </>
  );
}
