import { z } from "zod";
export { IPC_CHANNELS } from "./ipc";

export type AnnotationKind =
  | "features"
  | "parts"
  | "primers"
  | "translations"
  | "orfs"
  | "cutsites";

export interface SequenceAnnotation {
  id: string;
  start: number;
  end: number;
  name?: string;
  type?: string;
  forward?: boolean;
  color?: string;
  locations?: Array<{ start: number; end: number }>;
  [key: string]: unknown;
}

export interface SequenceDocument {
  id?: string;
  name?: string;
  description?: string;
  sequence?: string;
  proteinSequence?: string;
  circular?: boolean;
  features?: SequenceAnnotation[];
  parts?: SequenceAnnotation[];
  primers?: SequenceAnnotation[];
  translations?: SequenceAnnotation[];
  orfs?: SequenceAnnotation[];
  cutsites?: SequenceAnnotation[];
  [key: string]: unknown;
}

export interface SequenceSelection {
  start: number;
  end: number;
}

export interface LaunchContext {
  document: SequenceDocument;
  /** Generated documents and incomplete saves still have content to save. */
  initiallyUnsaved?: boolean;
  /** Absent for new documents and for files that are only opened as a copy. */
  filePath?: string;
  /** Things the user should know about how the file was opened; delivered once. */
  notices?: string[];
}

export interface OpenDocumentRequest {
  document: SequenceDocument;
  /** Shown in the new window once it has loaded. */
  notices?: string[];
}

export interface SaveDocumentRequest {
  document: SequenceDocument;
  mode: "save" | "saveAs";
  forClose?: boolean;
}

export interface SaveDocumentResult {
  canceled: boolean;
  filePath?: string;
  documentName?: string;
  /** Set when the file was written but the format could not hold everything. */
  warning?: string;
  /**
   * The file is an export (BED holds annotations only): the window keeps its own file and its
   * unsaved state.
   */
  exported?: boolean;
}

export interface NumericRangePreference {
  min: number;
  opt: number;
  max: number;
}

export interface PrimerDesignRequest {
  sequence: string;
  sequenceId: string;
  /**
   * "cloning" runs Primer3's pick_cloning_primers task: both primers start at the ends of the
   * included region, which is what a primer that has to amplify a whole insert needs.
   */
  task: "both" | "forward" | "reverse" | "cloning";
  size: NumericRangePreference;
  tm: NumericRangePreference;
  gc: NumericRangePreference;
  productSizeRange: string;
  numReturn: number;
  target?: { start: number; length: number };
  includedRegion?: { start: number; length: number };
}

export interface PrimerResultItem {
  sequence: string;
  tm?: string;
  gc?: string;
  start?: number;
  length?: number;
  /** Melting temperature of the strongest hairpin Primer3 found in this primer. */
  hairpin?: string;
}

export interface PrimerDesignResult {
  values: Record<string, string>;
  results: Array<{
    index: number;
    penalty?: string;
    productSize?: string;
    forward: PrimerResultItem | null;
    reverse: PrimerResultItem | null;
  }>;
  error?: string;
  explain: {
    pair?: string;
    left?: string;
    right?: string;
  };
  binaryPath: string;
  primer3Input: string;
  stderr: string;
  rawOutput: string;
}

export interface AlignmentSequence {
  id: string;
  name: string;
  sequence: string;
  chromatogramData?: Record<string, unknown>;
}

export interface AlignmentFile {
  filePath: string;
  document: SequenceDocument;
  /** Parser notes for this file, attached to its first sequence. */
  warnings?: string[];
}

export const ALIGNMENT_METHODS = ["biomsa", "mafft", "muscle", "clustalo"] as const;
export type AlignmentMethod = (typeof ALIGNMENT_METHODS)[number];

/** MAFFT strategies, named as in the MAFFT manual. */
export const MAFFT_STRATEGIES = ["auto", "fftns2", "fftnsi", "linsi", "ginsi", "einsi"] as const;
export type MafftStrategy = (typeof MAFFT_STRATEGIES)[number];

export interface AlignmentOptions {
  mafftStrategy?: MafftStrategy;
  /** Clustal Omega combined guide-tree/HMM iterations (0 disables iteration). */
  clustaloIterations?: number;
}

export interface AlignmentRequest {
  sequences: AlignmentSequence[];
  mode: "multiple" | "pairwise" | "reference";
  autoTrim: boolean;
  /**
   * Reverse-complement sequences that match the first one better on the opposite strand
   * (reverse sequencing reads). Defaults to true.
   */
  autoOrient?: boolean;
  /** Defaults to the built-in BioMSA aligner. */
  method?: AlignmentMethod;
  options?: AlignmentOptions;
}

export interface AlignmentMethodInfo {
  method: AlignmentMethod;
  label: string;
  version: string;
  /** False when the bundled program is missing for this platform. */
  available: boolean;
}

export interface AlignmentResult {
  id: string;
  name: string;
  mode: AlignmentRequest["mode"];
  method?: AlignmentMethod;
  tracks: Array<{
    sequenceData: AlignmentSequence;
    alignmentData: {
      id: string;
      name: string;
      sequence: string;
    };
    chromatogramData?: Record<string, unknown>;
  }>;
  pairwiseTracks?: AlignmentResult["tracks"][];
}

export interface DocumentRevision {
  id: string;
  savedAt: string;
  filePath: string;
  document: SequenceDocument;
}

/** A checkpoint as the history list shows it; the document itself is fetched on restore. */
export interface RevisionSummary {
  id: string;
  savedAt: string;
  filePath: string;
  name: string;
  /** Residues: bases, or amino acids when isProtein is true. */
  length: number;
  isProtein: boolean;
}

export const THEME_MODES = ["system", "light", "dark"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export interface AppPreferences {
  theme: ThemeMode;
  axisFontScalePercent: 33 | 50 | 75 | 100 | 125 | 150 | 200;
}

export type NativeCommand = "new-file" | "open-file" | "primer-design" | "save";

export type UpdateStatus =
  | { state: "checking" }
  | { state: "available"; version?: string }
  | { state: "not-available" }
  | { state: "progress"; percent: number }
  | { state: "downloaded"; version?: string }
  | { state: "error"; message: string };

export interface DesktopApi {
  getLaunchContext(): Promise<LaunchContext>;
  openFiles(): Promise<void>;
  newWindow(): Promise<void>;
  /** Shows a sequence the renderer built (a clone, for example) in a window of its own. */
  openDocumentInNewWindow(request: OpenDocumentRequest): Promise<void>;
  saveDocument(request: SaveDocumentRequest): Promise<SaveDocumentResult>;
  confirmImport(): Promise<"save" | "discard" | "cancel">;
  finishCloseAfterSave(saved: boolean): Promise<void>;
  designPrimers(request: PrimerDesignRequest): Promise<PrimerDesignResult>;
  cancelPrimerDesign(): Promise<void>;
  runAlignment(request: AlignmentRequest): Promise<AlignmentResult>;
  cancelAlignment(): Promise<void>;
  chooseAlignmentFiles(): Promise<AlignmentFile[]>;
  listAlignmentMethods(): Promise<AlignmentMethodInfo[]>;
  listRevisions(): Promise<RevisionSummary[]>;
  getRevision(id: string): Promise<DocumentRevision | null>;
  getPreferences(): Promise<AppPreferences>;
  setPreferences(preferences: Partial<AppPreferences>): Promise<AppPreferences>;
  restartForUpdate(): Promise<void>;
  /** The last update status worth showing ("downloaded"), for windows opened after it was sent. */
  getUpdateStatus(): Promise<UpdateStatus | null>;
  /** Closes this window, asking about unsaved changes first. */
  closeWindow(): Promise<void>;
  /** Tells the main process whether this window holds changes that are not on disk. */
  setDocumentEdited(edited: boolean): Promise<void>;
  /** The editor now shows another sequence (Import): Save must not overwrite the opened file. */
  detachFile(): Promise<void>;
  onNativeCommand(listener: (command: NativeCommand) => void): () => void;
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void;
  onPreferencesChanged(listener: (preferences: AppPreferences) => void): () => void;
}

const finiteNumber = z.number().finite();
const numericRangeSchema = z
  .object({ min: finiteNumber, opt: finiteNumber, max: finiteNumber })
  .refine(({ min, opt, max }) => min <= opt && opt <= max, {
    message: "Values must be ordered min <= opt <= max"
  });

export const sequenceDocumentSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    sequence: z.string().optional(),
    proteinSequence: z.string().optional(),
    circular: z.boolean().optional()
  })
  .passthrough();

export const openDocumentRequestSchema = z.object({
  document: sequenceDocumentSchema,
  notices: z.array(z.string().max(1_000)).max(20).optional()
});

export const saveDocumentRequestSchema = z.object({
  document: sequenceDocumentSchema,
  forClose: z.boolean().optional(),
  mode: z.enum(["save", "saveAs"])
});

export const primerDesignRequestSchema = z.object({
  // Both values are written into Primer3's line-based "TAG=value" input.
  sequence: z.string().min(20).max(2_000_000).regex(/^[ACGTN]+$/i, "Template may only contain A, C, G, T and N"),
  sequenceId: z.string().min(1).max(256).regex(/^[^\r\n]+$/, "Sequence id must be a single line"),
  task: z.enum(["both", "forward", "reverse", "cloning"]),
  size: numericRangeSchema,
  tm: numericRangeSchema,
  gc: numericRangeSchema,
  productSizeRange: z.string().regex(/^\d+\s*-\s*\d+(\s+\d+\s*-\s*\d+)*$/),
  numReturn: z.number().int().min(1).max(50),
  target: z.object({ start: z.number().int().nonnegative(), length: z.number().int().positive() }).optional(),
  includedRegion: z
    .object({ start: z.number().int().nonnegative(), length: z.number().int().positive() })
    .optional()
});

export const alignmentRequestSchema = z.object({
  sequences: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        sequence: z.string().min(1).max(2_000_000),
        chromatogramData: z.record(z.unknown()).optional()
      })
    )
    .min(2)
    .max(100),
  mode: z.enum(["multiple", "pairwise", "reference"]),
  autoTrim: z.boolean(),
  autoOrient: z.boolean().optional(),
  method: z.enum(ALIGNMENT_METHODS).optional(),
  options: z
    .object({
      mafftStrategy: z.enum(MAFFT_STRATEGIES).optional(),
      clustaloIterations: z.number().int().min(0).max(5).optional()
    })
    .strict()
    .optional()
});

export const preferencesPatchSchema = z.object({
  theme: z.enum(THEME_MODES).optional(),
  axisFontScalePercent: z.union([
    z.literal(33),
    z.literal(50),
    z.literal(75),
    z.literal(100),
    z.literal(125),
    z.literal(150),
    z.literal(200)
  ]).optional()
});

/**
 * Validates an IPC payload and fails with one readable sentence. A raw ZodError serialises to
 * a JSON dump of every issue, which is what the renderer would otherwise show the user.
 */
export function parseIpcRequest<Schema extends z.ZodTypeAny>(schema: Schema, input: unknown): z.infer<Schema> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  throw new Error(`Invalid request (${where}${issue?.message ?? "unknown problem"}).`);
}
