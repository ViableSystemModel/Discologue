import { createSignal, Show } from "solid-js";
import { Check, Copy, Download, X } from "@lucide/solid";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "~/components/ui/dialog";

interface ExportModalProps {
  open: boolean;
  title: string;
  json: string;
  onClose: () => void;
}

export function ExportModal(props: ExportModalProps) {
  const [copied, setCopied] = createSignal(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(props.json);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleDownload = () => {
    const slug = props.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "");
    const blob = new Blob([props.json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug || "conversation"}.dialogue.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
        <DialogContent class="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-sm border border-bone-300/25 bg-ink-900 p-0 text-bone-100 shadow-2xl" showCloseButton={false}>
          <div class="flex items-center justify-between border-b border-bone-300/12 px-4 py-3">
            <div>
              <DialogTitle class="font-serif text-xl text-bone-100">
                Godot Dialogue JSON Export
              </DialogTitle>
              <p class="font-mono text-sm text-bone-400">
                Validated & encoded via Effect Schema (ConversationGraphSchema)
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              aria-label="Close export modal"
              class="rounded-[2px] p-1.5 text-bone-400 hover:bg-ink-800 hover:text-bone-100"
              onClick={() => props.onClose()}
            >
              <X class="h-4 w-4" />
            </Button>
          </div>

          <pre class="flex-1 overflow-auto bg-ink-950 p-4 font-mono text-sm leading-[1.6] text-bone-200">
            {props.json}
          </pre>

          <div class="flex items-center justify-end gap-2 border-t border-bone-300/12 px-4 py-3">
            <Button
              variant="outline"
              size="sm"
              type="button"
              class="inline-flex items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 py-1.5 font-mono text-sm text-bone-200 hover:border-brass-400/50"
              onClick={handleCopy}
            >
              <Show when={copied()} fallback={<Copy class="h-3.5 w-3.5" />}>
                <Check class="h-3.5 w-3.5 text-emerald-400" />
              </Show>
              {copied() ? "Copied" : "Copy JSON"}
            </Button>
            <Button
              variant="default"
              size="sm"
              type="button"
              class="inline-flex items-center gap-1.5 rounded-[2px] bg-brass-500/25 px-3 py-1.5 font-mono text-sm font-medium text-brass-400 hover:bg-brass-500/35"
              onClick={handleDownload}
            >
              <Download class="h-3.5 w-3.5" />
              Download .json
            </Button>
          </div>
        </DialogContent>
    </Dialog>
  );
}
