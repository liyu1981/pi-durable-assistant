import { Image01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useAtom } from "jotai/react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { shrinkSettingsAtom } from "../atoms";
import { SHRINK_PRESETS, type ShrinkPreset } from "../lib/imageShrink";
import { SwitchField } from "./ui";

const PRESET_ORDER: ShrinkPreset[] = ["small", "medium", "large"];

/**
 * Compact control for image shrinking: an on/off switch and the Small/Medium/Large
 * quality preset. Both are persisted in `shrinkSettingsAtom` (localStorage).
 * Rendered inside the composer's attachment controls row.
 */
export function ImageShrinkControl() {
  const [shrink, setShrink] = useAtom(shrinkSettingsAtom);
  const preset = SHRINK_PRESETS[shrink.preset] ?? SHRINK_PRESETS.large;

  return (
    <div className="flex items-center gap-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="inline-flex items-center text-muted-foreground">
              <HugeiconsIcon icon={Image01Icon} strokeWidth={2} className="size-4" />
            </span>
          }
        />
        <TooltipContent>
          {shrink.enabled
            ? `Images resized to ${preset.maxDimension}px, quality ${preset.quality}%`
            : "Images upload at original size"}
        </TooltipContent>
      </Tooltip>
      <SwitchField
        label="Shrink images"
        checked={shrink.enabled}
        onCheckedChange={(enabled) => setShrink((previous) => ({ ...previous, enabled }))}
      />
      <Select
        value={shrink.preset}
        onValueChange={(value) => {
          if (!value) return;
          setShrink((previous) => ({ ...previous, preset: value as ShrinkPreset }));
        }}
        disabled={!shrink.enabled}
      >
        <SelectTrigger size="sm" aria-label="Image resize preset">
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
  );
}
