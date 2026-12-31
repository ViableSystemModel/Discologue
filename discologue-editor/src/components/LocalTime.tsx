/** A date and time where the person is. Says it in UTC on hover, for comparing notes with others. */
export function LocalTime(props: { at: Date }) {
  return (
    <time datetime={props.at.toISOString()} title={`${props.at.toISOString().slice(0, 16).replace("T", " ")} UTC`}>
      {props.at.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );
}
