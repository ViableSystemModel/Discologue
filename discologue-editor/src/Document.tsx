import { HydrationScript } from "@solidjs/web";
import type { JSX } from "@solidjs/web";

export default function Document(props: { children: JSX.Element }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Discologue // Conversation Graph Editor</title>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
        <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;1,6..72,400&display=swap" rel="stylesheet" />
        <HydrationScript />
        <script>{`(() => { const root = document.documentElement; const media = window.matchMedia("(prefers-color-scheme: dark)"); const sync = () => { let saved; try { saved = localStorage.getItem("discologue-theme"); } catch {} root.classList.toggle("dark", saved ? saved === "dark" : media.matches); }; sync(); media.addEventListener("change", sync); window.addEventListener("storage", sync); })();`}</script>
      </head>
      <body>{props.children}</body>
    </html>
  );
}
