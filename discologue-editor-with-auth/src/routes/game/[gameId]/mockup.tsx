import { TabsList } from "@kobalte/core/src/tabs/tabs-list.jsx";
import { Title } from "@solidjs/meta";
import { css } from "solid-styled";
import { BasicExample } from "~/components/TabList";

export default function Edit() {
  css`
    main {
      display: flex;
      flex-direction: row;
    }
  `

  return (
    <main>
      <Title>My Game</Title>
      <BasicExample />
    </main>
  )
}