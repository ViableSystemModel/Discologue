import type { Where } from "./bindings";

/**
 * Everything a person can do in the editor with a key, click or gesture. What triggers each one is
 * up to the bindings, so nothing else should look at keys, buttons or fingers.
 *
 * `takes` is the kind of input it needs: a single press, something held and moved, a scroll, or two
 * fingers. `button` is for actions that also have a button on the screen, and `on` for those that
 * can only be done in one place. `keysOnly` is for what's done while the mouse or finger is busy, and
 * `repeats` for what goes on while a key is held down.
 */
export const ACTIONS = {
  undo: { label: "Undo", takes: "press", button: true, repeats: true },
  redo: { label: "Redo", takes: "press", button: true, repeats: true },
  cancel: { label: "Cancel what's being dragged", takes: "press", keysOnly: true },

  moveView: { label: "Move the view", takes: "drag" },
  scrollView: { label: "Scroll the view", takes: "scroll" },
  scrollZoom: { label: "Zoom", takes: "scroll" },
  pinchView: { label: "Zoom and move the view", takes: "pinch" },
  zoomIn: { label: "Zoom in", takes: "press", button: true, repeats: true },
  zoomOut: { label: "Zoom out", takes: "press", button: true, repeats: true },
  fitView: { label: "Fit everything in view", takes: "press", button: true },
  focusCard: { label: "Zoom to a Node", takes: "press", on: "card" },

  selectCard: { label: "Select a Node", takes: "press", on: "card" },
  toggleCard: { label: "Add a Node to the selection, or take it out", takes: "press", on: "card" },
  pickCards: { label: "Start picking several Nodes", takes: "press", on: "card" },
  selectLine: { label: "Select a link", takes: "press", on: "line" },
  clearSelection: { label: "Select nothing", takes: "press", button: true },
  selectBox: { label: "Select what's in a box", takes: "drag" },
  addSelectBox: { label: "Add what's in a box to the selection", takes: "drag" },

  moveCards: { label: "Move Nodes, or put one into another", takes: "drag", on: "card" },
  drawLink: { label: "Draw a link, or add a Node at the end of it", takes: "drag", on: "dot" },
  createHere: { label: "Add a Node here", takes: "press", on: "background" },
  addNode: { label: "Add a Node", takes: "press", button: true },
  copySelected: { label: "Copy what’s selected", takes: "press", button: true },
  cutSelected: { label: "Cut what’s selected", takes: "press", button: true },
  pasteCopied: { label: "Paste what was copied", takes: "press", button: true },
  stackSelected: { label: "Stack what’s selected, or take a Stack apart", takes: "press", button: true },
  portalSelected: { label: "Turn what’s selected into portals, or portals back into links", takes: "press", button: true },
  deleteSelected: { label: "Delete what's selected", takes: "press", button: true },
  autoLayout: { label: "Arrange everything left to right", takes: "press", button: true },

  togglePlaytest: { label: "Open or leave the playtest", takes: "press", button: true },
  undoChoice: { label: "Take back the last choice in the playtest", takes: "press", button: true },
  continueConversation: { label: "Go on in the playtest, when there’s nothing to choose", takes: "press", button: true },
  playAgain: { label: "Play the Conversation again", takes: "press", button: true },
  restartPlaytest: { label: "Start a new playthrough", takes: "press", button: true },
} as const satisfies Record<string, ActionInfo>;

export type ActionInfo = { label: string; takes: Takes; button?: true; on?: Where; keysOnly?: true; repeats?: true };

export type Takes = "press" | "drag" | "scroll" | "pinch";
export type Action = keyof typeof ACTIONS;

export const infoOf = (action: Action): ActionInfo => ACTIONS[action];
