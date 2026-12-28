import { readableAccent } from "~/lib/theme";
import { createSignal, Show } from "solid-js";
import type { Voice } from "~/domain/schema";

interface PortraitProps {
  voice: Voice | undefined;
  size?: "sm" | "md" | "lg" | "xl";
  class?: string;
}

const SIZE_PIXELS: Record<NonNullable<PortraitProps["size"]>, number> = {
  sm: 32,
  md: 48,
  lg: 64,
  xl: 96,
};

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function Portrait(props: PortraitProps) {
  const [failedSrc, setFailedSrc] = createSignal<string | null>(null);
  const [naturalRatio, setNaturalRatio] = createSignal<{ src: string; value: number } | null>(null);

  const src = () => props.voice?.portraitUrl?.trim() || "";
  const showImage = () => src().length > 0 && failedSrc() !== src();
  const accent = () => props.voice?.accent || "#cfc5b0";
  const height = () => SIZE_PIXELS[props.size ?? "md"];
  const ratio = () => naturalRatio()?.src === src() ? naturalRatio()!.value : 1;

  return (
    <div
      class={`relative shrink-0 overflow-hidden rounded-sm bg-ink-950 ${props.class ?? ""}`}
      style={{
        width: `${height() * ratio()}px`,
        height: `${height()}px`,
        border: `1.5px solid ${accent()}88`,
        "box-shadow": `inset 0 0 0 1px rgba(0,0,0,0.6), 0 4px 12px -4px rgba(0,0,0,0.75)`,
      }}
    >
      <Show
        when={showImage()}
        fallback={
          <div
            class="flex h-full w-full items-center justify-center font-serif text-sm font-semibold tracking-wider select-none"
            style={{
              background: `linear-gradient(145deg, ${accent()}2e 0%, #141210 100%)`,
              color: readableAccent(accent()),
            }}
          >
            {getInitials(props.voice?.name ?? "?")}
          </div>
        }
      >
        <img
          src={src()}
          alt={props.voice?.name ?? "Voice portrait"}
          class="h-full w-full object-cover object-top select-none"
          draggable={false}
          onLoad={(event) => {
            const image = event.currentTarget;
            if (image.naturalWidth > 0 && image.naturalHeight > 0) {
              setNaturalRatio({ src: src(), value: image.naturalWidth / image.naturalHeight });
            }
          }}
          onError={() => setFailedSrc(src())}
        />
      </Show>
      {/* Subtle painterly bottom vignette */}
      <div
        class="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, rgba(255,244,218,0.04) 0%, transparent 45%, rgba(10,9,8,0.38) 100%)",
        }}
      />
    </div>
  );
}
