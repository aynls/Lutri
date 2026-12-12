import type { ComponentType, ReactNode } from "react";
import type { GenerationDraft, Json, Parameters, Recovery } from "../domain/types";

export type ProviderId =
  | "bfl"
  | "fal"
  | "openai"
  | "openrouter"
  | "runware"
  | "comfy"
  | "google"
  | "qwencloud"
  | "ark"
  | "byteplus"
  | "minimax"
  | "kling"
  | "xai"
  | "meta"
  | "recraft"
  | "ideogram";
export type Protocol = "bfl" | "fal" | "runware" | "images" | "qwen" | "gemini" | "interactions" | "ideogram" | "kling";
export type Localized = { en: string; zh: string; ja: string };

export interface FieldDefinition {
  key: string;
  label: Localized;
  kind: "text" | "number" | "select" | "toggle" | "json" | "size" | "seed";
  options?: readonly string[];
  /** Suggestions for a free-text field; values outside this list remain valid. */
  suggestions?: readonly string[];
  optionLabels?: Record<string, Localized>;
  min?: number;
  max?: number;
  step?: number;
  /** Selects with integer values store their options as numbers when true. */
  integer?: boolean;
  maxLength?: number;
  /** Must be supplied in every request, independent of other fields and input images. */
  required?: boolean;
  default?: Json;
  allowDefault?: boolean;
  advanced?: boolean;
  visible?: (draft: GenerationDraft) => boolean;
}

export type ModelIssue = string | { field: string; message: string };

export interface DraftIssue {
  code: string;
  path: string;
  message: string;
  actual?: number;
  maximum?: number;
}

export interface PromptUsage {
  counter: string;
  placeholder?: string;
  limits?: string;
  error?: string;
}

export interface ParameterGroup {
  id: "frame" | "generation" | "style" | "output" | "advanced";
  fields: readonly string[];
  collapsed?: boolean;
}

/** A mutually exclusive operation selected by a model parameter. */
export interface ImageTask {
  field: string;
  value: true | string;
  /** Operation name when the provider selects it through a differently named field. */
  operation?: string;
  label: Localized;
  prompt?: "optional" | "none";
  promptOptionalWhen?: string;
  promptRequiredWhen?: string;
  minReferences: number;
  maxReferences: number;
  maxObjects?: number;
  resolutions?: string[];
  perImage?: boolean;
}

export type MaskBounds = readonly [top: number, left: number, bottom: number, right: number];

export interface MaskCoverage {
  editedBounds?: MaskBounds;
  hasUnedited: boolean;
}

/** Constraints copied from the combination's documented input schema, never output-size fields. */
export interface InputPolicy {
  minEdge?: number;
  maxEdge?: number;
  minPixels?: number;
  maxPixels?: number;
  maxRatio?: number;
  maxBytes?: number;
  maxEncodedBytes?: number;
  totalBytes?: number;
  maskBytes?: number;
  validateMask?: (coverage: MaskCoverage) => void;
  mediaTypes?: readonly string[];
  opaque?: boolean;
}

export interface FormProps {
  combination: ModelCombination;
  draft: GenerationDraft;
  onChange: (draft: GenerationDraft) => void;
  /** App-owned controls keep model forms independent of application state. */
  styleControl?: ReactNode;
}

export interface CompiledRequest {
  url: string;
  method: "POST" | "GET";
  provider: ProviderId | string;
  authHeader: string;
  authPrefix: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
  body?: Json;
  multipart?: { name: string; text?: string; dataUrl?: string; fileName?: string }[];
}

export interface ProviderConfiguration {
  endpoint?: string;
}

export interface CompileContext {
  draft: GenerationDraft;
  prompt: string;
  images: string[];
  imageDimensions?: ({ width: number; height: number } | undefined)[];
  mask?: string;
  taskId: string;
  configuration: ProviderConfiguration;
}

export interface ModelCombination {
  id: string;
  family: string;
  model: string;
  label: string;
  provider: ProviderId;
  protocol: Protocol;
  /** Move large inline images to the native staging directory before IPC. */
  stageImages?: boolean;
  batch?: {
    protocol: "google" | "openai";
    unsupportedFields?: string[];
    prepare?: (context: CompileContext) => CompileContext;
  };
  maxReferences: number;
  referenceLimit?: (draft: GenerationDraft) => number;
  /** maxLayers counts foreground layers, excluding the base. */
  layerDecomposition?: {
    maxLayers: number;
    fullCanvas?: boolean;
    layerNames?: (draft: GenerationDraft) => string[] | undefined;
  };
  mask?: "alpha" | "white" | "black";
  /** Relative aspect-ratio tolerance for masks. Omit to require identical pixel dimensions. */
  maskAspectRatioTolerance?: number;
  regions?: "prompt" | "bfl" | "runware" | "fal" | "seedream";
  /** Provider-documented region cap; combinations without one fall back to `defaultMaxRegions`. */
  maxRegions?: number;
  fields: FieldDefinition[];
  groups?: ParameterGroup[];
  imageTasks?: ImageTask[];
  primaryReference?: boolean;
  /** Explicit pixel dimensions replace both resolution and aspect ratio. */
  exclusiveDimensions?: boolean;
  /** Opt-in creation intent. Native routes use the prompt as written. */
  creationControl?: "prompt" | "style" | "context" | "native";
  promptLimit?: { min?: number; max: number };
  measurePrompt?: (draft: GenerationDraft) => PromptUsage | undefined;
  inputPolicy?: InputPolicy | ((draft: GenerationDraft) => InputPolicy);
  Form: ComponentType<FormProps>;
  documentationPath: string;
  validate: (draft: GenerationDraft) => ModelIssue[];
  compile: (context: CompileContext) => CompiledRequest;
  initialRecovery?: (taskId: string, submitUrl: string) => Recovery;
  /** Use the final response's order for results planned together by the model. */
  deferPartialResults?: (parameters: Parameters) => boolean;
  outputCount: (parameters: Parameters, prompt?: string) => number;
}
