import type { Position } from "../domain/schema";

/** What part of the canvas is on screen: where its origin is, in pixels, and how large it's shown. */
export type View = { x: number; y: number; zoom: number };
export type Size = { width: number; height: number };
export type Rect = Position & Size;

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 2;

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

export const toWorld = (view: View, at: Position): Position => ({
  x: (at.x - view.x) / view.zoom,
  y: (at.y - view.y) / view.zoom,
});

/** Zooms while whatever is at this point of the screen stays there. */
export function zoomTo(view: View, zoom: number, at: Position): View {
  const next = clampZoom(zoom);
  const world = toWorld(view, at);
  return { zoom: next, x: at.x - world.x * next, y: at.y - world.y * next };
}

export const centre = (rect: Rect): Position => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

export function centreOn(screen: Size, point: Position, zoom: number): View {
  const next = clampZoom(zoom);
  return { zoom: next, x: screen.width / 2 - point.x * next, y: screen.height / 2 - point.y * next };
}

/** The smallest rectangle around all of these. */
export function around(rects: ReadonlyArray<Rect>): Rect {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
  };
}

/** Shows all of a rectangle with some room around it, without enlarging it. */
export function fit(screen: Size, rect: Rect): View {
  const room = (length: number) => length - 2 * Math.min(56, length * 0.06);
  const zoom = Math.min(1, room(screen.width) / rect.width, room(screen.height) / rect.height);
  return centreOn(screen, centre(rect), zoom);
}

/** Moves the view no more than it takes to show a rectangle. */
export function reveal(view: View, screen: Size, rect: Rect): View {
  const shift = (start: number, length: number, size: number) => {
    const margin = 16;
    if (start < margin || length + 2 * margin > size) return margin - start;
    return Math.min(0, size - margin - (start + length));
  };
  return {
    zoom: view.zoom,
    x: view.x + shift(view.x + rect.x * view.zoom, rect.width * view.zoom, screen.width),
    y: view.y + shift(view.y + rect.y * view.zoom, rect.height * view.zoom, screen.height),
  };
}

export const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Where something of this size fits, as near as possible to where it's wanted. */
export function freeSpot(taken: ReadonlyArray<Rect>, wanted: Rect, gap: number): Position {
  // The nearest free spot is either the wanted one, or touches what's in the way.
  const xs = [wanted.x, ...taken.flatMap((rect) => [rect.x - wanted.width - gap, rect.x + rect.width + gap])];
  const ys = [wanted.y, ...taken.flatMap((rect) => [rect.y - wanted.height - gap, rect.y + rect.height + gap])];
  const near = (a: Position) => Math.hypot(a.x - wanted.x, a.y - wanted.y);
  let best: Position | undefined;
  for (const x of xs) {
    for (const y of ys) {
      const spot = { x, y };
      if (best && near(spot) >= near(best)) continue;
      const withGap = { x: x - gap, y: y - gap, width: wanted.width + 2 * gap, height: wanted.height + 2 * gap };
      if (!taken.some((rect) => overlaps(rect, withGap))) best = spot;
    }
  }
  return best ?? wanted;
}

/** The line of a link, and its middle. It leaves to the right and arrives from the left. */
export function linkCurve(start: Position, end: Position): { path: string; mid: Position } {
  const dx = end.x - start.x;
  // Loops back when the target is behind the source or close to it.
  const bend = dx >= 40
    ? Math.max(76, Math.min(220, dx * 0.48))
    : Math.max(120, Math.min(260, Math.hypot(dx, end.y - start.y) * 0.55));
  const [c1, c2] = [start.x + bend, end.x - bend];
  return {
    path: `M ${start.x} ${start.y} C ${c1} ${start.y}, ${c2} ${end.y}, ${end.x} ${end.y}`,
    // Of a cubic Bézier curve, at t = 0.5.
    mid: { x: 0.125 * (start.x + end.x) + 0.375 * (c1 + c2), y: (start.y + end.y) / 2 },
  };
}

/**
 * The line of a link that leads back to its own Passage, around the top of it. Each further one of
 * the same Passage, by `lane`, goes around the others.
 */
export function linkLoop(start: Position, end: Position, top: number, lane: number): { path: string; mid: Position } {
  const [right, left, above] = [start.x + 48 + lane * 16, end.x - 32 - lane * 16, top - 24 - lane * 16];
  const r = 24;
  return {
    path: `M ${start.x} ${start.y} H ${right - r} Q ${right} ${start.y}, ${right} ${start.y - r}` +
      ` V ${above + r} Q ${right} ${above}, ${right - r} ${above} H ${left + r} Q ${left} ${above}, ${left} ${above + r}` +
      ` V ${end.y - r} Q ${left} ${end.y}, ${left + r} ${end.y} H ${end.x}`,
    mid: { x: (left + right) / 2, y: above },
  };
}
