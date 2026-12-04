import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execFile, spawn, type ChildProcess } from "child_process";
import {
  appendActivityLog,
  getCompanyConfig,
  getGroupRoot,
  readJsonSafe,
  writeJsonSafe,
} from "./corp-service";
import { discoverLocalCliProviders, findCliBinary } from "./local-cli-discovery";
import { resolveAgyCliModel, resolveCodexCliModel } from "./nextai-daemon-service";
import { buildCompliantFileName } from "./rules-service";
import { ensureStructuredBusinessDataDirs, getDepartmentDataSlug } from "./business-data-service";
import {
  DEFAULT_STUDIO_CUSTOMIZATIONS,
  MAX_CONCEPT_COUNT,
  MAX_NEW_MODEL_IMAGES,
  STUDIO_CONCEPT_STYLES,
  resolveOptionPromptEn,
  type StudioCustomizations,
} from "./studio-constants";

export type StudioJobKind = "separate" | "generate";
export type StudioJobStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
export type StudioCliTool = "agy" | "codex" | "claude";

export interface StudioCliModelOption {
  id: string;
  label: string;
  provider_id: string;
  provider_name: string;
  cli_tool: StudioCliTool;
  recommended?: boolean;
}

export interface StudioCliProviderOption {
  id: string;
  name: string;
  short_name: string;
  cli_tool: StudioCliTool;
  cli_command: string;
  cli_installed: boolean;
  cli_path: string;
  status_ok: boolean;
  status_label: string;
  image_capability: "native_image_gen" | "art_director_cli";
  capability_label: string;
  default_model: string;
  models: StudioCliModelOption[];
}

export interface StudioOutputImage {
  id: string;
  shot_index?: number;
  label: string;
  style_id?: string;
  asset_file: string; // relative inside studio_workspace, e.g. "jobs/STJ-.../concept_1.png"
  url: string; // "/api/studio/asset?file=..."
  mime: string;
  size_bytes: number;
  saved_business_path?: string;
}

export interface StudioJobRecord {
  job_id: string;
  kind: StudioJobKind;
  status: StudioJobStatus;
  provider_id: string;
  provider_name: string;
  cli_tool: StudioCliTool;
  model: string;
  concept_count: number;
  completed_count: number;
  failed_count?: number;
  stage_message: string;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  elapsed_ms?: number;
  pid?: number | null;
  outputs: StudioOutputImage[];
  input_summary?: {
    has_original_model: boolean;
    has_separated_outfit: boolean;
    has_new_model: boolean;
    new_model_count?: number;
    has_material: boolean;
    has_background_image: boolean;
    background_key?: string;
    aspect_ratio?: string;
    change_color?: string | null;
  };
  error?: string;
}

export interface StudioHistoryEntry {
  id: string;
  job_id: string;
  kind: StudioJobKind;
  title: string;
  created_at: string;
  provider_id?: string;
  provider_name?: string;
  cli_tool?: StudioCliTool;
  model: string;
  outputs: StudioOutputImage[];
  summary: string;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB per input image
const MAX_CONCURRENT_JOBS = 2;
const MAX_STORED_JOBS = 60;
const MAX_STORED_HISTORY = 80;
const SINGLE_SHOT_TIMEOUT_MS = 210_000; // 3.5 minutes per individual CLI image shot

// Keep live process handles on globalThis so Next.js dev/hot-reload doesn't lose track
const globalStudioState = globalThis as unknown as {
  __nextaiStudioJobWorkers?: Map<string, Set<ChildProcess>>;
  __nextaiStudioRunningJobs?: Set<string>;
  __nextaiStudioCancelled?: Set<string>;
};

const activeJobWorkers: Map<string, Set<ChildProcess>> =
  globalStudioState.__nextaiStudioJobWorkers ||
  (globalStudioState.__nextaiStudioJobWorkers = new Map());

const runningJobIds: Set<string> =
  globalStudioState.__nextaiStudioRunningJobs ||
  (globalStudioState.__nextaiStudioRunningJobs = new Set());

const cancelledJobs: Set<string> =
  globalStudioState.__nextaiStudioCancelled ||
  (globalStudioState.__nextaiStudioCancelled = new Set());

function nowStr(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${p(vn.getUTCMonth() + 1)}-${p(vn.getUTCDate())} ${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())}:${p(vn.getUTCSeconds())}`;
}

export function getStudioWorkspaceDir(): string {
  const dir = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "studio_workspace");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getJobsStorePath(): string {
  return path.join(getStudioWorkspaceDir(), "studio_jobs.json");
}

function getHistoryStorePath(): string {
  return path.join(getStudioWorkspaceDir(), "studio_history.json");
}

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killProcessTree(child: ChildProcess | undefined, pidFallback?: number | null): void {
  const pid = child?.pid || pidFallback || 0;
  if (process.platform === "win32" && Number.isFinite(pid) && pid > 0) {
    try {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {
        try {
          if (child && child.exitCode === null) child.kill("SIGKILL");
        } catch {}
      });
      return;
    } catch {}
  }
  try {
    if (child) child.kill("SIGKILL");
    else if (pid > 0) process.kill(pid, "SIGKILL");
  } catch {}
}

function registerWorkerChild(jobId: string, child: ChildProcess): void {
  let set = activeJobWorkers.get(jobId);
  if (!set) {
    set = new Set();
    activeJobWorkers.set(jobId, set);
  }
  set.add(child);
}

function unregisterWorkerChild(jobId: string, child: ChildProcess): void {
  const set = activeJobWorkers.get(jobId);
  if (set) {
    set.delete(child);
    if (set.size === 0) activeJobWorkers.delete(jobId);
  }
}

export function detectImageFormat(buf: Buffer): { ext: string; mime: string } | null {
  if (!buf || buf.length < 12) return null;
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  return null;
}

export function resolveSafeStudioAssetPath(relFile: string): string | null {
  if (!relFile || typeof relFile !== "string") return null;
  const cleaned = relFile.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!cleaned || cleaned.includes("..") || cleaned.includes("\0")) return null;
  const wsRoot = path.resolve(getStudioWorkspaceDir());
  const abs = path.resolve(wsRoot, cleaned);
  if (!abs.startsWith(wsRoot + path.sep)) return null;
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  const ext = path.extname(abs).toLowerCase();
  if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) return null;
  return abs;
}

function buildAssetUrl(assetFile: string): string {
  return `/api/studio/asset?file=${encodeURIComponent(assetFile.replace(/\\/g, "/"))}`;
}

function writeBufferAtomic(destPath: string, buf: Buffer): void {
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, buf);
  try {
    fs.renameSync(tmpPath, destPath);
  } catch {
    fs.writeFileSync(destPath, buf);
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  }
}

function saveIncomingImageToDisk(imageInput: string, jobDir: string, baseName: string): string {
  if (!imageInput || typeof imageInput !== "string") {
    throw new Error("Dữ liệu ảnh đầu vào không hợp lệ.");
  }
  const trimmed = imageInput.trim();

  if (trimmed.startsWith("/api/studio/asset?")) {
    const qIdx = trimmed.indexOf("?");
    const params = new URLSearchParams(trimmed.slice(qIdx + 1));
    const relFile = params.get("file") || "";
    const existingAbs = resolveSafeStudioAssetPath(relFile);
    if (!existingAbs) {
      throw new Error("Không tìm thấy tệp ảnh Studio tham chiếu trên đĩa.");
    }
    const buf = fs.readFileSync(existingAbs);
    const fmt = detectImageFormat(buf);
    if (!fmt) throw new Error("Ảnh Studio tham chiếu không đúng định dạng PNG/JPEG/WEBP.");
    const dest = path.join(jobDir, `${baseName}.${fmt.ext}`);
    fs.writeFileSync(dest, buf);
    return dest;
  }

  const match = trimmed.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new Error("Chỉ hỗ trợ ảnh định dạng PNG, JPG hoặc WEBP.");
  }
  const rawB64 = match[2].replace(/\s+/g, "");
  const approxBytes = Math.floor((rawB64.length * 3) / 4);
  if (approxBytes > MAX_IMAGE_BYTES) {
    throw new Error(`Ảnh vượt quá dung lượng tối đa 15MB (${(approxBytes / 1024 / 1024).toFixed(1)}MB).`);
  }
  const buf = Buffer.from(rawB64, "base64");
  if (buf.length > MAX_IMAGE_BYTES) {
    throw new Error("Ảnh vượt quá dung lượng tối đa 15MB.");
  }
  const fmt = detectImageFormat(buf);
  if (!fmt) {
    throw new Error("Tệp tải lên không phải ảnh PNG/JPEG/WEBP hợp lệ (kiểm tra magic bytes thất bại).");
  }
  const dest = path.join(jobDir, `${baseName}.${fmt.ext}`);
  fs.writeFileSync(dest, buf);
  return dest;
}

function readJobsStore(): StudioJobRecord[] {
  const data = readJsonSafe<{ jobs?: StudioJobRecord[] }>(getJobsStorePath(), { jobs: [] });
  return Array.isArray(data.jobs) ? data.jobs : [];
}

function writeJobsStore(jobs: StudioJobRecord[]): void {
  writeJsonSafe(getJobsStorePath(), {
    schema_version: "1.2.0",
    updated_at: nowStr(),
    jobs: jobs.slice(0, MAX_STORED_JOBS),
  });
}

function upsertJob(job: StudioJobRecord): void {
  const jobs = readJobsStore();
  const idx = jobs.findIndex((j) => j.job_id === job.job_id);
  if (idx === -1) jobs.unshift(job);
  else jobs[idx] = job;
  writeJobsStore(jobs);
}

export function readHistoryStore(): StudioHistoryEntry[] {
  const data = readJsonSafe<{ items?: StudioHistoryEntry[] }>(getHistoryStorePath(), { items: [] });
  const items = Array.isArray(data.items) ? data.items : [];
  return items
    .map((entry) => ({
      ...entry,
      outputs: (entry.outputs || []).filter((o) => Boolean(resolveSafeStudioAssetPath(o.asset_file))),
    }))
    .filter((entry) => entry.outputs.length > 0);
}

function writeHistoryStore(items: StudioHistoryEntry[]): void {
  writeJsonSafe(getHistoryStorePath(), {
    schema_version: "1.2.0",
    updated_at: nowStr(),
    items: items.slice(0, MAX_STORED_HISTORY),
  });
}

function appendHistoryEntry(entry: StudioHistoryEntry): void {
  const items = readHistoryStore();
  const filtered = items.filter((i) => i.id !== entry.id);
  filtered.unshift(entry);
  writeHistoryStore(filtered);
}

export function deleteHistoryEntry(id: string): { ok: boolean; deleted: boolean } {
  const items = readHistoryStore();
  const target = items.find((i) => i.id === id);
  if (!target) return { ok: true, deleted: false };
  const remaining = items.filter((i) => i.id !== id);
  writeHistoryStore(remaining);
  const jobDir = path.resolve(getStudioWorkspaceDir(), "jobs", target.job_id);
  const wsJobsRoot = path.resolve(getStudioWorkspaceDir(), "jobs");
  if (jobDir.startsWith(wsJobsRoot + path.sep) && fs.existsSync(jobDir)) {
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {}
  }
  return { ok: true, deleted: true };
}

function sanitizeFreeText(val: unknown, maxLen = 600): string {
  if (typeof val !== "string") return "";
  return val
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function sanitizeColorHex(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const s = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  return null;
}

function normalizeCustomizations(raw: Partial<StudioCustomizations> | undefined): StudioCustomizations {
  const src = raw && typeof raw === "object" ? raw : {};
  const str = (k: keyof StudioCustomizations, fb: string): string => {
    const v = src[k];
    return typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : fb;
  };
  const arr = (k: keyof StudioCustomizations, fb: string[]): string[] => {
    const v = src[k];
    if (!Array.isArray(v)) return fb;
    const clean = v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 12);
    return clean.length > 0 ? clean : fb;
  };
  return {
    imageType: str("imageType", DEFAULT_STUDIO_CUSTOMIZATIONS.imageType),
    pose: str("pose", DEFAULT_STUDIO_CUSTOMIZATIONS.pose),
    handPose: str("handPose", DEFAULT_STUDIO_CUSTOMIZATIONS.handPose),
    handsHoldingObject: str("handsHoldingObject", DEFAULT_STUDIO_CUSTOMIZATIONS.handsHoldingObject),
    emotion: str("emotion", DEFAULT_STUDIO_CUSTOMIZATIONS.emotion),
    makeUpModel: str("makeUpModel", DEFAULT_STUDIO_CUSTOMIZATIONS.makeUpModel),
    background: str("background", DEFAULT_STUDIO_CUSTOMIZATIONS.background),
    backgroundImage: typeof src.backgroundImage === "string" && src.backgroundImage.trim() ? src.backgroundImage : null,
    weather: str("weather", DEFAULT_STUDIO_CUSTOMIZATIONS.weather),
    timing: str("timing", DEFAULT_STUDIO_CUSTOMIZATIONS.timing),
    lighting: str("lighting", DEFAULT_STUDIO_CUSTOMIZATIONS.lighting),
    lightingBalance: str("lightingBalance", DEFAULT_STUDIO_CUSTOMIZATIONS.lightingBalance),
    neckAccessories: str("neckAccessories", DEFAULT_STUDIO_CUSTOMIZATIONS.neckAccessories),
    handAccessories: str("handAccessories", DEFAULT_STUDIO_CUSTOMIZATIONS.handAccessories),
    footAccessories: str("footAccessories", DEFAULT_STUDIO_CUSTOMIZATIONS.footAccessories),
    hairAccessories: arr("hairAccessories", DEFAULT_STUDIO_CUSTOMIZATIONS.hairAccessories),
    earAccessories: arr("earAccessories", DEFAULT_STUDIO_CUSTOMIZATIONS.earAccessories),
    sleeveLength: str("sleeveLength", DEFAULT_STUDIO_CUSTOMIZATIONS.sleeveLength),
    garmentLength: str("garmentLength", DEFAULT_STUDIO_CUSTOMIZATIONS.garmentLength),
    decorAccessories: arr("decorAccessories", DEFAULT_STUDIO_CUSTOMIZATIONS.decorAccessories),
    hairColor: str("hairColor", DEFAULT_STUDIO_CUSTOMIZATIONS.hairColor),
    hairStyle: str("hairStyle", DEFAULT_STUDIO_CUSTOMIZATIONS.hairStyle),
    gazeDirection: str("gazeDirection", DEFAULT_STUDIO_CUSTOMIZATIONS.gazeDirection),
    cameraAngle: str("cameraAngle", DEFAULT_STUDIO_CUSTOMIZATIONS.cameraAngle),
    aspectRatio: str("aspectRatio", DEFAULT_STUDIO_CUSTOMIZATIONS.aspectRatio),
    specialEffects: str("specialEffects", DEFAULT_STUDIO_CUSTOMIZATIONS.specialEffects),
    imageQuality: arr("imageQuality", DEFAULT_STUDIO_CUSTOMIZATIONS.imageQuality),
    prompt: sanitizeFreeText(src.prompt, 800),
    materialImage: typeof src.materialImage === "string" && src.materialImage.trim() ? src.materialImage : null,
    changeColor: sanitizeColorHex(src.changeColor),
  };
}

function scanJobOutputImages(jobDir: string, jobId: string, kind: StudioJobKind): StudioOutputImage[] {
  if (!fs.existsSync(jobDir)) return [];
  const entries = fs.readdirSync(jobDir);
  const outputs: StudioOutputImage[] = [];

  for (const name of entries) {
    if (name.startsWith("in_") || name.endsWith(".tmp")) continue;
    const ext = path.extname(name).toLowerCase();
    if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) continue;
    if (kind === "separate" && !/^output_outfit/i.test(name)) continue;
    if (kind === "generate" && !/^concept_\d+/i.test(name)) continue;

    const abs = path.join(jobDir, name);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size < 1024) continue;
      const head = Buffer.alloc(16);
      const fd = fs.openSync(abs, "r");
      fs.readSync(fd, head, 0, 16, 0);
      fs.closeSync(fd);
      const fmt = detectImageFormat(head);
      if (!fmt) continue;

      const relFile = `jobs/${jobId}/${name}`;
      let label = "Trang phục đã tách";
      let styleId: string | undefined;
      let shotIndex = 1;
      if (kind === "generate") {
        const m = name.match(/concept_(\d+)/i);
        shotIndex = m ? Math.max(1, parseInt(m[1], 10)) : outputs.length + 1;
        const style = STUDIO_CONCEPT_STYLES[(shotIndex - 1) % STUDIO_CONCEPT_STYLES.length];
        label = `Ảnh ${shotIndex} · ${style.labelVi}`;
        styleId = style.id;
      }

      outputs.push({
        id: `${jobId}-${name}`,
        shot_index: shotIndex,
        label,
        style_id: styleId,
        asset_file: relFile,
        url: buildAssetUrl(relFile),
        mime: fmt.mime,
        size_bytes: stat.size,
      });
    } catch {}
  }

  outputs.sort((a, b) => (a.shot_index || 0) - (b.shot_index || 0));
  return outputs;
}

/**
 * Extracts a single verified image buffer produced inside a shot working directory
 * (checking expected path, result.json, directory images, and stdout/last_msg paths).
 */
function harvestSingleShotImageBuffer(params: {
  shotDir: string;
  expectedDest: string;
  stdout: string;
  lastMsgPath: string;
}): { buf: Buffer; ext: string; mime: string } | null {
  const { shotDir, expectedDest, stdout, lastMsgPath } = params;
  const candidates: string[] = [expectedDest];

  const resultJsonPath = path.join(shotDir, "result.json");
  if (fs.existsSync(resultJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(resultJsonPath, "utf-8"));
      if (typeof parsed?.output_path === "string") candidates.push(parsed.output_path);
      if (typeof parsed?.generated_src === "string") candidates.push(parsed.generated_src);
      if (Array.isArray(parsed?.files)) {
        for (const f of parsed.files) {
          if (typeof f === "string") candidates.push(f);
          else if (typeof f?.path === "string") candidates.push(f.path);
          else if (typeof f?.source_path === "string") candidates.push(f.source_path);
        }
      }
    } catch {}
  }

  let combinedText = stdout || "";
  if (fs.existsSync(lastMsgPath)) {
    try {
      combinedText += "\n" + fs.readFileSync(lastMsgPath, "utf-8");
    } catch {}
  }

  try {
    for (const f of fs.readdirSync(shotDir)) {
      if (f.startsWith("in_") || f.endsWith(".tmp")) continue;
      if (/\.(?:png|jpe?g|webp)$/i.test(f)) {
        candidates.push(path.join(shotDir, f));
      }
    }
  } catch {}

  const pathRx = /([A-Za-z]:[\\/][^"'\r\n<>|*?]+\.(?:png|jpe?g|webp))/gi;
  let m: RegExpExecArray | null;
  while ((m = pathRx.exec(combinedText)) !== null) {
    const p = m[1].trim();
    if (!path.basename(p).toLowerCase().startsWith("in_")) {
      candidates.push(p);
    }
  }

  const seen = new Set<string>();
  for (const rawPath of candidates) {
    if (!rawPath) continue;
    const abs = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(shotDir, rawPath);
    const norm = abs.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (path.basename(abs).toLowerCase().startsWith("in_")) continue;
    if (!fs.existsSync(abs)) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size < 1024) continue;
      const buf = fs.readFileSync(abs);
      const fmt = detectImageFormat(buf);
      if (fmt) return { buf, ext: fmt.ext, mime: fmt.mime };
    } catch {}
  }
  return null;
}

function buildFashionBriefText(
  c: StudioCustomizations,
  flags: {
    hasOriginalModel: boolean;
    hasSeparatedOutfit: boolean;
    hasNewModel: boolean;
    hasMaterial: boolean;
    hasBackground: boolean;
    multiModelMode?: boolean;
  }
): string {
  const lines: string[] = [];

  if (flags.hasNewModel && flags.hasSeparatedOutfit) {
    lines.push(
      "TASK TYPE: HIGH-FIDELITY VIRTUAL TRY-ON FASHION PHOTOGRAPH.",
      "ULTRA-CRITICAL RULES (FOLLOW WITH 100% PRECISION):",
      "1. ABSOLUTE FACE & IDENTITY PRESERVATION: Preserve the exact face, identity, facial features, skin tone, hair, and expression of the model from IMAGE #1 (NEW MODEL) 100% identically.",
      "2. ABSOLUTE GARMENT PRESERVATION: Transfer the exact outfit/clothing from IMAGE #2 (SEPARATED OUTFIT) onto the model. Preserve exact cut, seams, silhouette, fabric texture, buttons, belt, pattern, and construction.",
      flags.multiModelMode
        ? "3. BODY & POSE INTEGRITY: Maintain this specific model photo's natural proportions, framing harmony, and realistic garment drape."
        : "3. BODY & POSE INTEGRITY: Maintain realistic proportions and natural drape of the garment on the model.",
      "4. SEAMLESS STUDIO INTEGRATION: Ultra-realistic editorial fashion photography clarity with natural lighting and realistic fabric folds."
    );
  } else if (flags.hasOriginalModel && flags.hasSeparatedOutfit) {
    lines.push(
      "TASK TYPE: FASHION PHOTOSHOOT RE-STYLING WITH PRESERVED MODEL & OUTFIT.",
      "Preserve the person's exact face and identity from IMAGE #1 (ORIGINAL MODEL) wearing the exact outfit from IMAGE #2 (SEPARATED OUTFIT), rendered as a new ultra-realistic high-end fashion photograph."
    );
  } else {
    lines.push(
      "TASK TYPE: HIGH-END STUDIO FASHION PHOTOSHOOT.",
      "Preserve the person's exact face, identity, and outfit from IMAGE #1 (MODEL REFERENCE), rendered as a new ultra-realistic high-end fashion photograph."
    );
  }

  if (flags.hasMaterial && c.changeColor) {
    lines.push(
      `CRITICAL OUTFIT MODIFICATION: Replace the fabric texture/pattern of the outfit using the MATERIAL SWATCH reference image, while ensuring the dominant color of the outfit is ${c.changeColor}. Preserve the outfit's exact cut and silhouette.`
    );
  } else if (flags.hasMaterial) {
    lines.push(
      "CRITICAL OUTFIT MODIFICATION: Replace the fabric texture and pattern of the outfit using the MATERIAL SWATCH reference image while preserving the exact cut, fit, and construction details."
    );
  } else if (c.changeColor) {
    lines.push(
      `CRITICAL OUTFIT MODIFICATION: Recolor the outfit to ${c.changeColor} while preserving original fabric weave, folds, texture, and construction details.`
    );
  }

  if (c.sleeveLength !== "none") {
    lines.push(`Sleeve Length Modification: ${resolveOptionPromptEn("sleeveLength", c.sleeveLength)}.`);
  }
  if (c.garmentLength !== "none") {
    lines.push(`Garment Length Modification: ${resolveOptionPromptEn("garmentLength", c.garmentLength)}.`);
  }

  const addSingle = (label: string, key: keyof StudioCustomizations, skipValues = ["none", "default"]) => {
    const val = String(c[key] || "");
    if (!val || skipValues.includes(val)) return;
    lines.push(`${label}: ${resolveOptionPromptEn(key, val)}.`);
  };
  const addMulti = (label: string, key: keyof StudioCustomizations) => {
    const vals = Array.isArray(c[key]) ? (c[key] as string[]).filter((x) => x && x !== "none") : [];
    if (vals.length === 0) return;
    lines.push(`${label}: ${vals.map((v) => resolveOptionPromptEn(key, v)).join(", ")}.`);
  };

  addSingle("Image Type", "imageType", ["none"]);
  addSingle("Pose", "pose", ["none"]);
  addSingle("Hand Pose", "handPose");
  addSingle("Hands Holding Object", "handsHoldingObject");
  addSingle("Emotion / Vibe", "emotion");
  addSingle("Makeup Style", "makeUpModel");

  if (flags.hasBackground) {
    lines.push(
      "CRITICAL BACKGROUND INSTRUCTION: Use the dedicated BACKGROUND reference image as the exact scene for the photograph. Integrate the model seamlessly with matching lighting, shadows, perspective, and color temperature. Ignore conflicting text background defaults."
    );
  } else {
    addSingle("Background Scene", "background", ["none"]);
  }

  addSingle("Weather", "weather");
  addSingle("Time of Day", "timing");
  addSingle("Lighting Style", "lighting");
  addSingle("Lighting Balance", "lightingBalance");
  addSingle("Neck Accessories", "neckAccessories");
  addSingle("Hand Accessories", "handAccessories");
  addSingle("Footwear", "footAccessories");
  addMulti("Hair Accessories", "hairAccessories");
  addMulti("Ear Accessories", "earAccessories");
  addMulti("Decor / Scene Props", "decorAccessories");
  addSingle("Hair Color", "hairColor");
  addSingle("Hair Style", "hairStyle");
  addSingle("Gaze Direction", "gazeDirection", ["none"]);
  addSingle("Camera Angle", "cameraAngle", ["none"]);

  if (c.aspectRatio && c.aspectRatio !== "default") {
    lines.push(
      `CRITICAL ASPECT RATIO: Compose and render the final photograph in ${resolveOptionPromptEn("aspectRatio", c.aspectRatio)} aspect ratio.`
    );
  }
  addSingle("Special Photographic Effect", "specialEffects");
  addMulti("Camera / Image Quality Style", "imageQuality");

  if (c.prompt) {
    lines.push(`ADDITIONAL CUSTOM DIRECTION: ${c.prompt}`);
  }

  return lines.join("\n");
}

function getRunningJobsCount(): number {
  return runningJobIds.size;
}

export async function discoverStudioCliProviders(): Promise<StudioCliProviderOption[]> {
  const local = await discoverLocalCliProviders(false);
  const out: StudioCliProviderOption[] = [];

  const agyProv = local.providers.find((p) => p.id === "antigravity");
  if (agyProv) {
    const models: StudioCliModelOption[] =
      agyProv.models.length > 0
        ? agyProv.models.map((m) => ({
            id: m.id,
            label: m.label,
            provider_id: "antigravity",
            provider_name: "Antigravity (Gemini · Claude 5.5)",
            cli_tool: "agy",
            recommended: m.id === "gemini-4-neon-low",
          }))
        : [
            {
              id: "gemini-4-neon-low",
              label: "Gemini 4 Neon (Low)",
              provider_id: "antigravity",
              provider_name: "Antigravity (Gemini · Claude 5.5)",
              cli_tool: "agy",
              recommended: true,
            },
          ];
    const defModel = models.find((m) => m.id === "gemini-4-neon-low")?.id || models[0].id;
    out.push({
      id: "antigravity",
      name: "Antigravity CLI (Google Gemini 4 · Claude 5.5)",
      short_name: "Antigravity (agy)",
      cli_tool: "agy",
      cli_command: "agy",
      cli_installed: agyProv.cli_installed,
      cli_path: agyProv.cli_path,
      status_ok: agyProv.status_ok,
      status_label: agyProv.status_label,
      image_capability: "native_image_gen",
      capability_label: "Tạo ảnh Native · image-generator",
      default_model: defModel,
      models,
    });
  }

  const codexProv = local.providers.find((p) => p.id === "codex");
  if (codexProv) {
    const models: StudioCliModelOption[] =
      codexProv.models.length > 0
        ? codexProv.models.map((m, idx) => ({
            id: m.id,
            label: m.label,
            provider_id: "codex",
            provider_name: "OpenAI Codex",
            cli_tool: "codex",
            recommended: idx === 0,
          }))
        : [
            {
              id: "gpt-6.2-sol",
              label: "GPT-6.2-Sol",
              provider_id: "codex",
              provider_name: "OpenAI Codex",
              cli_tool: "codex",
              recommended: true,
            },
          ];
    const defModel = models.find((m) => /gpt-6\.2-sol/i.test(m.id))?.id || models[0].id;
    out.push({
      id: "codex",
      name: "OpenAI Codex CLI (GPT-6.2 · GPT-6.1 · GPT-6)",
      short_name: "OpenAI Codex (codex)",
      cli_tool: "codex",
      cli_command: "codex",
      cli_installed: codexProv.cli_installed,
      cli_path: codexProv.cli_path,
      status_ok: codexProv.status_ok,
      status_label: codexProv.status_label,
      image_capability: "native_image_gen",
      capability_label: "Tạo ảnh Native · OpenAI image_generation",
      default_model: defModel,
      models,
    });
  }

  const claudeProv = local.providers.find((p) => p.id === "claude");
  if (claudeProv) {
    const models: StudioCliModelOption[] =
      claudeProv.models.length > 0
        ? claudeProv.models.map((m) => ({
            id: m.id,
            label: m.label,
            provider_id: "claude",
            provider_name: "Anthropic Claude Code",
            cli_tool: "claude",
            recommended: m.id === "claude-sonnet-4-6",
          }))
        : [
            {
              id: "claude-sonnet-4-6",
              label: "Claude Sonnet 4.6",
              provider_id: "claude",
              provider_name: "Anthropic Claude Code",
              cli_tool: "claude",
              recommended: true,
            },
          ];
    const defModel = models.find((m) => m.id === "claude-sonnet-4-6")?.id || models[0].id;
    out.push({
      id: "claude",
      name: "Anthropic Claude Code CLI (Opus 4.6 · Sonnet 4.6)",
      short_name: "Claude Code (claude)",
      cli_tool: "claude",
      cli_command: "claude",
      cli_installed: claudeProv.cli_installed,
      cli_path: claudeProv.cli_path,
      status_ok: claudeProv.status_ok,
      status_label: claudeProv.status_label,
      image_capability: "art_director_cli",
      capability_label: "Đạo diễn hình ảnh CLI + Kết xuất ảnh CLI",
      default_model: defModel,
      models,
    });
  }

  return out;
}

export async function getStudioCliStatus(): Promise<{
  cli_ready: boolean;
  live_providers_count: number;
  total_models_count: number;
  cli_tool: StudioCliTool;
  cli_path: string;
  mode_label: string;
  providers: StudioCliProviderOption[];
  default_provider_id: string;
  default_model: string;
  max_new_model_images: number;
  max_concept_count: number;
  available_models: Array<{ id: string; label: string; provider_id: string; cli_tool: StudioCliTool }>;
  active_jobs_count: number;
  company_name: string;
  departments: Array<{ id: string; code: string; name: string; slug: string }>;
}> {
  const providers = await discoverStudioCliProviders();
  const liveProviders = providers.filter((p) => p.status_ok && p.cli_installed);
  const preferred =
    liveProviders.find((p) => p.id === "codex") ||
    liveProviders.find((p) => p.id === "antigravity") ||
    liveProviders[0] ||
    providers[0];

  const cfg = getCompanyConfig();
  const departments = (cfg.departments_registry || []).map((d: any) => ({
    id: String(d.id || ""),
    code: String(d.code || "TK").toUpperCase(),
    name: String(d.name || d.id || ""),
    slug: getDepartmentDataSlug(d),
  }));

  const availableModels = providers.flatMap((p) =>
    p.models.map((m) => ({
      id: m.id,
      label: m.label,
      provider_id: p.id,
      cli_tool: p.cli_tool,
    }))
  );

  return {
    cli_ready: liveProviders.length > 0,
    live_providers_count: liveProviders.length,
    total_models_count: liveProviders.reduce((sum, p) => sum + p.models.length, 0),
    cli_tool: preferred?.cli_tool || "agy",
    cli_path: preferred?.cli_path || "",
    mode_label:
      liveProviders.length > 0
        ? `Đa Hãng Agent CLI (${liveProviders.map((p) => p.cli_command).join(" · ")}) · Không API Key`
        : "Chưa tìm thấy CLI AI nào sẵn sàng trên máy chủ",
    providers,
    default_provider_id: preferred?.id || "antigravity",
    default_model: preferred?.default_model || "gemini-4-neon-low",
    max_new_model_images: MAX_NEW_MODEL_IMAGES,
    max_concept_count: MAX_CONCEPT_COUNT,
    available_models: availableModels,
    active_jobs_count: getRunningJobsCount(),
    company_name: String(cfg.company_name || "Thời Trang Minh Châu"),
    departments,
  };
}

async function resolveSelectedProviderAndModel(
  requestedProviderId?: string,
  requestedModel?: string
): Promise<{
  ok: boolean;
  provider?: StudioCliProviderOption;
  model?: string;
  error?: string;
}> {
  const providers = await discoverStudioCliProviders();
  const liveProviders = providers.filter((p) => p.status_ok && p.cli_installed);
  if (liveProviders.length === 0) {
    return {
      ok: false,
      error: "Không tìm thấy CLI AI nào đang sẵn sàng (codex / agy / claude) trên máy chủ.",
    };
  }

  let selected: StudioCliProviderOption | undefined;
  if (requestedProviderId) {
    const cleanProv = requestedProviderId.trim().toLowerCase();
    selected = providers.find(
      (p) => p.id.toLowerCase() === cleanProv || p.cli_tool.toLowerCase() === cleanProv
    );
    if (!selected) {
      return { ok: false, error: `Không tìm thấy hãng CLI "${requestedProviderId}".` };
    }
    if (!selected.cli_installed || !selected.status_ok) {
      return {
        ok: false,
        error: `Hãng ${selected.name} chưa sẵn sàng trên máy (${selected.status_label}).`,
      };
    }
  } else if (requestedModel) {
    const cleanMod = requestedModel.trim().toLowerCase();
    selected = liveProviders.find((p) => p.models.some((m) => m.id.toLowerCase() === cleanMod));
  }

  if (!selected) {
    selected =
      liveProviders.find((p) => p.id === "codex") ||
      liveProviders.find((p) => p.id === "antigravity") ||
      liveProviders[0];
  }

  const rawModel = (requestedModel || "").trim();
  let resolvedModel = rawModel || selected.default_model;
  if (selected.cli_tool === "agy") {
    resolvedModel = resolveAgyCliModel(resolvedModel, "low");
  } else if (selected.cli_tool === "codex") {
    resolvedModel = resolveCodexCliModel(resolvedModel) || selected.default_model;
  } else if (selected.cli_tool === "claude") {
    const exact = selected.models.find((m) => m.id.toLowerCase() === resolvedModel.toLowerCase());
    resolvedModel = exact ? exact.id : selected.default_model;
  }

  return { ok: true, provider: selected, model: resolvedModel };
}

export function getStudioJobStatus(jobId: string): StudioJobRecord | null {
  const jobs = readJobsStore();
  const job = jobs.find((j) => j.job_id === jobId);
  if (!job) return null;

  const jobDir = path.join(getStudioWorkspaceDir(), "jobs", job.job_id);
  if (job.status === "RUNNING") {
    const isTrackedRunning = runningJobIds.has(job.job_id);
    if (!isTrackedRunning) {
      const liveOutputs = scanJobOutputImages(jobDir, job.job_id, job.kind);
      if (!job.pid || !isPidAlive(job.pid)) {
        if (liveOutputs.length > 0) {
          job.status = "COMPLETED";
          job.outputs = liveOutputs;
          job.completed_count = liveOutputs.length;
          job.finished_at = nowStr();
          job.stage_message = `Hoàn tất (${liveOutputs.length} ảnh đã lưu).`;
        } else {
          job.status = "FAILED";
          job.finished_at = nowStr();
          job.error = "Tiến trình CLI đã dừng trước khi ghi ảnh (có thể do hệ thống vừa khởi động lại).";
          job.stage_message = "Gián đoạn tiến trình CLI";
        }
        upsertJob(job);
      }
    }
  }
  return job;
}

export function listRecentStudioJobs(limit = 15): StudioJobRecord[] {
  return readJobsStore().slice(0, limit);
}

export function cancelStudioJob(jobId: string): { ok: boolean; cancelled: boolean; message: string } {
  const jobs = readJobsStore();
  const job = jobs.find((j) => j.job_id === jobId);
  if (!job) {
    return { ok: false, cancelled: false, message: "Không tìm thấy phiên Studio." };
  }
  if (job.status === "COMPLETED" || job.status === "FAILED" || job.status === "CANCELLED") {
    return { ok: true, cancelled: false, message: `Phiên đã ở trạng thái ${job.status}.` };
  }
  cancelledJobs.add(jobId);
  const workers = activeJobWorkers.get(jobId);
  if (workers) {
    for (const child of workers) {
      killProcessTree(child, child.pid);
    }
    activeJobWorkers.delete(jobId);
  } else if (job.pid) {
    killProcessTree(undefined, job.pid);
  }
  runningJobIds.delete(jobId);

  job.status = "CANCELLED";
  job.finished_at = nowStr();
  job.stage_message = "Đã hủy theo yêu cầu của Chủ tịch.";
  job.error = "Phiên đã được hủy.";
  upsertJob(job);

  return { ok: true, cancelled: true, message: "Đã dừng toàn bộ tiến trình Agent CLI Studio." };
}

/**
 * Runs a single isolated CLI image-generation shot in its own working directory.
 * Returns verified raster image bytes (magic-bytes validated) or an error message.
 */
async function runSingleCliShot(params: {
  jobId: string;
  provider: StudioCliProviderOption;
  model: string;
  shotDir: string;
  expectedDest: string;
  prompt: string;
  inputImagePaths: string[];
}): Promise<{ ok: true; buf: Buffer; ext: string; mime: string } | { ok: false; error: string; cancelled?: boolean }> {
  const { jobId, provider, model, shotDir, expectedDest, prompt, inputImagePaths } = params;
  if (cancelledJobs.has(jobId)) {
    return { ok: false, cancelled: true, error: "Cancelled" };
  }

  fs.mkdirSync(shotDir, { recursive: true });
  const promptFilePath = path.join(shotDir, "studio_prompt.txt");
  const lastMsgPath = path.join(shotDir, "codex_last_msg.txt");
  fs.writeFileSync(promptFilePath, prompt, "utf-8");

  let spawnCmd = provider.cli_path;
  let spawnArgs: string[] = [];
  let stdinPayload: string | null = null;
  const childEnv: NodeJS.ProcessEnv = { ...process.env };

  if (provider.cli_tool === "agy") {
    const shortDirective =
      `Execute the fashion studio image task written in "${promptFilePath}" immediately using the built-in image-generator subagent. ` +
      `Do NOT inspect repository files, AGENTS.md, or git. Follow every step in that file and write result.json inside "${shotDir}".`;
    spawnArgs = [
      "--model",
      model,
      "--disable-slash-commands",
      "--dangerously-skip-permissions",
      "--output-format",
      "text",
      `--print=${shortDirective}`,
    ];
  } else if (provider.cli_tool === "codex") {
    const codexArgs = [
      "exec",
      "--skip-git-repo-check",
      "--sandbox",
      "danger-full-access",
      "-m",
      model,
      "-c",
      "model_reasoning_effort=low",
      "-c",
      "features.image_generation=true",
      "-o",
      lastMsgPath,
    ];
    for (const imgPath of inputImagePaths) {
      if (imgPath && fs.existsSync(imgPath)) {
        codexArgs.push("-i", imgPath);
      }
    }
    codexArgs.push("-");
    const isCmd = /\.cmd$/i.test(provider.cli_path);
    spawnCmd = isCmd ? "cmd.exe" : provider.cli_path;
    spawnArgs = isCmd ? ["/c", provider.cli_path, ...codexArgs] : codexArgs;
    stdinPayload = prompt;
  } else {
    delete childEnv.ANTHROPIC_API_KEY;
    const claudeArgs = [
      "-p",
      "--output-format",
      "text",
      "--model",
      model,
      "--dangerously-skip-permissions",
    ];
    const isCmd = /\.cmd$/i.test(provider.cli_path);
    spawnCmd = isCmd ? "cmd.exe" : provider.cli_path;
    spawnArgs = isCmd ? ["/c", provider.cli_path, ...claudeArgs] : claudeArgs;
    stdinPayload = prompt;
  }

  return await new Promise((resolve) => {
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: shotDir,
      env: childEnv,
      shell: false,
      windowsHide: true,
    });
    registerWorkerChild(jobId, child);

    if (stdinPayload !== null) {
      try {
        child.stdin?.write(stdinPayload, "utf-8");
        child.stdin?.end();
      } catch {}
    }

    let stdout = "";
    let stderr = "";
    let settled = false;

    const cleanupTemp = () => {
      try { if (fs.existsSync(promptFilePath)) fs.unlinkSync(promptFilePath); } catch {}
      try { if (fs.existsSync(lastMsgPath)) fs.unlinkSync(lastMsgPath); } catch {}
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killProcessTree(child, child.pid);
      unregisterWorkerChild(jobId, child);
      const harvested = harvestSingleShotImageBuffer({ shotDir, expectedDest, stdout, lastMsgPath });
      cleanupTemp();
      if (harvested) {
        resolve({ ok: true, ...harvested });
      } else {
        resolve({ ok: false, error: `Timeout sau ${Math.round(SINGLE_SHOT_TIMEOUT_MS / 1000)}s.` });
      }
    }, SINGLE_SHOT_TIMEOUT_MS);

    child.stdout?.on("data", (d) => { stdout += d.toString("utf-8"); });
    child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unregisterWorkerChild(jobId, child);
      cleanupTemp();
      resolve({ ok: false, error: `Lỗi khởi chạy ${provider.cli_command}: ${err.message}` });
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unregisterWorkerChild(jobId, child);

      if (cancelledJobs.has(jobId)) {
        cleanupTemp();
        resolve({ ok: false, cancelled: true, error: "Cancelled" });
        return;
      }

      const harvested = harvestSingleShotImageBuffer({ shotDir, expectedDest, stdout, lastMsgPath });
      if (harvested) {
        cleanupTemp();
        resolve({ ok: true, ...harvested });
      } else {
        const lastMsg = fs.existsSync(lastMsgPath) ? fs.readFileSync(lastMsgPath, "utf-8").trim().slice(-240) : "";
        cleanupTemp();
        resolve({
          ok: false,
          error: (lastMsg || stderr || stdout || `CLI exit ${code} (chưa trả về tệp ảnh)`).trim().slice(-280),
        });
      }
    });
  });
}

function buildSeparatePromptForTool(params: {
  cliTool: StudioCliTool;
  inputPath: string;
  destPath: string;
  resultJsonPath: string;
  fallbackRenderHint?: string;
}): string {
  const { cliTool, inputPath, destPath, resultJsonPath, fallbackRenderHint } = params;
  const coreTask =
    `Isolate ONLY the complete clothing/outfit worn by the person in the reference image onto a pure, solid, seamless studio white background (clean ghost-mannequin / studio ecommerce apparel product presentation). Completely remove the human model (no face, no head, no skin, no hands, no legs, no background scenery). Preserve 100% of the garment's exact silhouette, fabric weave/texture, colors, stitching, pleats, belt, collar, and buttons in ultra-crisp high resolution.`;

  if (cliTool === "codex") {
    return [
      "STUDIO MODULE 1: SEPARATE OUTFIT FROM ATTACHED MODEL PHOTO (OPENAI CODEX CLI · NATIVE IMAGE GENERATION · NO API KEY)",
      `Reference input model image (attached via -i): ${inputPath}`,
      `Required output destination path: ${destPath}`,
      `Required manifest JSON path: ${resultJsonPath}`,
      "",
      "INSTRUCTIONS (EXECUTE IMMEDIATELY, DO NOT INSPECT REPO OR GIT FILES):",
      `1. Call your built-in image_generation tool using the attached reference image to generate the isolated outfit:`,
      `   "${coreTask}"`,
      `2. Save or copy the generated image file to exact destination "${destPath}".`,
      `3. Write JSON to "${resultJsonPath}": {"ok": true, "files": ["${destPath.replace(/\\/g, "/")}"]}`,
      `4. Reply concisely with the same JSON.`,
    ].join("\n");
  }

  if (cliTool === "claude") {
    return [
      "STUDIO MODULE 1: FASHION ART DIRECTOR + CLI IMAGE SEPARATION (CLAUDE CODE CLI · NO API KEY)",
      `Reference input model image path: ${inputPath}`,
      `Required output destination path: ${destPath}`,
      `Required manifest JSON path: ${resultJsonPath}`,
      "",
      "INSTRUCTIONS (EXECUTE IMMEDIATELY, DO NOT INSPECT WORKSPACE REPOS):",
      `1. Read/inspect the reference fashion photo at "${inputPath}" carefully.`,
      `2. Craft a precision isolation prompt preserving every garment detail: "${coreTask}"`,
      `3. Generate the isolated outfit image file and save it to exact path "${destPath}" using any available image-generation MCP tool OR by invoking the local native image-gen CLI (${fallbackRenderHint || "codex exec or agy"}) via Bash/PowerShell without using any API key.`,
      `4. Verify "${destPath}" exists (> 10KB), write JSON to "${resultJsonPath}": {"ok": true, "files": ["${destPath.replace(/\\/g, "/")}"]}, and reply concisely.`,
    ].join("\n");
  }

  return [
    "STUDIO MODULE 1: SEPARATE OUTFIT FROM MODEL PHOTO (ANTIGRAVITY CLI · NATIVE image-generator · NO API KEY)",
    `Reference input model image path: ${inputPath}`,
    `Required output destination path: ${destPath}`,
    `Required manifest JSON path: ${resultJsonPath}`,
    "",
    "INSTRUCTIONS (EXECUTE IMMEDIATELY, DO NOT READ REPO FILES):",
    `1. Call invoke_subagent with TypeName="image-generator" and Role="Fashion Outfit Isolator".`,
    `   Provide the exact reference image path "${inputPath}" and instruct it:`,
    `   "${coreTask}"`,
    `2. Once image-generator replies with its generated image path, copy that exact generated image file to "${destPath}" (using PowerShell Copy-Item -Force).`,
    `3. Write JSON to "${resultJsonPath}": {"ok": true, "files": ["${destPath.replace(/\\/g, "/")}"], "generated_src": "<exact path from image-generator>"}`,
    `4. Reply concisely with the same JSON.`,
  ].join("\n");
}

function buildSingleShotPhotoshootPrompt(params: {
  cliTool: StudioCliTool;
  shotIndex: number;
  totalShots: number;
  destPath: string;
  resultJsonPath: string;
  refLines: string[];
  baseBrief: string;
  styleDirective: string;
  fallbackRenderHint?: string;
}): string {
  const { cliTool, shotIndex, totalShots, destPath, resultJsonPath, refLines, baseBrief, styleDirective, fallbackRenderHint } = params;

  if (cliTool === "codex") {
    return [
      `STUDIO MODULE 2: VIRTUAL FASHION PHOTOSHOOT & TRY-ON (SHOT ${shotIndex}/${totalShots} · OPENAI CODEX CLI · NATIVE IMAGE GENERATION · NO API KEY)`,
      `Required output destination path: ${destPath}`,
      `Manifest file: ${resultJsonPath}`,
      "",
      "ATTACHED REFERENCE IMAGES (in exact -i attachment order):",
      ...refLines,
      "",
      "CORE PHOTOGRAPHY & TRY-ON REQUIREMENTS:",
      baseBrief,
      "",
      `SHOT ${shotIndex} ARTISTIC DIRECTION: ${styleDirective}`,
      "",
      "EXECUTION STEPS (DO NOT INSPECT WORKSPACE/GIT FILES — RUN IMMEDIATELY):",
      `1. Call your built-in image_generation tool using ALL attached reference images above following every core requirement and shot direction.`,
      `2. Save or copy the generated image file to exact destination "${destPath}".`,
      `3. Write manifest JSON to "${resultJsonPath}": {"ok": true, "files": ["${destPath.replace(/\\/g, "/")}"]}.`,
      `4. Reply concisely with the same JSON.`,
    ].join("\n");
  }

  if (cliTool === "claude") {
    return [
      `STUDIO MODULE 2: FASHION ART DIRECTOR + VIRTUAL PHOTOSHOOT (SHOT ${shotIndex}/${totalShots} · CLAUDE CODE CLI · NO API KEY)`,
      `Required output destination path: ${destPath}`,
      `Manifest file: ${resultJsonPath}`,
      "",
      "REFERENCE IMAGE FILES ON DISK:",
      ...refLines,
      "",
      "CORE PHOTOGRAPHY & TRY-ON REQUIREMENTS:",
      baseBrief,
      "",
      `SHOT ${shotIndex} ARTISTIC DIRECTION: ${styleDirective}`,
      "",
      "EXECUTION STEPS (DO NOT INSPECT WORKSPACE REPOS — RUN IMMEDIATELY):",
      `1. Read/inspect all reference images listed above to capture exact facial identity, fabric texture, color, silhouette, and details.`,
      `2. Render this single fashion photograph using any available image-gen MCP tool OR by invoking the local native image-gen CLI (${fallbackRenderHint || "codex exec or agy"}) via Bash/PowerShell with ZERO API keys, saving the final image to "${destPath}".`,
      `3. Verify "${destPath}" exists (> 10KB), write JSON manifest to "${resultJsonPath}", and reply concisely.`,
    ].join("\n");
  }

  return [
    `STUDIO MODULE 2: VIRTUAL FASHION PHOTOSHOOT & TRY-ON (SHOT ${shotIndex}/${totalShots} · ANTIGRAVITY CLI · NATIVE image-generator · NO API KEY)`,
    `Required output destination path: ${destPath}`,
    `Manifest file: ${resultJsonPath}`,
    "",
    "REFERENCE IMAGE FILES ON DISK (PASS ALL OF THESE EXACT PATHS TO image-generator):",
    ...refLines,
    "",
    "CORE PHOTOGRAPHY & TRY-ON REQUIREMENTS:",
    baseBrief,
    "",
    `SHOT ${shotIndex} ARTISTIC DIRECTION: ${styleDirective}`,
    "",
    "EXECUTION STEPS (DO NOT READ WORKSPACE/REPO FILES — RUN IMMEDIATELY):",
    `1. Call invoke_subagent with TypeName="image-generator" and Role="Fashion Studio Photographer #${shotIndex}". Pass ALL reference image paths listed above + ALL core requirements + the Shot ${shotIndex} direction.`,
    `2. Once image-generator replies with its saved image path, copy that exact file using PowerShell Copy-Item -Force to "${destPath}".`,
    `3. Write manifest JSON to "${resultJsonPath}": {"ok": true, "files": ["${destPath.replace(/\\/g, "/")}"], "generated_src": "<exact path from image-generator>"}.`,
    `4. Reply concisely with the same JSON.`,
  ].join("\n");
}

async function buildClaudeRenderHint(): Promise<string> {
  const [codexBin, agyBin] = await Promise.all([
    findCliBinary(["codex"]),
    findCliBinary(["agy", "antigravity"]),
  ]);
  const parts: string[] = [];
  if (codexBin.installed) {
    parts.push(`"${codexBin.path}" exec --skip-git-repo-check --sandbox danger-full-access -m gpt-6.2-sol -c features.image_generation=true -i <ref_images...>`);
  }
  if (agyBin.installed) {
    parts.push(`"${agyBin.path}" --model gemini-4-neon-low --disable-slash-commands --dangerously-skip-permissions --print=...`);
  }
  return parts.join(" OR ") || "codex exec or agy";
}

export async function startSeparateOutfitJob(params: {
  image: string;
  provider_id?: string;
  model?: string;
}): Promise<{ ok: boolean; job?: StudioJobRecord; error?: string; statusCode?: number }> {
  if (getRunningJobsCount() >= MAX_CONCURRENT_JOBS) {
    return {
      ok: false,
      statusCode: 429,
      error: `Đang có ${MAX_CONCURRENT_JOBS} phiên Studio chạy song song. Vui lòng đợi 1 phiên hoàn tất hoặc bấm Hủy.`,
    };
  }

  const resolved = await resolveSelectedProviderAndModel(params.provider_id, params.model);
  if (!resolved.ok || !resolved.provider || !resolved.model) {
    return { ok: false, statusCode: 503, error: resolved.error || "CLI AI chưa sẵn sàng." };
  }
  const { provider, model } = resolved;

  const jobId = `STJ-SEP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
  const jobDir = path.join(getStudioWorkspaceDir(), "jobs", jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  let inputPath = "";
  try {
    inputPath = saveIncomingImageToDisk(params.image, jobDir, "in_original_model");
  } catch (err) {
    try { fs.rmSync(jobDir, { recursive: true, force: true }); } catch {}
    return { ok: false, statusCode: 400, error: err instanceof Error ? err.message : String(err) };
  }

  const job: StudioJobRecord = {
    job_id: jobId,
    kind: "separate",
    status: "RUNNING",
    provider_id: provider.id,
    provider_name: provider.short_name,
    cli_tool: provider.cli_tool,
    model,
    concept_count: 1,
    completed_count: 0,
    stage_message: `${provider.short_name} (${model}) đang tách trang phục...`,
    created_at: nowStr(),
    started_at: nowStr(),
    outputs: [],
    input_summary: {
      has_original_model: true,
      has_separated_outfit: false,
      has_new_model: false,
      new_model_count: 0,
      has_material: false,
      has_background_image: false,
    },
  };
  upsertJob(job);
  runningJobIds.add(jobId);

  // Launch async background execution
  (async () => {
    const t0 = Date.now();
    try {
      const shotDir = path.join(jobDir, "shot_1");
      const outExt = provider.cli_tool === "codex" ? "png" : "jpg";
      const expectedDest = path.join(shotDir, `output_outfit.${outExt}`);
      const resultJsonPath = path.join(shotDir, "result.json");
      const fallbackHint = provider.cli_tool === "claude" ? await buildClaudeRenderHint() : undefined;
      const prompt = buildSeparatePromptForTool({
        cliTool: provider.cli_tool,
        inputPath,
        destPath: expectedDest,
        resultJsonPath,
        fallbackRenderHint: fallbackHint,
      });

      const res = await runSingleCliShot({
        jobId,
        provider,
        model,
        shotDir,
        expectedDest,
        prompt,
        inputImagePaths: [inputPath],
      });

      const fresh = readJobsStore().find((j) => j.job_id === jobId) || job;
      fresh.finished_at = nowStr();
      fresh.elapsed_ms = Date.now() - t0;

      if (cancelledJobs.has(jobId) || fresh.status === "CANCELLED") {
        cancelledJobs.delete(jobId);
        fresh.status = "CANCELLED";
        fresh.stage_message = "Đã hủy theo yêu cầu.";
        upsertJob(fresh);
        return;
      }

      if (res.ok) {
        const finalName = `output_outfit.${res.ext}`;
        const finalAbs = path.join(jobDir, finalName);
        writeBufferAtomic(finalAbs, res.buf);
        const relFile = `jobs/${jobId}/${finalName}`;
        const outputObj: StudioOutputImage = {
          id: `${jobId}-${finalName}`,
          shot_index: 1,
          label: "Trang phục đã tách",
          asset_file: relFile,
          url: buildAssetUrl(relFile),
          mime: res.mime,
          size_bytes: res.buf.length,
        };
        fresh.status = "COMPLETED";
        fresh.outputs = [outputObj];
        fresh.completed_count = 1;
        fresh.error = undefined;
        fresh.stage_message = `Đã tách xong trang phục (${Math.round(fresh.elapsed_ms / 1000)}s · ${fresh.cli_tool}/${fresh.model}).`;
        upsertJob(fresh);

        appendHistoryEntry({
          id: `HIST-${jobId}`,
          job_id: jobId,
          kind: "separate",
          title: "Tách Trang Phục (Module 1)",
          created_at: fresh.finished_at,
          provider_id: fresh.provider_id,
          provider_name: fresh.provider_name,
          cli_tool: fresh.cli_tool,
          model: `${fresh.cli_tool}/${fresh.model}`,
          outputs: [outputObj],
          summary: `${provider.short_name} · Tách trang phục nền trắng studio sạch`,
        });

        try {
          appendActivityLog({
            agent_id: `studio-cli-${fresh.cli_tool}`,
            employee_code: "STUDIO-CLI",
            display_name: `Studio AI (${provider.short_name})`,
            department_id: "orch-thiet-ke",
            department_name: "Studio Thời Trang AI",
            previous_status: "WORKING",
            new_status: "IDLE",
            actor: `Studio AI (${fresh.cli_tool}/${fresh.model})`,
            action_note: `Tách trang phục — 1 ảnh (${Math.round(fresh.elapsed_ms / 1000)}s · ${fresh.cli_tool}/${fresh.model})`,
          });
        } catch {}
      } else {
        fresh.status = "FAILED";
        fresh.error = res.error || "Agent CLI không tạo được ảnh tách trang phục.";
        fresh.stage_message = "Tách trang phục thất bại";
        upsertJob(fresh);
      }

      try { fs.rmSync(shotDir, { recursive: true, force: true }); } catch {}
    } finally {
      runningJobIds.delete(jobId);
      activeJobWorkers.delete(jobId);
    }
  })();

  return { ok: true, job };
}

export async function startGenerateConceptsJob(params: {
  originalModelImage?: string | null;
  separatedOutfitImage?: string | null;
  newModelImage?: string | null;
  newModelImages?: string[] | null;
  customizations?: Partial<StudioCustomizations>;
  conceptCount?: number;
  provider_id?: string;
  model?: string;
  sessionTitle?: string;
}): Promise<{ ok: boolean; job?: StudioJobRecord; error?: string; statusCode?: number }> {
  if (getRunningJobsCount() >= MAX_CONCURRENT_JOBS) {
    return {
      ok: false,
      statusCode: 429,
      error: `Đang có ${MAX_CONCURRENT_JOBS} phiên Studio chạy song song. Vui lòng đợi 1 phiên hoàn tất hoặc bấm Hủy.`,
    };
  }

  // Normalize single legacy `newModelImage` + multi `newModelImages` (up to 8 photos)
  const rawNewModels: string[] = [];
  if (Array.isArray(params.newModelImages)) {
    for (const img of params.newModelImages) {
      if (typeof img === "string" && img.trim()) rawNewModels.push(img.trim());
    }
  }
  if (rawNewModels.length === 0 && typeof params.newModelImage === "string" && params.newModelImage.trim()) {
    rawNewModels.push(params.newModelImage.trim());
  }
  if (rawNewModels.length > MAX_NEW_MODEL_IMAGES) {
    return {
      ok: false,
      statusCode: 400,
      error: `Mục Người Mẫu Mới hỗ trợ tối đa ${MAX_NEW_MODEL_IMAGES} ảnh mỗi phiên.`,
    };
  }

  if (!params.originalModelImage && rawNewModels.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      error: "Vui lòng tải lên ít nhất 1 ảnh Người Mẫu Gốc hoặc Người Mẫu Mới trước khi chụp Studio.",
    };
  }

  const resolved = await resolveSelectedProviderAndModel(params.provider_id, params.model);
  if (!resolved.ok || !resolved.provider || !resolved.model) {
    return { ok: false, statusCode: 503, error: resolved.error || "CLI AI chưa sẵn sàng." };
  }
  const { provider, model } = resolved;

  const requestedCount = Number(params.conceptCount);
  const conceptCount =
    Number.isFinite(requestedCount) && requestedCount >= 1
      ? Math.min(MAX_CONCEPT_COUNT, Math.max(1, Math.round(requestedCount)))
      : rawNewModels.length >= 2
      ? Math.min(MAX_CONCEPT_COUNT, rawNewModels.length)
      : 2;

  const customizations = normalizeCustomizations(params.customizations);
  const jobId = `STJ-SHOOT-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
  const jobDir = path.join(getStudioWorkspaceDir(), "jobs", jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  let originalModelPath = "";
  let separatedOutfitPath = "";
  const newModelPaths: string[] = [];
  let materialPath = "";
  let backgroundPath = "";

  try {
    if (params.originalModelImage) {
      originalModelPath = saveIncomingImageToDisk(params.originalModelImage, jobDir, "in_original_model");
    }
    if (params.separatedOutfitImage) {
      separatedOutfitPath = saveIncomingImageToDisk(params.separatedOutfitImage, jobDir, "in_separated_outfit");
    }
    for (let i = 0; i < rawNewModels.length; i++) {
      const saved = saveIncomingImageToDisk(rawNewModels[i], jobDir, `in_new_model_${i + 1}`);
      newModelPaths.push(saved);
    }
    if (customizations.materialImage) {
      materialPath = saveIncomingImageToDisk(customizations.materialImage, jobDir, "in_material_swatch");
    }
    if (customizations.backgroundImage) {
      backgroundPath = saveIncomingImageToDisk(customizations.backgroundImage, jobDir, "in_background_scene");
    }
  } catch (err) {
    try { fs.rmSync(jobDir, { recursive: true, force: true }); } catch {}
    return { ok: false, statusCode: 400, error: err instanceof Error ? err.message : String(err) };
  }

  const isMultiModel = newModelPaths.length > 1;
  const bgLabel = customizations.backgroundImage
    ? "Ảnh nền tải lên"
    : customizations.background || "studio";
  const safeTitle =
    sanitizeFreeText(params.sessionTitle, 80) ||
    (isMultiModel
      ? `Thử Đồ ${newModelPaths.length} Mẫu · ${conceptCount} ảnh (${bgLabel})`
      : `Chụp Studio Ảo (${conceptCount} ảnh · ${bgLabel})`);

  const job: StudioJobRecord = {
    job_id: jobId,
    kind: "generate",
    status: "RUNNING",
    provider_id: provider.id,
    provider_name: provider.short_name,
    cli_tool: provider.cli_tool,
    model,
    concept_count: conceptCount,
    completed_count: 0,
    failed_count: 0,
    stage_message: `${provider.short_name} (${model}) đang chụp 0/${conceptCount} ảnh Studio...`,
    created_at: nowStr(),
    started_at: nowStr(),
    outputs: [],
    input_summary: {
      has_original_model: Boolean(originalModelPath),
      has_separated_outfit: Boolean(separatedOutfitPath),
      has_new_model: newModelPaths.length > 0,
      new_model_count: newModelPaths.length,
      has_material: Boolean(materialPath),
      has_background_image: Boolean(backgroundPath),
      background_key: customizations.background,
      aspect_ratio: customizations.aspectRatio,
      change_color: customizations.changeColor,
    },
  };

  upsertJob(job);
  runningJobIds.add(jobId);

  // Launch concurrent per-shot batch pool in background (zero face bleed across 8 models, live streaming results!)
  (async () => {
    const t0 = Date.now();
    const concurrency = provider.cli_tool === "agy" ? 3 : 2;
    const fallbackHint = provider.cli_tool === "claude" ? await buildClaudeRenderHint() : undefined;
    const completedOutputs: StudioOutputImage[] = [];
    const shotErrors: string[] = [];
    let failedCount = 0;

    interface ShotPlan {
      shotIndex: number;
      modelNumber: number | null;
      shotModelPath: string;
      usesNewModel: boolean;
      style: (typeof STUDIO_CONCEPT_STYLES)[number];
      label: string;
    }

    const plans: ShotPlan[] = [];
    for (let i = 0; i < conceptCount; i++) {
      const shotIndex = i + 1;
      const style = STUDIO_CONCEPT_STYLES[i % STUDIO_CONCEPT_STYLES.length];
      if (newModelPaths.length > 0) {
        const mIdx = i % newModelPaths.length;
        const modelNumber = mIdx + 1;
        const label = isMultiModel
          ? conceptCount <= newModelPaths.length
            ? `Ảnh ${shotIndex} · Mẫu #${modelNumber}`
            : `Ảnh ${shotIndex} · Mẫu #${modelNumber} · ${style.labelVi}`
          : `Ảnh ${shotIndex} · ${style.labelVi}`;
        plans.push({
          shotIndex,
          modelNumber,
          shotModelPath: newModelPaths[mIdx],
          usesNewModel: true,
          style,
          label,
        });
      } else {
        plans.push({
          shotIndex,
          modelNumber: null,
          shotModelPath: originalModelPath,
          usesNewModel: false,
          style,
          label: `Ảnh ${shotIndex} · ${style.labelVi}`,
        });
      }
    }

    let cursor = 0;
    const runNextWorker = async () => {
      while (cursor < plans.length) {
        if (cancelledJobs.has(jobId)) return;
        const plan = plans[cursor++];
        const shotDir = path.join(jobDir, `shot_${plan.shotIndex}`);
        const outExt = provider.cli_tool === "codex" ? "png" : "jpg";
        const expectedDest = path.join(shotDir, `concept_${plan.shotIndex}.${outExt}`);
        const resultJsonPath = path.join(shotDir, "result.json");

        const refLines: string[] = [];
        const inputImagePaths: string[] = [];

        if (plan.usesNewModel && separatedOutfitPath) {
          refLines.push(`- IMAGE #1 (NEW MODEL #${plan.modelNumber} — preserve 100% face & identity): ${plan.shotModelPath}`);
          refLines.push(`- IMAGE #2 (SEPARATED OUTFIT — exact clothing to dress onto the model): ${separatedOutfitPath}`);
          inputImagePaths.push(plan.shotModelPath, separatedOutfitPath);
        } else if (!plan.usesNewModel && separatedOutfitPath) {
          refLines.push(`- IMAGE #1 (ORIGINAL MODEL — preserve 100% face & identity): ${plan.shotModelPath}`);
          refLines.push(`- IMAGE #2 (SEPARATED OUTFIT — exact clothing to wear): ${separatedOutfitPath}`);
          inputImagePaths.push(plan.shotModelPath, separatedOutfitPath);
        } else {
          refLines.push(`- IMAGE #1 (MODEL & OUTFIT REFERENCE): ${plan.shotModelPath}`);
          inputImagePaths.push(plan.shotModelPath);
        }

        if (materialPath) {
          refLines.push(`- IMAGE #${inputImagePaths.length + 1} (MATERIAL SWATCH — apply fabric texture/pattern onto outfit): ${materialPath}`);
          inputImagePaths.push(materialPath);
        }
        if (backgroundPath) {
          refLines.push(`- IMAGE #${inputImagePaths.length + 1} (BACKGROUND SCENE — use as exact photo environment): ${backgroundPath}`);
          inputImagePaths.push(backgroundPath);
        }

        const baseBrief = buildFashionBriefText(customizations, {
          hasOriginalModel: !plan.usesNewModel && Boolean(originalModelPath),
          hasSeparatedOutfit: Boolean(separatedOutfitPath),
          hasNewModel: plan.usesNewModel,
          hasMaterial: Boolean(materialPath),
          hasBackground: Boolean(backgroundPath),
          multiModelMode: isMultiModel,
        });

        const styleDirective =
          isMultiModel && conceptCount <= newModelPaths.length
            ? `Keep a natural, editorial Quiet Luxury fashion photograph tailored seamlessly to Model #${plan.modelNumber}'s exact facial identity and proportions.`
            : plan.style.promptEn;

        const prompt = buildSingleShotPhotoshootPrompt({
          cliTool: provider.cli_tool,
          shotIndex: plan.shotIndex,
          totalShots: conceptCount,
          destPath: expectedDest,
          resultJsonPath,
          refLines,
          baseBrief,
          styleDirective,
          fallbackRenderHint: fallbackHint,
        });

        // Execute with 1 automatic retry on transient failure
        let res = await runSingleCliShot({
          jobId,
          provider,
          model,
          shotDir,
          expectedDest,
          prompt,
          inputImagePaths,
        });
        if (!res.ok && !res.cancelled && !cancelledJobs.has(jobId)) {
          try { fs.rmSync(shotDir, { recursive: true, force: true }); } catch {}
          res = await runSingleCliShot({
            jobId,
            provider,
            model,
            shotDir,
            expectedDest,
            prompt,
            inputImagePaths,
          });
        }

        try { fs.rmSync(shotDir, { recursive: true, force: true }); } catch {}

        if (cancelledJobs.has(jobId)) return;

        if (res.ok) {
          const finalName = `concept_${plan.shotIndex}.${res.ext}`;
          const finalAbs = path.join(jobDir, finalName);
          writeBufferAtomic(finalAbs, res.buf);
          const relFile = `jobs/${jobId}/${finalName}`;
          completedOutputs.push({
            id: `${jobId}-${finalName}`,
            shot_index: plan.shotIndex,
            label: plan.label,
            style_id: plan.style.id,
            asset_file: relFile,
            url: buildAssetUrl(relFile),
            mime: res.mime,
            size_bytes: res.buf.length,
          });
          completedOutputs.sort((a, b) => (a.shot_index || 0) - (b.shot_index || 0));
        } else {
          failedCount++;
          if (res.error) shotErrors.push(`Ảnh #${plan.shotIndex}: ${res.error}`);
        }

        // Persist live progress immediately so UI streams finished images one by one!
        const live = readJobsStore().find((j) => j.job_id === jobId) || job;
        if (live.status === "RUNNING") {
          live.outputs = [...completedOutputs];
          live.completed_count = completedOutputs.length;
          live.failed_count = failedCount;
          live.stage_message =
            completedOutputs.length < conceptCount
              ? `${provider.short_name} (${model}) đã xong ${completedOutputs.length}/${conceptCount} ảnh — đang chụp tiếp...`
              : `${provider.short_name} (${model}) đã hoàn tất ${completedOutputs.length}/${conceptCount} ảnh...`;
          upsertJob(live);
        }
      }
    };

    try {
      const workerCount = Math.min(concurrency, plans.length);
      await Promise.all(Array.from({ length: workerCount }, () => runNextWorker()));

      const fresh = readJobsStore().find((j) => j.job_id === jobId) || job;
      fresh.finished_at = nowStr();
      fresh.elapsed_ms = Date.now() - t0;

      if (cancelledJobs.has(jobId) || fresh.status === "CANCELLED") {
        cancelledJobs.delete(jobId);
        fresh.status = "CANCELLED";
        fresh.outputs = [...completedOutputs];
        fresh.completed_count = completedOutputs.length;
        fresh.stage_message =
          completedOutputs.length > 0
            ? `Đã hủy (giữ lại ${completedOutputs.length} ảnh đã hoàn thành).`
            : "Đã hủy theo yêu cầu.";
        upsertJob(fresh);
        if (completedOutputs.length > 0) {
          appendHistoryEntry({
            id: `HIST-${jobId}`,
            job_id: jobId,
            kind: "generate",
            title: `${safeTitle} (một phần)`,
            created_at: fresh.finished_at,
            provider_id: fresh.provider_id,
            provider_name: fresh.provider_name,
            cli_tool: fresh.cli_tool,
            model: `${fresh.cli_tool}/${fresh.model}`,
            outputs: completedOutputs,
            summary: `${provider.short_name} · ${completedOutputs.length}/${conceptCount} ảnh`,
          });
        }
        return;
      }

      if (completedOutputs.length > 0) {
        fresh.status = "COMPLETED";
        fresh.outputs = [...completedOutputs];
        fresh.completed_count = completedOutputs.length;
        fresh.failed_count = failedCount;
        fresh.error = undefined;
        fresh.stage_message =
          failedCount > 0
            ? `Hoàn tất ${completedOutputs.length}/${conceptCount} ảnh (${Math.round(fresh.elapsed_ms / 1000)}s · ${fresh.cli_tool}/${fresh.model} · ${failedCount} ảnh lỗi).`
            : `Đã hoàn tất ${completedOutputs.length}/${conceptCount} ảnh Studio (${Math.round(fresh.elapsed_ms / 1000)}s · ${fresh.cli_tool}/${fresh.model}).`;
        upsertJob(fresh);

        const summaryParts = [
          provider.short_name,
          isMultiModel ? `Thử đồ ${newModelPaths.length} mẫu` : separatedOutfitPath && newModelPaths.length > 0 ? "Thử đồ lên mẫu mới" : "Chụp ảnh Studio ảo",
          materialPath ? "Đổi vải" : "",
          customizations.changeColor ? `Màu ${customizations.changeColor}` : "",
          `${completedOutputs.length} ảnh`,
        ].filter(Boolean);

        appendHistoryEntry({
          id: `HIST-${jobId}`,
          job_id: jobId,
          kind: "generate",
          title: safeTitle,
          created_at: fresh.finished_at,
          provider_id: fresh.provider_id,
          provider_name: fresh.provider_name,
          cli_tool: fresh.cli_tool,
          model: `${fresh.cli_tool}/${fresh.model}`,
          outputs: completedOutputs,
          summary: summaryParts.join(" · "),
        });

        try {
          appendActivityLog({
            agent_id: `studio-cli-${fresh.cli_tool}`,
            employee_code: "STUDIO-CLI",
            display_name: `Studio AI (${provider.short_name})`,
            department_id: "orch-thiet-ke",
            department_name: "Studio Thời Trang AI",
            previous_status: "WORKING",
            new_status: "IDLE",
            actor: `Studio AI (${fresh.cli_tool}/${fresh.model})`,
            action_note: `Chụp Studio ảo · ${safeTitle} — ${completedOutputs.length}/${conceptCount} ảnh (${Math.round(fresh.elapsed_ms / 1000)}s · ${fresh.cli_tool}/${fresh.model})`,
          });
        } catch {}
      } else {
        fresh.status = "FAILED";
        fresh.failed_count = failedCount;
        fresh.error =
          shotErrors[0] ||
          `${provider.short_name} (${fresh.model}) chưa tạo được ảnh nào. Anh có thể thử chọn OpenAI Codex hoặc Antigravity CLI.`;
        fresh.stage_message = "Agent CLI không tạo được ảnh";
        upsertJob(fresh);
      }
    } finally {
      runningJobIds.delete(jobId);
      activeJobWorkers.delete(jobId);
    }
  })();

  return { ok: true, job };
}

export function saveStudioAssetToBusinessData(params: {
  assetFile: string;
  title?: string;
  departmentId?: string;
  copyToDeptSanPham?: boolean;
}): {
  ok: boolean;
  filename?: string;
  relative_path?: string;
  explorer_path?: string;
  dept_san_pham_path?: string;
  error?: string;
} {
  const srcAbs = resolveSafeStudioAssetPath(params.assetFile);
  if (!srcAbs) {
    return { ok: false, error: "Không tìm thấy tệp ảnh Studio hợp lệ để lưu vào Kho Doanh Nghiệp." };
  }

  const buf = fs.readFileSync(srcAbs);
  const fmt = detectImageFormat(buf);
  if (!fmt) {
    return { ok: false, error: "Tệp nguồn không phải định dạng ảnh hợp lệ." };
  }

  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  ensureStructuredBusinessDataDirs();

  const regs = Array.isArray(cfg.departments_registry) ? cfg.departments_registry : [];
  const dept =
    regs.find((d: any) => d.id === params.departmentId) ||
    regs.find((d: any) => d.id === "orch-thiet-ke") ||
    regs.find((d: any) => d.id === "orch-marketing") ||
    regs[0] || { id: "orch-thiet-ke", code: "TK", name: "PHÒNG THIẾT KẾ", path: "" };

  const deptSlug = getDepartmentDataSlug(dept);
  const deptCode = String(dept.code || "TK").toUpperCase();
  const baseTitle = sanitizeFreeText(params.title || "StudioThoiTrang", 48) || "StudioThoiTrang";
  const outDir = path.join(root, "BUSINESS DATA", "OUT", deptSlug, "studio");
  fs.mkdirSync(outDir, { recursive: true });
  const deptSpDir = params.copyToDeptSanPham !== false && dept.path ? path.join(root, dept.path, "SAN-PHAM") : "";
  if (deptSpDir) fs.mkdirSync(deptSpDir, { recursive: true });

  // BGS v2.7 (Fashion Studio Working Copy): Guarantee collision-free compliant filenames across BOTH
  // BUSINESS DATA/OUT and <DEPT>/SAN-PHAM so saving two distinct images with the same title/date/dept
  // NEVER overwrites the previous image!
  const nowVn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const hhmmss = `${pad2(nowVn.getUTCHours())}${pad2(nowVn.getUTCMinutes())}${pad2(nowVn.getUTCSeconds())}`;
  let compliantName = "";
  let outAbs = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    const uniq = `${hhmmss}${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const candidate = buildCompliantFileName({
      title: `${baseTitle}-${uniq}`,
      agent: "StudioAI",
      dept_code: deptCode,
      ext: fmt.ext,
    });
    const outCandidate = path.join(outDir, candidate);
    const deptCandidate = deptSpDir ? path.join(deptSpDir, candidate) : "";
    if (!fs.existsSync(outCandidate) && (!deptCandidate || !fs.existsSync(deptCandidate))) {
      compliantName = candidate;
      outAbs = outCandidate;
      break;
    }
  }
  if (!compliantName) {
    const fallbackUniq = `${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    compliantName = buildCompliantFileName({
      title: `${baseTitle}-${fallbackUniq}`,
      agent: "StudioAI",
      dept_code: deptCode,
      ext: fmt.ext,
    });
    outAbs = path.join(outDir, compliantName);
  }
  fs.writeFileSync(outAbs, buf);

  let deptSanPhamRel = "";
  if (deptSpDir) {
    const deptSpAbs = path.join(deptSpDir, compliantName);
    fs.writeFileSync(deptSpAbs, buf);
    deptSanPhamRel = path.relative(root, deptSpAbs).replace(/\\/g, "/");
  }

  const relativePath = path.relative(root, outAbs).replace(/\\/g, "/");
  const explorerPath = `OUT/${deptSlug}/studio/${compliantName}`;

  try {
    const history = readHistoryStore();
    let changed = false;
    for (const h of history) {
      for (const o of h.outputs || []) {
        if (o.asset_file === params.assetFile.replace(/\\/g, "/")) {
          o.saved_business_path = relativePath;
          changed = true;
        }
      }
    }
    if (changed) writeHistoryStore(history);
  } catch {}

  try {
    appendActivityLog({
      agent_id: "studio-cli-agent",
      employee_code: "STUDIO-CLI",
      display_name: "Studio AI (Agent CLI)",
      department_id: String(dept.id || "orch-thiet-ke"),
      department_name: String(dept.name || "PHÒNG THIẾT KẾ"),
      previous_status: "WORKING",
      new_status: "IDLE",
      actor: "Studio AI (Agent CLI)",
      action_note: `Lưu thành phẩm Studio chuẩn luật cứng vào ${relativePath}`,
    });
  } catch {}

  return {
    ok: true,
    filename: compliantName,
    relative_path: relativePath,
    explorer_path: explorerPath,
    dept_san_pham_path: deptSanPhamRel || undefined,
  };
}
