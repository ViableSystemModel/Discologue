import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { findMisfits, type Misfit, type SharedDefinitions, withShared } from "~/domain/releases";
import { createEditorRuntime } from "~/domain/runtime";
import type { ConversationGraph } from "~/domain/schema";
import { report } from "~/errors/errors";
import type { MyTeamRelease } from "~/spacetime_bindings/types";
import type { useWorkspace } from "./workspace";

/** Checks Team Releases against what their Game's Conversations share now, for as long as they're shown. */
export function createReleaseChecks(
  workspace: ReturnType<typeof useWorkspace>,
  gameId: Accessor<bigint>,
  releases: Accessor<ReadonlyArray<MyTeamRelease>>,
) {
  const runtime = createEditorRuntime();
  onCleanup(() => void runtime.dispose());

  const [shared, setShared] = createSignal<SharedDefinitions>();
  const currentGame = createMemo(gameId);
  createEffect(currentGame, (id) => {
    setShared(undefined);
    return workspace.watchShared(id, setShared);
  });

  /** What was released, by `conversationCopyId`. Null when it couldn't be read. */
  const [contents, setContents] = createSignal<ReadonlyMap<bigint, ConversationGraph | null>>(new Map());
  const [failed, setFailed] = createSignal(false);
  const asked = new Set<bigint>();
  createEffect(() => [workspace.ready(), releases()] as const, ([ready, releases]) => {
    const ids = [...new Set(releases.flatMap(({ conversations }) => conversations.map((each) => each.conversationCopyId)))]
      .filter((id) => !asked.has(id));
    if (!ready || ids.length === 0) return;
    for (const id of ids) asked.add(id);
    workspace.readReleased(ids).then((found) => {
      setContents((known) => new Map([...known, ...ids.map((id) => [id, found.get(id) ?? null] as const)]));
      setFailed(false);
    }, (error) => {
      report(error);
      // Again after the next change or reconnect.
      for (const id of ids) asked.delete(id);
      setFailed(true);
    });
  });

  /** Finds problems in a Conversation. Undefined until what it shares with others has arrived. */
  const problemsIn = createMemo(() => {
    const definitions = shared();
    return definitions && ((graph: ConversationGraph) => runtime.validateGraph(withShared(graph, definitions)));
  });
  /** What's wrong with each now. Releases have many in common. */
  const found = createMemo(() => {
    const find = problemsIn();
    return find && new Map([...contents()].map(([id, graph]) => [id, graph ? find(graph) : []]));
  });
  /** Undefined until they're looked for. */
  const misfitsOf = (release: MyTeamRelease): Misfit[] | undefined => {
    const [diagnostics, definitions] = [found(), shared()];
    if (!diagnostics || !definitions || release.conversations.some((each) => !diagnostics.has(each.conversationCopyId))) return;
    return findMisfits(
      release.conversations.map((each) => ({ conversation: each.name, diagnostics: diagnostics.get(each.conversationCopyId)! })),
      definitions,
      Number(release.madeAt.microsSinceUnixEpoch) / 1000,
    );
  };

  return {
    problemsIn,
    misfitsOf,
    /** Some couldn't be checked. */
    failed,
    checking: () => !failed() && releases().some((release) => misfitsOf(release) === undefined),
  };
}
