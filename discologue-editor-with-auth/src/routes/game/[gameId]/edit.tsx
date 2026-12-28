import { createSignal, For, Show } from 'solid-js';
import { useParams } from "@solidjs/router";
import { Title } from "@solidjs/meta";
import { tables, reducers } from '~/spacetime_bindings';
import { useTable, useReducer } from 'spacetimedb/solid';
import { useSpacetimeDBSignals } from '~/helpers';
import * as v from 'valibot';

export default function Edit() {
  const params = useParams();
  const paramsSchema = v.object({
    gameId: v.pipe(v.number(), v.integer()),
  });
  const {gameId} = v.parse(paramsSchema, params)

  const [name, setName] = createSignal('');
  const {isActive} = useSpacetimeDBSignals();
  const [games] = useTable(() => tables.listOwnedGames);
  const createGame = useReducer(reducers.createGame);

  return (
    <main>
      <Title>Discologue - Your Games</Title>
      <div>
        <h2>Your Games ({games.length})</h2>

        <form
          onSubmit={(e: Event) => {
            e.preventDefault();
            if (!name().trim() || !isActive()) return;

            createGame({ name: name() });
            setName('');
          }}
        >
          <input
            type="text"
            placeholder="Enter name"
            value={name()}
            onInput={e => setName(e.currentTarget.value)}
            disabled={!isActive()}
          />
          {' '}
          <button
            type="submit"
            disabled={!isActive()}
          >
            Create Game
          </button>
        </form>

        <section>
          <Show
            when={games.length > 0}
            fallback={<p>No games yet</p>}
          >
            <ul>
              <For each={games}>
                {(game) => (
                  <li>
                    <a href={`/game/${game.gameId}/edit`}>{game.name}</a>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
      </div>
    </main>
  );
}

