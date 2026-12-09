import {
  Cancel01Icon,
  PaperclipIcon,
  SendIcon,
  SettingsIcon,
  StopIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useAtom, useAtomValue, useSetAtom } from "jotai/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { getLLMProfiles, post, sendMessage } from "../api/client";
import {
  activeLLMProfileIdAtom,
  attachmentsAtom,
  busyAtom,
  currentConversationIdAtom,
  draftAtom,
  imageLightboxAtom,
  llmProfilesAtom,
  type PendingAttachment,
  sendingAtom,
  shrinkSettingsAtom,
  steerAtom,
  systemSettingsOpenAtom,
  viewAtom,
} from "../atoms";
import { makeKeyFactory, newRequestId } from "../lib/format";
import {
  DEFAULT_SHRINK_SETTINGS,
  SHRINK_PRESETS,
  type ShrinkSettings,
  shrinkImage,
} from "../lib/imageShrink";
import { useToast } from "../lib/useToast";
import { SwitchField } from "./ui";

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "yaml",
  "yml",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "py",
  "go",
  "rs",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "rb",
  "php",
  "sh",
  "zsh",
  "bash",
  "sql",
  "toml",
  "ini",
  "conf",
  "log",
  "srt",
  "vtt",
]);
const IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/heic",
  "image/heif",
  "image/gif",
]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "avif", "heic", "heif", "gif"]);
const MAX_FILES = 5;
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_TEXT = 200 * 1024;
const MAX_TOTAL = 10 * 1024 * 1024;

const ACCEPT = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/heic",
  "image/heif",
  "image/gif",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".heic",
  ".heif",
  "text/*",
  ...Array.from(TEXT_EXTENSIONS, (ext) => `.${ext}`),
].join(",");

function cleanName(raw: string): string {
  const segment = raw.split(/[\\/]/).pop() ?? "";
  const safe = Array.from(segment)
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code > 0x1f && code !== 0x7f && !'"<>'.includes(character);
    })
    .join("");
  return safe.trim().slice(0, 100) || "attachment";
}

function extension(name: string): string {
  return name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : "";
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, bytes.length)));
  }
  return btoa(binary);
}

async function processFile(
  file: File,
  shrink: ShrinkSettings = DEFAULT_SHRINK_SETTINGS,
): Promise<{ attachment?: PendingAttachment; error?: string }> {
  const name = cleanName(file.name);
  const ext = extension(name);
  const mime = file.type.toLowerCase().split(";")[0].trim();
  if (mime === "image/svg+xml" || ext === "svg") {
    return { error: "SVG files are not supported. Upload an image or a text file." };
  }
  const isGif = mime === "image/gif" || ext === "gif";
  const isImage = IMAGE_MIMES.has(mime) || IMAGE_EXTENSIONS.has(ext);
  const isText = mime.startsWith("text/") || TEXT_EXTENSIONS.has(ext);
  if (!isImage && !isText) return { error: `"${name}" is not a supported image or text file` };

  if (isImage) {
    if (isGif) {
      if (file.size > MAX_IMAGE) return { error: `GIF "${name}" exceeds 5 MB` };
      return {
        attachment: {
          kind: "image",
          name,
          mimeType: "image/gif",
          size: file.size,
          data: toBase64(await file.arrayBuffer()),
          previewUrl: URL.createObjectURL(file),
        },
      };
    }
    // Shrink to the selected preset's LLM limit and re-encode before uploading.
    // When shrinking is disabled we still pass HEIC/HEIF through shrinkImage so it
    // is converted to a browser/LLM-readable format, but keep original dimensions.
    const isHeicSource = /^image\/hei[cf]/.test(mime) || ["heic", "heif"].includes(ext);
    if (!shrink.enabled && !isHeicSource) {
      if (file.size > MAX_IMAGE) {
        return { error: `Image "${name}" exceeds 5 MB; enable resizing to shrink it` };
      }
      return {
        attachment: {
          kind: "image",
          name,
          mimeType: mime || "image/jpeg",
          size: file.size,
          data: toBase64(await file.arrayBuffer()),
          previewUrl: URL.createObjectURL(file),
        },
      };
    }
    const preset = SHRINK_PRESETS[shrink.preset] ?? SHRINK_PRESETS.large;
    let shrunk: Awaited<ReturnType<typeof shrinkImage>>;
    try {
      shrunk = await shrinkImage(file, {
        maxDimension: shrink.enabled ? preset.maxDimension : 8192,
        quality: preset.quality,
      });
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : `Image "${name}" could not be processed`,
      };
    }
    if (shrunk.blob.size > MAX_IMAGE) {
      return { error: `Image "${name}" is still over 5 MB after resizing` };
    }
    return {
      attachment: {
        kind: "image",
        name: shrunk.name,
        mimeType: shrunk.mimeType,
        size: shrunk.blob.size,
        data: toBase64(await shrunk.blob.arrayBuffer()),
        previewUrl: URL.createObjectURL(shrunk.blob),
      },
    };
  }

  if (file.size > MAX_TEXT) return { error: `Text file "${name}" exceeds 200 KB` };
  const buffer = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return { error: `"${name}" is not UTF-8 text` };
  }
  if (text.includes("\u0000")) return { error: `"${name}" is not a text file` };
  return {
    attachment: {
      kind: "text",
      name,
      mimeType: mime || "text/plain",
      size: file.size,
      data: toBase64(buffer),
    },
  };
}

interface ComposerProps {
  onEnsureConversation: () => Promise<number | null>;
  onSent: () => void;
}

export function Composer({ onEnsureConversation, onSent }: ComposerProps) {
  const [draft, setDraft] = useAtom(draftAtom);
  const [attachments, setAttachments] = useAtom(attachmentsAtom);
  const [sending, setSending] = useAtom(sendingAtom);
  const [profiles, setProfiles] = useAtom(llmProfilesAtom);
  const [activeProfileId, setActiveProfileId] = useAtom(activeLLMProfileIdAtom);
  const setSystemSettingsOpen = useSetAtom(systemSettingsOpenAtom);
  const setImageLightbox = useSetAtom(imageLightboxAtom);
  const [steer, setSteer] = useAtom(steerAtom);
  const shrink = useAtomValue(shrinkSettingsAtom);
  const currentId = useAtomValue(currentConversationIdAtom);
  const view = useAtomValue(viewAtom);
  const busy = useAtomValue(busyAtom);
  const toast = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const dragDepth = useRef(0);
  const keyFor = makeKeyFactory();
  const [dragging, setDragging] = useState(false);
  const [desktop, setDesktop] = useState(() =>
    typeof window === "undefined" ? true : window.matchMedia("(min-width: 768px)").matches,
  );

  const addFiles = useCallback(
    async (files: FileList | File[]) => {
      const incoming = Array.from(files);
      if (incoming.length === 0) return;
      if (attachments.length + incoming.length > MAX_FILES) {
        toast("At most 5 attachments per message", "warning");
        return;
      }
      let total = attachments.reduce((sum, item) => sum + item.size, 0);
      let count = attachments.length;
      for (const file of incoming) {
        if (count >= MAX_FILES) break;
        try {
          const result = await processFile(file, shrink);
          if (result.error) {
            toast(result.error, "warning");
            continue;
          }
          if (result.attachment && total + result.attachment.size > MAX_TOTAL) {
            if (result.attachment.previewUrl?.startsWith("blob:")) {
              URL.revokeObjectURL(result.attachment.previewUrl);
            }
            toast("Total attachment size must stay under 10 MB", "warning");
            continue;
          }
          if (result.attachment) {
            total += result.attachment.size;
            count += 1;
            setAttachments((previous) => [...previous, result.attachment as PendingAttachment]);
          }
        } catch (error) {
          toast(error instanceof Error ? error.message : "Failed to process the file", "warning");
        }
      }
    },
    [attachments, setAttachments, toast, shrink],
  );

  useEffect(() => {
    const column = document.querySelector<HTMLElement>("[data-chat-column]");
    if (!column) return;
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes("Files");
    const enter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    };
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const leave = (event: DragEvent) => {
      event.preventDefault();
      dragDepth.current -= 1;
      if (dragDepth.current <= 0) {
        dragDepth.current = 0;
        setDragging(false);
      }
    };
    const drop = (event: DragEvent) => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (event.dataTransfer?.files.length) void addFiles(event.dataTransfer.files);
    };
    column.addEventListener("dragenter", enter);
    column.addEventListener("dragover", over);
    column.addEventListener("dragleave", leave);
    column.addEventListener("drop", drop);
    return () => {
      column.removeEventListener("dragenter", enter);
      column.removeEventListener("dragover", over);
      column.removeEventListener("dragleave", leave);
      column.removeEventListener("drop", drop);
    };
  }, [addFiles]);

  useEffect(() => {
    let cancelled = false;
    getLLMProfiles()
      .then((result) => {
        if (cancelled) return;
        setProfiles(result.profiles);
        setActiveProfileId(result.activeId);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [setActiveProfileId, setProfiles]);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 768px)");
    const update = () => setDesktop(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    const minimum = draft.split("\n").length * 24;
    element.style.height = `${Math.min(Math.max(element.scrollHeight, minimum), 140)}px`;
  }, [draft]);

  const submit = async () => {
    if (sending) return;
    const text = draft.trim();
    if (!text && attachments.length === 0) return;
    const id = currentId ?? (await onEnsureConversation());
    if (id === null) return;
    setSending(true);
    try {
      await sendMessage(id, {
        text,
        requestId: newRequestId(),
        mode: steer ? "steer" : "followUp",
        attachments: attachments.map((item) => ({
          name: item.name,
          mimeType: item.mimeType,
          data: item.data,
        })),
      });
      setDraft("");
      for (const attachment of attachments) {
        if (attachment.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(attachment.previewUrl);
      }
      setAttachments([]);
      onSent();
    } catch (error) {
      toast(`Failed to send: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      setSending(false);
      textareaRef.current?.focus();
    }
  };

  const stop = async () => {
    if (currentId === null) return;
    try {
      await post(`/api/conversations/${currentId}/abort`);
    } catch (error) {
      toast(`Failed to stop: ${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  };

  const removeAttachment = (index: number) => {
    const attachment = attachments[index];
    if (attachment?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(attachment.previewUrl);
    setAttachments((previous) => previous.filter((_, at) => at !== index));
  };

  const canSend = (draft.trim().length > 0 || attachments.length > 0) && !sending;

  return (
    <footer className="sticky bottom-0 z-20 shrink-0 border-t border-border bg-muted px-4 py-3">
      {dragging ? (
        <div
          className="pointer-events-none absolute inset-0 z-30 grid place-items-center bg-background/95 text-lg font-semibold text-foreground"
          aria-hidden="true"
        >
          <span className="rounded-2xl border-2 border-dashed border-primary px-8 py-6">
            Drop files here to attach (up to 5)
          </span>
        </div>
      ) : null}

      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        {attachments.length > 0 ? (
          <ul className="flex flex-wrap gap-2" aria-label="Attachments">
            {attachments.map((attachment, index) => {
              const key = keyFor(attachment.name);
              const previewUrl = attachment.previewUrl;
              return (
                <li
                  key={key}
                  className="flex items-center gap-2 rounded-2xl border border-border bg-muted/50 px-2 py-1"
                >
                  {previewUrl ? (
                    <button
                      type="button"
                      className="shrink-0 cursor-zoom-in rounded-lg"
                      aria-label={`Preview ${attachment.name}`}
                      title="Click to preview"
                      onClick={() => setImageLightbox({ url: previewUrl, name: attachment.name })}
                    >
                      <img
                        src={previewUrl}
                        alt=""
                        className="size-9 rounded-lg border border-border object-cover"
                      />
                    </button>
                  ) : (
                    <HugeiconsIcon
                      icon={PaperclipIcon}
                      strokeWidth={2}
                      className="size-4 text-muted-foreground"
                    />
                  )}
                  <span className="max-w-40 truncate text-xs" title={attachment.name}>
                    {attachment.name}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remove ${attachment.name}`}
                    onClick={() => removeAttachment(index)}
                  >
                    <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} />
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : null}

        <div className="flex flex-col rounded-2xl border border-border bg-background p-2 focus-within:ring-3 focus-within:ring-ring/30">
          <Input
            ref={fileRef}
            className="absolute h-px w-px opacity-0"
            type="file"
            multiple
            accept={ACCEPT}
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              if (event.target.files?.length) void addFiles(event.target.files);
              event.target.value = "";
            }}
          />
          <Label htmlFor="composer-message" className="sr-only">
            Message
          </Label>
          <Textarea
            ref={textareaRef}
            id="composer-message"
            aria-label="Message"
            placeholder="Write a message..."
            rows={3}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onPaste={(event) => {
              if (event.clipboardData.files.length > 0) {
                event.preventDefault();
                void addFiles(event.clipboardData.files);
              }
            }}
            onKeyDown={(event) => {
              if (
                desktop &&
                event.key === "Enter" &&
                (event.ctrlKey || event.metaKey) &&
                !composing.current &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void submit();
              }
            }}
            className="min-h-24 w-full border-0 bg-transparent px-1 py-2 leading-6 shadow-none focus-visible:ring-0"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                aria-label="Add attachment"
                onClick={() => fileRef.current?.click()}
              >
                <HugeiconsIcon icon={PaperclipIcon} strokeWidth={2} />
                Attach
              </Button>
              {busy ? (
                <SwitchField label="Steer" checked={steer} onCheckedChange={setSteer} />
              ) : desktop ? (
                <span className="text-xs text-muted-foreground">
                  Ctrl+Enter to send - Enter for a new line
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Model provider settings"
                      onClick={() => setSystemSettingsOpen(true)}
                    />
                  }
                >
                  <HugeiconsIcon icon={SettingsIcon} strokeWidth={2} />
                </TooltipTrigger>
                <TooltipContent>
                  {profiles.find((profile) => profile.id === activeProfileId)?.name ??
                    "Model provider settings"}
                </TooltipContent>
              </Tooltip>
              {(view?.inbox ?? 0) > 0 ? (
                <Badge variant="secondary">Queued: {view?.inbox}</Badge>
              ) : null}
              {busy ? (
                <Button variant="destructive" size="sm" onClick={() => void stop()}>
                  <HugeiconsIcon icon={StopIcon} strokeWidth={2} />
                  Stop
                </Button>
              ) : null}
              <Button disabled={!canSend} onClick={() => void submit()}>
                <HugeiconsIcon icon={SendIcon} strokeWidth={2} />
                {sending ? "Sending..." : "Send"}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
