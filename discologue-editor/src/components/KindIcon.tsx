import { type Component, For, Show } from "solid-js";
import { ArrowRightFromLine, ArrowRightToLine, Dices, Layers, ListOrdered, MessageSquare, Repeat, Split, Zap } from "@lucide/solid";
import type { Kind } from "~/domain/schema";

const ICONS: Record<Kind, Component<{ class?: string }>> = {
  passage: MessageSquare, options: ListOrdered, check: Dices, branch: Split, sequence: Repeat, effect: Zap, stack: Layers, portal: ArrowRightToLine, exit: ArrowRightFromLine,
};
const KINDS = Object.keys(ICONS) as Kind[];

/** Tells the kinds of Nodes apart at a glance. */
export const KindIcon = (props: { kind: Kind; class?: string }) => (
  <For each={KINDS}>{(kind) => { const Icon = ICONS[kind]; return <Show when={props.kind === kind}><Icon class={props.class} /></Show>; }}</For>
);
