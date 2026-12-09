import { useAtom } from "jotai/react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { htmlPreviewTrustedAtom, shrinkSettingsAtom } from "../atoms";
import { SHRINK_PRESETS, type ShrinkPreset } from "../lib/imageShrink";
import { SwitchField } from "./ui";

const PRESET_ORDER: ShrinkPreset[] = ["small", "medium", "large"];

/** Settings for conversation behavior, shown in the "Conversation" tab. */
export function ConversationPanel() {
  const [shrink, setShrink] = useAtom(shrinkSettingsAtom);
  const [trustedHtml, setTrustedHtml] = useAtom(htmlPreviewTrustedAtom);
  const preset = SHRINK_PRESETS[shrink.preset] ?? SHRINK_PRESETS.small;

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
      <section className="flex flex-col gap-3">
        <div>
          <h3 className="font-heading text-lg font-semibold tracking-tight">Images</h3>
          <p className="text-sm text-muted-foreground">
            Resize attached images in the composer before they are sent to the model.
          </p>
        </div>
        <div className="flex flex-col gap-3 rounded-2xl border border-border bg-muted/40 p-4">
          <SwitchField
            label="Shrink images"
            checked={shrink.enabled}
            onCheckedChange={(enabled) => setShrink((previous) => ({ ...previous, enabled }))}
          />
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="image-shrink-preset" className="shrink-0 font-normal">
              Resize to
            </Label>
            <Select
              value={shrink.preset}
              onValueChange={(value) => {
                if (!value) return;
                setShrink((previous) => ({ ...previous, preset: value as ShrinkPreset }));
              }}
              disabled={!shrink.enabled}
            >
              <SelectTrigger
                id="image-shrink-preset"
                size="sm"
                className="w-52"
                aria-label="Image resize preset"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRESET_ORDER.map((key) => {
                  const info = SHRINK_PRESETS[key];
                  return (
                    <SelectItem key={key} value={key}>
                      {info.label} · {info.maxDimension}px · {info.quality}%
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>
          <p className="text-xs text-muted-foreground">
            {shrink.enabled
              ? `Images are resized to at most ${preset.maxDimension}px on the longest side and encoded at ${preset.quality}% quality.`
              : "Images upload at their original size (HEIC/HEIF is still converted for the browser)."}
          </p>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div>
          <h3 className="font-heading text-lg font-semibold tracking-tight">HTML previews</h3>
          <p className="text-sm text-muted-foreground">
            Control how HTML artifact files are previewed.
          </p>
        </div>
        <div className="flex flex-col gap-3 rounded-2xl border border-border bg-muted/40 p-4">
          <SwitchField
            label="Trust HTML previews"
            checked={trustedHtml}
            onCheckedChange={setTrustedHtml}
          />
          <p className="text-xs text-muted-foreground">
            {trustedHtml
              ? "Previews load the artifact directly, so its scripts and external resources run. Only enable this for artifacts you trust."
              : "Previews are sanitized and rendered in a locked-down iframe; scripts and external resources stay blocked."}
          </p>
        </div>
      </section>
    </div>
  );
}
