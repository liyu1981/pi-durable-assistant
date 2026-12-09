import { CheckmarkCircle02Icon, PlusSignIcon, SettingsIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSetAtom } from "jotai/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  activateLLMProfile,
  createLLMProfile,
  deleteLLMProfile,
  fetchLLMModels,
  getLLMProfiles,
  testLLMSettings,
  updateLLMProfile,
} from "../api/client";
import type { LLMSettingsInput } from "../api/types";
import { activeLLMProfileIdAtom, llmProfilesAtom, serverInfoAtom } from "../atoms";
import { useToast } from "../lib/useToast";
import { Field, LoadingState, StatusMessage } from "./ui";

/** Sentinel tab value for the unsaved "new profile" draft. */
const NEW_TAB_VALUE = "__new__";

const APIS = [
  { value: "openai-completions", label: "OpenAI completions" },
  { value: "openai-responses", label: "OpenAI responses" },
  { value: "anthropic-messages", label: "Anthropic messages" },
] as const;

interface FormState {
  name: string;
  api: string;
  baseURL: string;
  model: string;
  contextWindow: string;
  maxTokens: string;
  apiKey: string;
}

function toForm(profile: {
  name: string;
  api: string;
  baseURL: string;
  model: string;
  contextWindow: number;
  maxTokens: number;
}): FormState {
  return {
    name: profile.name,
    api: profile.api,
    baseURL: profile.baseURL,
    model: profile.model,
    contextWindow: String(profile.contextWindow),
    maxTokens: String(profile.maxTokens),
    apiKey: "",
  };
}

/** The request path the runtime appends to the base URL for each API. */
function requestPath(api: string): string {
  if (api === "anthropic-messages") return "/v1/messages";
  if (api === "openai-responses") return "/responses";
  return "/chat/completions";
}

/** Shows the exact URL chat requests will use, so a missing /v1 is obvious. */
function endpointPreview(api: string, baseURL: string): string {
  const base = baseURL.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) return "";
  return base + requestPath(api);
}

function validateBaseURL(form: FormState): string | null {
  if (!form.baseURL.trim()) return "Base URL is required.";
  if (!/^https?:\/\//.test(form.baseURL.trim())) {
    return "Base URL must start with http:// or https://.";
  }
  return null;
}

function validate(form: FormState): string | null {
  const baseError = validateBaseURL(form);
  if (baseError) return baseError;
  if (!form.name.trim()) return "Profile name is required.";
  if (!form.model.trim()) return "Model is required.";
  const windowSize = Number(form.contextWindow);
  const maxTokens = Number(form.maxTokens);
  if (!Number.isInteger(windowSize) || windowSize < 1000) {
    return "Context window must be an integer of at least 1000.";
  }
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > windowSize) {
    return "Max tokens must be between 1 and the context window.";
  }
  return null;
}

/** Named LLM provider profiles, persisted in SQLite and applied without restart. */
export function SettingsPanel() {
  const setServerInfo = useSetAtom(serverInfoAtom);
  const setProfiles = useSetAtom(llmProfilesAtom);
  const setActiveId = useSetAtom(activeLLMProfileIdAtom);
  const toast = useToast();
  const [profiles, setLocalProfiles] = useState<
    Awaited<ReturnType<typeof getLLMProfiles>>["profiles"]
  >([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<"test" | "save" | "activate" | "models" | null>(null);
  const selectedProfile = profiles.find((item) => item.id === selectedId) ?? null;
  const tabValue = selectedId === null ? NEW_TAB_VALUE : String(selectedId);

  const syncProfiles = useCallback(
    async (data: Awaited<ReturnType<typeof getLLMProfiles>>, preferredId?: number | null) => {
      setLocalProfiles(data.profiles);
      setProfiles(data.profiles);
      setActiveId(data.activeId);
      const preferred =
        preferredId != null ? data.profiles.find((item) => item.id === preferredId) : undefined;
      const selected =
        preferred ?? data.profiles.find((item) => item.id === data.activeId) ?? data.profiles[0];
      setSelectedId(selected?.id ?? null);
      setForm(selected ? toForm(selected) : null);
    },
    [setActiveId, setProfiles],
  );

  const refresh = useCallback(
    async (preferredId?: number | null) => {
      try {
        await syncProfiles(await getLLMProfiles(), preferredId);
        setError(null);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [syncProfiles],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectProfile = (id: string) => {
    const profile = profiles.find((item) => item.id === Number(id));
    if (!profile) return;
    setSelectedId(profile.id);
    setForm(toForm(profile));
    setModels([]);
    setNotice(null);
  };

  const startNewProfile = () => {
    const existing = new Set(profiles.map((item) => item.name));
    let name = "New profile";
    let counter = 2;
    while (existing.has(name)) {
      name = `New profile ${counter}`;
      counter += 1;
    }
    setSelectedId(null);
    setForm({
      name,
      api: "openai-completions",
      baseURL: "",
      model: "",
      contextWindow: "128000",
      maxTokens: "4096",
      apiKey: "",
    });
    setModels([]);
    setNotice(null);
    setError(null);
  };

  // Guards against Enter and blur firing the rename twice in a row.
  const renamingRef = useRef(false);

  /** Commits a renamed profile immediately (Enter or blur in the name input). */
  const commitName = async () => {
    if (selectedId === null || !form || renamingRef.current) return;
    const name = form.name.trim();
    if (!name || name === selectedProfile?.name) return;
    const value = input();
    const invalid = value ? validate({ ...form, name }) : "Settings are still loading.";
    if (invalid || !value) {
      setError(invalid);
      return;
    }
    renamingRef.current = true;
    setError(null);
    setNotice(null);
    try {
      await updateLLMProfile(selectedId, { name, ...value });
      await refresh(selectedId);
      toast(`${name} renamed.`, "success");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      renamingRef.current = false;
    }
  };

  const activate = async () => {
    if (selectedId === null) return;
    setError(null);
    setNotice(null);
    setBusy("activate");
    try {
      const result = await activateLLMProfile(selectedId);
      setLocalProfiles((current) =>
        current.map((profile) => ({ ...profile, active: profile.id === result.profile.id })),
      );
      setProfiles((current) =>
        current.map((profile) => ({ ...profile, active: profile.id === result.profile.id })),
      );
      setActiveId(result.profile.id);
      setServerInfo((current) =>
        current ? { ...current, model: result.profile.model, api: result.profile.api } : current,
      );
      toast(`${result.profile.name} is now active.`, "success");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const update = useCallback((key: keyof FormState, value: string) => {
    setForm((previous) => (previous ? { ...previous, [key]: value } : previous));
    setNotice(null);
    if (key === "api" || key === "baseURL" || key === "apiKey") setModels([]);
  }, []);

  const input = useCallback((): LLMSettingsInput | null => {
    if (!form) return null;
    const value: LLMSettingsInput = {
      api: form.api,
      baseURL: form.baseURL.trim(),
      model: form.model.trim(),
      contextWindow: Number(form.contextWindow),
      maxTokens: Number(form.maxTokens),
    };
    if (form.apiKey.trim()) value.apiKey = form.apiKey.trim();
    return value;
  }, [form]);

  const fetchModels = async () => {
    if (!form) {
      setError("Settings are still loading.");
      return;
    }
    const baseError = validateBaseURL(form);
    if (baseError) {
      setError(baseError);
      return;
    }
    setError(null);
    setNotice(null);
    setBusy("models");
    try {
      const candidate: { api: string; baseURL: string; apiKey?: string } = {
        api: form.api,
        baseURL: form.baseURL.trim(),
      };
      if (form.apiKey.trim()) candidate.apiKey = form.apiKey.trim();
      const result = await fetchLLMModels(candidate);
      setModels(result.models);
      setNotice(
        result.models.length > 0
          ? `Found ${result.models.length} model(s) in ${result.latencyMs} ms. Pick one below.`
          : `Connected in ${result.latencyMs} ms, but the provider returned no models.`,
      );
    } catch (cause) {
      setModels([]);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    const value = input();
    const invalid = value ? validate(form as FormState) : "Settings are still loading.";
    if (invalid || !value) {
      setError(invalid);
      return;
    }
    setError(null);
    setNotice(null);
    setBusy("test");
    try {
      const result = await testLLMSettings(value);
      setModels(result.models);
      setNotice(`Connected in ${result.latencyMs} ms.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    const value = input();
    const invalid = value ? validate(form as FormState) : "Settings are still loading.";
    if (invalid || !value) {
      setError(invalid);
      return;
    }
    setError(null);
    setNotice(null);
    setBusy("save");
    try {
      if (selectedId === null) {
        const result = await createLLMProfile({ name: (form as FormState).name, ...value });
        await refresh(result.profile.id);
        toast(`${result.profile.name} created.`, "success");
      } else {
        const result = await updateLLMProfile(selectedId, {
          name: (form as FormState).name,
          ...value,
        });
        if (result.profile.active) {
          setServerInfo((current) =>
            current
              ? { ...current, model: result.profile.model, api: result.profile.api }
              : current,
          );
        }
        await refresh(selectedId);
        setForm((previous) => (previous ? { ...previous, apiKey: "" } : previous));
        toast(`${result.profile.name} saved.`, "success");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (selectedId === null) return;
    const removedId = selectedId;
    setError(null);
    setBusy("save");
    try {
      await deleteLLMProfile(removedId);
      await refresh();
      toast("Profile removed.", "success");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card size="sm" className="w-full rounded-none shadow-none ring-0">
      <CardHeader className="rounded-none">
        <CardTitle className="flex items-center gap-2">
          <HugeiconsIcon icon={SettingsIcon} strokeWidth={2} />
          Model providers
        </CardTitle>
        <CardDescription className="flex items-center gap-2">
          {selectedProfile?.active ? (
            <>
              <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={2} />
              {selectedProfile.name} is used in the chat.
            </>
          ) : (
            "Pick a profile tab, then use Activate to switch the chat to it."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!form ? (
          error ? (
            <StatusMessage>{error}</StatusMessage>
          ) : (
            <LoadingState label="Loading model settings" />
          )
        ) : (
          <Tabs
            value={tabValue}
            onValueChange={(value) => {
              if (value === NEW_TAB_VALUE) startNewProfile();
              else if (value != null) selectProfile(String(value));
            }}
            className="gap-3"
          >
            <TabsList className="h-auto! w-full! flex-wrap! items-center justify-start! rounded-2xl! p-1">
              {profiles.map((profile) => (
                <TabsTrigger key={profile.id} value={String(profile.id)}>
                  {profile.name}
                  {profile.active ? (
                    <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={2} />
                  ) : null}
                </TabsTrigger>
              ))}
              <TabsTrigger
                value={NEW_TAB_VALUE}
                aria-label="New profile"
                title="New profile"
                className="px-2"
              >
                <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} />
              </TabsTrigger>
            </TabsList>
            <TabsContent value={tabValue}>
              <div className="flex flex-col gap-4">
                <Field label="Profile name">
                  <Input
                    value={form.name}
                    placeholder="My profile"
                    spellCheck={false}
                    onChange={(event) => update("name", event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void commitName();
                      }
                    }}
                    onBlur={() => void commitName()}
                  />
                  {selectedId !== null ? (
                    <p className="text-xs text-muted-foreground">Profile ID: {selectedId}</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      New profile — save it to add it as a tab.
                    </p>
                  )}
                </Field>
                <div className="grid gap-2">
                  <Label>Protocol</Label>
                  <Select value={form.api} onValueChange={(value) => value && update("api", value)}>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {APIS.map((api) => (
                        <SelectItem key={api.value} value={api.value}>
                          {api.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Field label="Base URL">
                  <Input
                    value={form.baseURL}
                    placeholder="https://api.openai.com/v1"
                    onChange={(event) => update("baseURL", event.target.value)}
                    spellCheck={false}
                  />
                </Field>
                {endpointPreview(form.api, form.baseURL) ? (
                  <p className="-mt-1 break-all font-mono text-xs text-muted-foreground">
                    Chat requests go to {endpointPreview(form.api, form.baseURL)}
                  </p>
                ) : null}
                <Field label="API key (optional)">
                  <Input
                    type="password"
                    value={form.apiKey}
                    placeholder="Leave blank to keep the stored key"
                    autoComplete="off"
                    onChange={(event) => update("apiKey", event.target.value)}
                  />
                </Field>
                <Field label="Model">
                  <div className="flex flex-col gap-2">
                    <Combobox
                      items={models}
                      value={form.model}
                      onValueChange={(value) => value && update("model", value)}
                      inputValue={form.model}
                      onInputValueChange={(value) => update("model", value)}
                    >
                      <ComboboxInput
                        className="w-full"
                        placeholder="Type a model or choose from the list"
                        spellCheck={false}
                      />
                      <ComboboxContent>
                        <ComboboxList>
                          {models.map((model) => (
                            <ComboboxItem key={model} value={model}>
                              {model}
                            </ComboboxItem>
                          ))}
                          <ComboboxEmpty>No models match your search.</ComboboxEmpty>
                        </ComboboxList>
                      </ComboboxContent>
                    </Combobox>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="self-start"
                      onClick={() => void fetchModels()}
                      disabled={busy !== null}
                    >
                      {busy === "models" ? "Fetching..." : "Fetch models"}
                    </Button>
                  </div>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Context window">
                    <Input
                      type="number"
                      min={1000}
                      step={1000}
                      value={form.contextWindow}
                      onChange={(event) => update("contextWindow", event.target.value)}
                    />
                  </Field>
                  <Field label="Max tokens">
                    <Input
                      type="number"
                      min={1}
                      step={1}
                      value={form.maxTokens}
                      onChange={(event) => update("maxTokens", event.target.value)}
                    />
                  </Field>
                </div>
                <StatusMessage>{error}</StatusMessage>
                {notice ? (
                  <p className="flex items-center gap-2 text-sm text-foreground">
                    <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={2} />
                    {notice}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => void save()} disabled={busy !== null}>
                    {busy === "save" ? "Saving..." : "Save profile"}
                  </Button>
                  {selectedId !== null && !selectedProfile?.active ? (
                    <Button
                      variant="outline"
                      onClick={() => void activate()}
                      disabled={busy !== null}
                    >
                      {busy === "activate" ? "Activating..." : "Activate profile"}
                    </Button>
                  ) : null}
                  <Button variant="outline" onClick={() => void test()} disabled={busy !== null}>
                    {busy === "test" ? "Testing..." : "Test connection"}
                  </Button>
                  {profiles.length > 1 ? (
                    <Button variant="ghost" onClick={() => void remove()} disabled={busy !== null}>
                      Delete profile
                    </Button>
                  ) : null}
                </div>
              </div>
            </TabsContent>
          </Tabs>
        )}
      </CardContent>
    </Card>
  );
}
