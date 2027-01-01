import type { Position } from "../domain/schema";
import type { LinkSource } from "../domain/checks";
import { NODE_WIDTH } from "../domain/layout";
import type { Action } from "../input/actions";
import type { Performed } from "../input/input";
import {
  type Rect, type Size, type View, around, centre, centreOn, fit, freeSpot, overlaps, reveal, toWorld, zoomTo,
} from "./view";

/** A Passage on the canvas, or the start. The height is known once it has been drawn. */
export type Card = {
  id: string;
  position: Position;
  height?: number;
  /** As wide as a Passage when it's missing. */
  width?: number;
  /** When links can only leave from it. */
  takesNoLinks?: boolean;
};

/** What a card would be put into if it's let go now, and how far from the top of it. */
export type Onto = { cardId: string; y: number };

/** Where a link comes from. */
export type LinkEnd = LinkSource & { cardId: string };

export type CanvasState = {
  view: View;
  /** Whether the view should glide to where it is now, and not jump. */
  smooth: boolean;
  selection: ReadonlyArray<string>;
  /** On a touch screen, whether tapping Passages adds them to the selection. */
  picking: boolean;
  /** The link that's selected. */
  line?: LinkEnd;
  drag?:
    | { kind: "view" }
    /** Where the Passages are shown until they're let go. */
    | { kind: "cards"; positions: ReadonlyMap<string, Position>; onto?: Onto }
    | { kind: "box"; box: Rect }
    | { kind: "link"; end: LinkEnd; to: Position; target?: string };
};

export type CanvasHandlers = {
  changed: (state: CanvasState) => void;
  /** Someone picked out one Passage, to work on it. */
  opened: (cardId: string) => void;
  moved: (positions: ReadonlyMap<string, Position>) => void;
  /** Whether a card can be put into another. Without this, none can. */
  fits?: (cardId: string, ontoId: string) => boolean;
  putInto?: (cardId: string, onto: Onto) => void;
  linked: (end: LinkEnd, targetId: string) => void;
  /** Someone let go of a link over nothing. Without this, that only cancels it. */
  droppedLink?: (end: LinkEnd, position: Position) => void;
  /** Someone wants a new Passage right here. */
  wanted: (position: Position) => void;
};

/** What the canvas does itself. The rest is up to the page. */
type CanvasAction = Extract<
  Action,
  | "moveView" | "scrollView" | "scrollZoom" | "pinchView" | "zoomIn" | "zoomOut" | "fitView" | "focusCard"
  | "selectCard" | "toggleCard" | "pickCards" | "selectLine" | "clearSelection" | "selectBox" | "addSelectBox"
  | "moveCards" | "drawLink" | "createHere"
>;

/** For Passages that haven't been drawn yet. */
const USUAL_HEIGHT = 260;
/** How far a link has to be pulled before it can lead back to its own Passage, which the dot touches. */
const OWN_CARD_DISTANCE = 32;
/** Between a new Passage and the ones around it. */
const GAP = 40;
const ZOOM_STEP = 1.25;
const START: CanvasState = { view: { x: 56, y: 120, zoom: 0.56 }, smooth: false, selection: [], picking: false };

type Drag =
  | { kind: "view"; at: Position }
  | { kind: "cards"; at: Position; grabbed: Position; from: Map<string, Position> }
  | { kind: "box"; at: Position; grabbed: Position; before: ReadonlyArray<string>; keep: ReadonlyArray<string> }
  | { kind: "link"; at: Position; from: Position; end: LinkEnd };

/**
 * What a person sees of the canvas and does on it: the view, the selection, and whatever they're
 * dragging. Drawing it, and changing the Conversation, is up to others.
 */
export function createCanvas(on: CanvasHandlers) {
  let state = START;
  let cards: ReadonlyArray<Card> = [];
  let screen: Size = { width: 0, height: 0 };
  let mayEdit = false;
  let drag: Drag | undefined;
  /** Whether the person still has to be shown where everything is. */
  let arriving = true;

  const set = (change: Partial<CanvasState>) => {
    state = { ...state, ...change };
    on.changed(state);
  };

  const known = (id: string) => cards.some((card) => card.id === id);
  const rectOf = (card: Card): Rect => ({ ...card.position, width: card.width ?? NODE_WIDTH, height: card.height ?? USUAL_HEIGHT });
  const world = (at: Position) => toWorld(state.view, at);

  /** What a link would lead to. */
  const targetAt = (at: Position): string | undefined => {
    const point = { ...world(at), width: 0, height: 0 };
    const hits = cards.filter((card) => !card.takesNoLinks && overlaps(rectOf(card), point));
    // Selected ones are drawn on top, and otherwise later ones are.
    return (hits.findLast((card) => state.selection.includes(card.id)) ?? hits.at(-1))?.id;
  };

  /** What a single card that's dragged would be put into. */
  const ontoAt = (at: Position, dragged: ReadonlyMap<string, Position>): Onto | undefined => {
    const [cardId] = dragged.keys();
    if (!on.fits || dragged.size !== 1) return undefined;
    const point = { ...world(at), width: 0, height: 0 };
    const card = cards.findLast((each) => each.id !== cardId && overlaps(rectOf(each), point));
    return card && on.fits(cardId, card.id) ? { cardId: card.id, y: point.y - card.position.y } : undefined;
  };

  // ---- View ----

  /** Whatever is being dragged stays under the pointer. */
  const setView = (view: View, smooth = false) => set({ view, smooth, ...follow(view) });
  const middle = (): Position => ({ x: screen.width / 2, y: screen.height / 2 });
  const zoomBy = (factor: number, at: Position) => setView(zoomTo(state.view, state.view.zoom * factor, at));
  const moveBy = (by: Position) => setView({ ...state.view, x: state.view.x + by.x, y: state.view.y + by.y });

  const hasSize = () => screen.width > 0 && screen.height > 0;
  const fitAll = () => {
    if (cards.length > 0 && hasSize()) setView(fit(screen, around(cards.map(rectOf))));
  };
  const arrive = () => {
    // Until they have been drawn, nobody knows how much room they take.
    if (!arriving || cards.length === 0 || !hasSize() || cards.some((card) => card.height === undefined)) return;
    arriving = false;
    fitAll();
  };

  // ---- Dragging ----

  /** What a drag looks like, seen from here. */
  const follow = (view: View): Pick<CanvasState, "drag" | "selection" | "line"> => {
    const { selection, line } = state;
    if (!drag) return { drag: undefined, selection, line };
    const at = toWorld(view, drag.at);
    switch (drag.kind) {
      case "view":
        return { drag: { kind: "view" }, selection, line };
      case "cards": {
        const by = { x: at.x - drag.grabbed.x, y: at.y - drag.grabbed.y };
        const positions = new Map([...drag.from].map(([id, from]) =>
          [id, { x: Math.round(from.x + by.x), y: Math.round(from.y + by.y) }]));
        return { drag: { kind: "cards", positions, onto: ontoAt(drag.at, drag.from) }, selection, line };
      }
      case "box": {
        const { grabbed, keep } = drag;
        const box = {
          x: Math.min(at.x, grabbed.x), y: Math.min(at.y, grabbed.y),
          width: Math.abs(at.x - grabbed.x), height: Math.abs(at.y - grabbed.y),
        };
        const inside = cards.filter((card) => overlaps(rectOf(card), box)).map((card) => card.id);
        return { drag: { kind: "box", box }, selection: [...new Set([...keep, ...inside])], line: undefined };
      }
      case "link": {
        const { end, from } = drag;
        const card = targetAt(drag.at);
        const isSlip = card === end.cardId && Math.hypot(drag.at.x - from.x, drag.at.y - from.y) < OWN_CARD_DISTANCE;
        return { drag: { kind: "link", end, to: at, target: isSlip ? undefined : card }, selection, line };
      }
    }
  };

  const drop = () => {
    const shown = state.drag;
    const isSlip = drag?.kind === "link" && Math.hypot(drag.at.x - drag.from.x, drag.at.y - drag.from.y) < OWN_CARD_DISTANCE;
    drag = undefined;
    set({ drag: undefined });
    if (shown?.kind === "cards" && shown.onto) on.putInto?.([...shown.positions.keys()][0], shown.onto);
    else if (shown?.kind === "cards") on.moved(shown.positions);
    if (shown?.kind === "link" && shown.target) on.linked(shown.end, shown.target);
    else if (shown?.kind === "link" && !isSlip) on.droppedLink?.(shown.end, shown.to);
  };

  /** Everything goes back to how it was, except the view. */
  const putBack = () => {
    const selection = drag?.kind === "box" ? drag.before : state.selection;
    drag = undefined;
    set({ drag: undefined, selection });
  };

  const dragging = (begin: (moment: Performed) => Drag) => (moment: Performed) => {
    if (moment.phase === "start") {
      drag = begin(moment);
      return;
    }
    if (!drag) return;
    if (moment.phase === "cancel") return putBack();
    if (drag.kind === "view") {
      const { at } = drag;
      drag.at = moment.at;
      moveBy({ x: moment.at.x - at.x, y: moment.at.y - at.y });
    } else {
      drag.at = moment.at;
      set(follow(state.view));
    }
    if (moment.phase === "end") drop();
  };

  const dragView = (moment: Performed): Drag => ({ kind: "view", at: moment.from });
  const dragBox = (keep: () => ReadonlyArray<string>) => (moment: Performed): Drag =>
    ({ kind: "box", at: moment.at, grabbed: world(moment.from), before: state.selection, keep: keep() });

  // ---- Selecting ----

  const select = (selection: ReadonlyArray<string>, line?: CanvasState["line"]) =>
    set({ selection, line, picking: state.picking && selection.length > 0 });

  const toggle = (id: string) =>
    select(state.selection.includes(id) ? state.selection.filter((each) => each !== id) : [...state.selection, id]);

  /** Runs with the Passage that an action is about, if there is one. */
  const withCard = (act: (id: string, moment: Performed) => void) => (moment: Performed) => {
    const { cardId } = moment.on;
    if (cardId !== undefined && known(cardId)) act(cardId, moment);
  };

  const open = (id: string, line?: CanvasState["line"]) => {
    select([id], line);
    on.opened(id);
  };

  const actions: Record<CanvasAction, (moment: Performed) => void> = {
    moveView: dragging(dragView),
    scrollView: ({ by }) => moveBy({ x: -by.x, y: -by.y }),
    // A notch of a mouse wheel is about 100. Trackpads send many small steps instead. Scrolling
    // sideways, which Shift does too, zooms as well.
    scrollZoom: ({ by, at }) => zoomBy(Math.exp(-Math.max(-100, Math.min(100, by.y || by.x)) * 0.0009), at),
    pinchView: ({ phase, at, by, scale }) => {
      if (phase !== "move") return;
      const { view } = state;
      const moved = { ...view, x: view.x + by.x, y: view.y + by.y };
      setView(zoomTo(moved, moved.zoom * scale, at));
    },
    zoomIn: () => zoomBy(ZOOM_STEP, middle()),
    zoomOut: () => zoomBy(1 / ZOOM_STEP, middle()),
    fitView: fitAll,
    focusCard: withCard((id) => {
      const rect = rectOf(cards.find((card) => card.id === id)!);
      setView(centreOn(screen, centre(rect), Math.min(1.5, (screen.height * 0.82) / rect.height, (screen.width * 0.92) / rect.width)), true);
    }),

    selectCard: withCard((id) => (state.picking ? toggle(id) : open(id))),
    toggleCard: withCard(toggle),
    pickCards: withCard((id) => {
      if (state.picking) return toggle(id);
      set({ picking: true });
      select(state.selection.length > 1 ? [...new Set([...state.selection, id])] : [id]);
    }),
    // A Passage's own success is a dot too, which has no Response Option and no failure.
    selectLine: withCard((cardId, { on: { on, optionId, failure = false } }) =>
      open(cardId, (on === "line" || on === "dot") ? { cardId, optionId, failure } : undefined)),
    clearSelection: () => select([]),
    selectBox: dragging(dragBox(() => [])),
    addSelectBox: dragging(dragBox(() => state.selection)),

    // Those who can only look around move the view, so that a Passage is never in the way.
    moveCards: dragging((moment) => {
      const { cardId } = moment.on;
      if (!mayEdit || cardId === undefined || !known(cardId)) return dragView(moment);
      if (!state.selection.includes(cardId)) select([cardId]);
      const from = new Map(cards.filter((card) => state.selection.includes(card.id)).map((card) => [card.id, card.position]));
      return { kind: "cards", at: moment.at, grabbed: world(moment.from), from };
    }),
    drawLink: dragging((moment) => {
      const { on, cardId, optionId, failure = false } = moment.on;
      if (!mayEdit || on !== "dot" || cardId === undefined) return dragView(moment);
      return { kind: "link", at: moment.at, from: moment.from, end: { cardId, optionId, failure } };
    }),
    createHere: ({ at }) => {
      if (!mayEdit) return;
      const point = world(at);
      on.wanted({ x: Math.round(point.x - NODE_WIDTH / 2), y: Math.round(point.y - 60) });
    },
  };

  return {
    actions,
    state: () => state,

    /** What there is to show now. Others may have moved or deleted some of it, also mid-drag. */
    show: (next: ReadonlyArray<Card>) => {
      cards = next;
      const lost = drag?.kind === "cards" ? [...drag.from.keys()].filter((id) => !known(id)) : [];
      if (drag?.kind === "cards") {
        for (const id of lost) drag.from.delete(id);
        if (drag.from.size === 0) drag = undefined;
      } else if (drag?.kind === "link" && !known(drag.end.cardId)) {
        drag = undefined;
      }
      // A single one stays selected, so that the page can say who deleted it.
      const gone = state.selection.length > 1 && !state.selection.every(known);
      if (gone) state = { ...state, selection: state.selection.filter(known) };
      // What a box touches or a link would lead to may be different now.
      const affected = lost.length > 0 || state.drag?.kind === "box" || state.drag?.kind === "link";
      if (gone || affected) set(follow(state.view));
      arrive();
    },
    resize: (size: Size) => {
      screen = size;
      arrive();
    },
    setMayEdit: (may: boolean) => {
      mayEdit = may;
      if (!may && (drag?.kind === "cards" || drag?.kind === "link")) putBack();
    },
    select: (id: string | null) => select(id === null ? [] : [id]),
    selectAll: (ids: ReadonlyArray<string>) => select([...ids]),
    /** Glides just far enough to show a Passage. */
    reveal: (id: string) => {
      const card = cards.find((each) => each.id === id);
      if (card && hasSize()) setView(reveal(state.view, screen, rectOf(card)), true);
    },
    /** How tall a Passage is drawn. */
    heightOf: (id: string): number => cards.find((card) => card.id === id)?.height ?? USUAL_HEIGHT,
    /** A free place for a new Passage, near the middle of the view. Moves the view if it's outside. */
    makeRoom: (): Position => {
      const point = hasSize() ? world(middle()) : { x: 0, y: 0 };
      const wanted = {
        x: Math.round(point.x - NODE_WIDTH / 2), y: Math.round(point.y - USUAL_HEIGHT / 2), width: NODE_WIDTH, height: USUAL_HEIGHT,
      };
      const spot = freeSpot(cards.map(rectOf), wanted, GAP);
      if (hasSize()) setView(reveal(state.view, screen, { ...wanted, ...spot }), true);
      return spot;
    },
    zoomTo: (zoom: number) => {
      if (Number.isFinite(zoom)) setView(zoomTo(state.view, zoom, middle()));
    },
    /** For another Conversation. */
    reset: () => {
      drag = undefined;
      cards = [];
      arriving = true;
      set({ ...START, drag: undefined, line: undefined });
    },
  };
}

export type Canvas = ReturnType<typeof createCanvas>;
