import { For, Show } from "solid-js";
import type { MyTeam } from "~/spacetime_bindings/types";

const place = (team: MyTeam) => {
  if (team.role === undefined) return "Not a member";
  return { Owner: "Owner", Writer: "Write", Reader: "Read" }[team.role.tag];
};

/** Teams, linked to their pages where there's something to see. */
export function TeamList(props: { teams: MyTeam[]; gameName?: (team: MyTeam) => string | undefined; empty: string }) {
  return (
    <Show when={props.teams.length > 0} fallback={<p class="text-sm text-bone-400">{props.empty}</p>}>
      <ul class="flex flex-col gap-2">
        <For each={props.teams} keyed={(team) => team.teamId}>
          {(team) => (
            <li class="flex items-center justify-between gap-3 rounded-[2px] border border-bone-300/15 bg-ink-950/70 px-4 py-3">
              <div class="min-w-0">
                <Show
                  when={team().role !== undefined || team().canManage}
                  fallback={<p class="truncate font-serif text-lg text-bone-300">{team().name}</p>}
                >
                  <a
                    href={`/teams/${String(team().teamId)}`}
                    class="block truncate font-serif text-lg text-bone-100 transition hover:text-brass-400"
                  >
                    {team().name}
                  </a>
                </Show>
                <Show when={props.gameName?.(team())}>
                  {(name) => <p class="truncate font-mono text-xs text-bone-400">{name()}</p>}
                </Show>
              </div>
              <span
                class={`inline-flex shrink-0 items-center rounded-[2px] border px-2.5 py-0.5 font-mono text-xs ${
                  team().role === undefined
                    ? "border-bone-300/20 text-bone-400"
                    : "border-brass-400/40 bg-brass-500/15 text-brass-400"
                }`}
              >
                {place(team())}
              </span>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
