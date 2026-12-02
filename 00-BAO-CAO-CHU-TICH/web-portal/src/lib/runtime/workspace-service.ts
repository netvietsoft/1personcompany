/**
 * NextAI Workspace Isolation & Windows Path-Boundary Security Service (RT-07 · Spec Section 4.1, 7.6, AC-11, AC-12, AC-14)
 * - Supports GIT_WORKTREE (real isolated `git worktree add -b` preserving dirty main working tree!),
 *   ARTIFACT_DIR (isolated directory under BUSINESS DATA/OUT/_workspaces), and SHARED_READONLY.
 * - Strict Windows/POSIX canonical path boundary check via fs.realpathSync: blocks `..`, symlinks,
 *   Windows junctions, alternate data streams, and ANY write inside BUSINESS DATA/IN!
 * - Safe archiveWorkspace: blocks archival with 409 DEPENDENCY_ACTIVE while active runs, active child runs,
 *   or unexported SUCCEEDED runs still reference the workspace.
 */

import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { RuntimeApiError, type RuntimeWorkspaceRecord, type WorkspaceKind } from "./contracts";
import { authorizeWorkspaceAccess, type AuthenticatedPrincipal } from "./policy";
import { getRuntimeStore, type RuntimeStore } from "./store";

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Resolves the realpath of a candidate path or its nearest existing ancestor (for new files to be written),
 * catching symlinks and Windows NTFS junctions before any file write or read!
 */
export function resolveCanonicalWithAncestors(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const trailing: string[] = [];
  let probe = abs;

  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    trailing.unshift(path.basename(probe));
    probe = parent;
  }

  let realBase = probe;
  try {
    realBase = fs.realpathSync.native ? fs.realpathSync.native(probe) : fs.realpathSync(probe);
  } catch {
    realBase = path.resolve(probe);
  }
  return trailing.length > 0 ? path.join(realBase, ...trailing) : realBase;
}

export function isPathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const realRoot = resolveCanonicalWithAncestors(rootDir);
  const realCand = resolveCanonicalWithAncestors(candidatePath);
  const normRoot = normalizeForCompare(realRoot).replace(/[\\/]+$/, "");
  const normCand = normalizeForCompare(realCand);
  if (normCand === normRoot) return true;
  const sep = process.platform === "win32" ? "\\" : "/";
  return normCand.startsWith(normRoot + sep);
}

/**
 * Enforces strict path-boundary security (AC-12):
 * - Rejects null bytes, NTFS ADS (`file.txt:stream`), and escapes outside allowedRoot (including symlinks/junctions)
 * - Explicitly forbids ANY write path inside `<groupRoot>/BUSINESS DATA/IN`
 */
export function assertSafePathWithinRoot(params: {
  allowedRoot: string;
  candidatePath: string;
  groupRoot?: string;
  forWrite?: boolean;
}): string {
  const raw = String(params.candidatePath || "");
  if (!raw.trim() || raw.includes("\0")) {
    throw new RuntimeApiError(403, "WORKSPACE_ESCAPE_BLOCKED", "Đường dẫn không hợp lệ hoặc chứa ký tự điều khiển.");
  }

  // Block Windows Alternate Data Streams (e.g. "report.md:hidden"), keeping drive prefix C:\ intact
  const withoutDrive = raw.replace(/^[A-Za-z]:/, "");
  if (withoutDrive.includes(":")) {
    throw new RuntimeApiError(403, "WORKSPACE_ESCAPE_BLOCKED", "Cấm truy cập Alternate Data Stream trên Windows.");
  }

  const resolvedAbs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(params.allowedRoot, raw);

  if (!isPathInsideRoot(params.allowedRoot, resolvedAbs)) {
    throw new RuntimeApiError(
      403,
      "WORKSPACE_ESCAPE_BLOCKED",
      `Chặn thoát vùng cho phép (bao gồm symlink/junction): '${raw}' vượt ra ngoài '${params.allowedRoot}'.`
    );
  }

  const canonical = resolveCanonicalWithAncestors(resolvedAbs);

  if (params.forWrite && params.groupRoot) {
    const inDir = path.join(params.groupRoot, "BUSINESS DATA", "IN");
    if (isPathInsideRoot(inDir, canonical)) {
      throw new RuntimeApiError(
        403,
        "WORKSPACE_ESCAPE_BLOCKED",
        `TUYỆT ĐỐI CẤM ghi vào vùng READ-ONLY 'BUSINESS DATA/IN': '${raw}'.`
      );
    }
  }

  return canonical;
}

function sanitizeSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "task"
  );
}

export interface CreateWorkspaceInput {
  repo_id?: string;
  kind: WorkspaceKind;
  task_id: string;
  department_id?: string;
  repo_path?: string;
  base_ref?: string;
  branch_name?: string;
  worktree_root?: string;
  retention_hours?: number;
}

function assertAllowedWorkspaceBasePath(candidate: string, storeRoot: string, label: string): string {
  const extraRoots = String(process.env.NEXTAI_ALLOWED_REPO_ROOTS || "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  const allowedRoots = [storeRoot, os.tmpdir(), ...extraRoots];
  const resolved = path.resolve(candidate);
  const ok = allowedRoots.some((root) => isPathInsideRoot(root, resolved));
  if (!ok) {
    throw new RuntimeApiError(
      403,
      "WORKSPACE_ESCAPE_BLOCKED",
      `Đường dẫn ${label} '${candidate}' nằm ngoài phạm vi root cho phép của hệ thống.`
    );
  }
  return resolveCanonicalWithAncestors(resolved);
}

export function createIsolatedWorkspace(
  store: RuntimeStore = getRuntimeStore(),
  input: CreateWorkspaceInput
): RuntimeWorkspaceRecord {
  if (!input.task_id?.trim()) {
    throw new RuntimeApiError(400, "INVALID_REQUEST", "Thiếu task_id khi tạo workspace.");
  }

  const shortId = crypto.randomBytes(3).toString("hex");
  const slug = sanitizeSlug(input.task_id);
  const retentionUntil = input.retention_hours
    ? new Date(Date.now() + input.retention_hours * 3600_000).toISOString()
    : null;

  if (input.kind === "GIT_WORKTREE") {
    const repoDir = assertAllowedWorkspaceBasePath(input.repo_path || store.root, store.root, "repo_path");
    if (!fs.existsSync(repoDir)) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy git repo tại '${repoDir}'.`);
    }

    let baseCommit = "";
    try {
      baseCommit = execFileSync("git", ["-C", repoDir, "rev-parse", input.base_ref || "HEAD"], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    } catch (err: any) {
      throw new RuntimeApiError(
        422,
        "UNSUPPORTED_CAPABILITY",
        `Thư mục '${repoDir}' không phải git repository hợp lệ hoặc thiếu commit HEAD: ${String(err?.stderr || err?.message || err).slice(0, 200)}`
      );
    }

    const worktreeRoot = assertAllowedWorkspaceBasePath(
      input.worktree_root || path.join(repoDir, ".nextai-worktrees"),
      store.root,
      "worktree_root"
    );
    fs.mkdirSync(worktreeRoot, { recursive: true });

    const wtDir = assertSafePathWithinRoot({
      allowedRoot: worktreeRoot,
      candidatePath: path.join(worktreeRoot, `${slug}-${shortId}`),
      groupRoot: store.root,
      forWrite: true,
    });
    const branch = input.branch_name || `nextai/${slug}-${shortId}`;

    try {
      execFileSync("git", ["-C", repoDir, "worktree", "add", "-b", branch, wtDir, baseCommit], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err: any) {
      throw new RuntimeApiError(
        500,
        "BACKEND_UNAVAILABLE",
        `Không thể tạo git worktree tại '${wtDir}': ${String(err?.stderr || err?.message || err).slice(0, 240)}`
      );
    }

    const canonicalPath = resolveCanonicalWithAncestors(wtDir);
    return store.createWorkspace({
      repo_id: input.repo_id || repoDir,
      backend_workspace_id: `wt:${branch}`,
      kind: "GIT_WORKTREE",
      canonical_path: canonicalPath,
      base_commit: baseCommit,
      branch,
      task_id: input.task_id,
      department_id: input.department_id || "",
      retention_until: retentionUntil,
    });
  }

  if (input.kind === "ARTIFACT_DIR") {
    const outRoot = path.join(store.root, "BUSINESS DATA", "OUT", "_workspaces");
    fs.mkdirSync(outRoot, { recursive: true });
    const dir = assertSafePathWithinRoot({
      allowedRoot: outRoot,
      candidatePath: path.join(outRoot, `${slug}-${shortId}`),
      groupRoot: store.root,
      forWrite: true,
    });
    fs.mkdirSync(dir, { recursive: true });
    return store.createWorkspace({
      repo_id: input.repo_id || "business-data-out",
      backend_workspace_id: `artdir:${slug}-${shortId}`,
      kind: "ARTIFACT_DIR",
      canonical_path: resolveCanonicalWithAncestors(dir),
      base_commit: "",
      branch: "",
      task_id: input.task_id,
      department_id: input.department_id || "",
      retention_until: retentionUntil,
    });
  }

  // SHARED_READONLY
  const roTarget = path.resolve(input.repo_path || path.join(store.root, "BUSINESS DATA", "IN"));
  assertSafePathWithinRoot({
    allowedRoot: store.root,
    candidatePath: roTarget,
    groupRoot: store.root,
    forWrite: false,
  });
  const canonicalPath = resolveCanonicalWithAncestors(roTarget);
  return store.createWorkspace({
    repo_id: input.repo_id || "shared-readonly",
    backend_workspace_id: `ro:${slug}-${shortId}`,
    kind: "SHARED_READONLY",
    canonical_path: canonicalPath,
    base_commit: "",
    branch: "",
    task_id: input.task_id,
    department_id: input.department_id || "",
    retention_until: retentionUntil,
  });
}

/**
 * AC-14 & F-03 Hardening: Never archives a workspace while:
 * 1) Any run using this workspace is still active, OR
 * 2) Any child run of those runs is still active, OR
 * 3) Any SUCCEEDED run using this workspace still has acceptance_state in ('NOT_READY','PENDING') (even if exported!), OR
 * 4) A GIT_WORKTREE still has uncommitted dirty changes (`git status --porcelain` non-empty) unless `force_discard_dirty: true`, OR
 * 5) `git worktree remove` fails (NEVER falls back to blind `fs.rmSync`!).
 */
export function archiveWorkspaceSafely(
  store: RuntimeStore,
  workspaceId: string,
  opts: {
    expected_version?: number;
    remove_worktree_dir?: boolean;
    force_discard_dirty?: boolean;
    principal?: AuthenticatedPrincipal;
  } = {}
): RuntimeWorkspaceRecord {
  const ws = store.getWorkspace(workspaceId);
  if (!ws) {
    throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy workspace '${workspaceId}'.`);
  }

  const runs = store.listRunsByWorkspace(workspaceId);
  if (opts.principal) {
    authorizeWorkspaceAccess(opts.principal, ws, runs, "archive_workspace");
  }

  if (opts.expected_version !== undefined && ws.version !== opts.expected_version) {
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      `Workspace '${workspaceId}' đang ở version ${ws.version}, không khớp expected_version ${opts.expected_version}.`
    );
  }
  if (ws.lifecycle === "ARCHIVED" || ws.lifecycle === "CLEANED") {
    return ws;
  }

  for (const run of runs) {
    const isActive = !["SUCCEEDED", "FAILED", "CANCELLED"].includes(run.run_state);
    if (isActive) {
      throw new RuntimeApiError(
        409,
        "DEPENDENCY_ACTIVE",
        `Không thể lưu trữ workspace '${workspaceId}': run '${run.id}' vẫn đang ở trạng thái ${run.run_state}.`,
        { extra: { run_id: run.id, run_state: run.run_state } }
      );
    }

    const activeChildren = store.listActiveChildren(run.id);
    if (activeChildren.length > 0) {
      throw new RuntimeApiError(
        409,
        "DEPENDENCY_ACTIVE",
        `Không thể lưu trữ workspace '${workspaceId}': còn ${activeChildren.length} child run đang hoạt động (${activeChildren[0].id}).`,
        { extra: { child_run_id: activeChildren[0].id } }
      );
    }

    if (run.run_state === "SUCCEEDED" && (run.acceptance_state === "NOT_READY" || run.acceptance_state === "PENDING")) {
      const artifacts = store.listArtifactsForRun(run.id);
      throw new RuntimeApiError(
        409,
        "DEPENDENCY_ACTIVE",
        artifacts.length === 0
          ? `Không thể lưu trữ workspace '${workspaceId}': run '${run.id}' đã SUCCEEDED nhưng chưa xuất artifact ra vùng bền vững.`
          : `Không thể lưu trữ workspace '${workspaceId}': run '${run.id}' đã SUCCEEDED nhưng nghiệm thu vẫn đang '${run.acceptance_state}'.`,
        { extra: { run_id: run.id, acceptance_state: run.acceptance_state } }
      );
    }

    // F-03: Also wait for outbox business projection before allowing workspace archival!
    if (store.hasPendingOutboxForAggregate(run.task_id)) {
      throw new RuntimeApiError(
        409,
        "DEPENDENCY_ACTIVE",
        `Không thể lưu trữ workspace '${workspaceId}': outbox chiếu kết quả cho task '${run.task_id}' vẫn đang PENDING.`,
        { extra: { run_id: run.id, task_id: run.task_id } }
      );
    }
  }

  if (ws.kind === "GIT_WORKTREE" && opts.remove_worktree_dir !== false) {
    if (fs.existsSync(ws.canonical_path)) {
      if (!opts.force_discard_dirty) {
        try {
          const porcelain = execFileSync("git", ["-C", ws.canonical_path, "status", "--porcelain"], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
          }).trim();
          if (porcelain.length > 0) {
            throw new RuntimeApiError(
              409,
              "DEPENDENCY_ACTIVE",
              `Không thể lưu trữ worktree '${workspaceId}': còn thay đổi chưa commit/xuất (${porcelain.split(/\r?\n/).length} mục).`,
              { extra: { dirty_files: porcelain.split(/\r?\n/).slice(0, 10) } }
            );
          }
        } catch (err: any) {
          if (err instanceof RuntimeApiError) throw err;
          throw new RuntimeApiError(
            409,
            "DEPENDENCY_ACTIVE",
            `Không thể kiểm tra trạng thái git của worktree '${workspaceId}' trước khi xóa: ${String(err?.stderr || err?.message || err).slice(0, 200)}`
          );
        }
      }

      const removeArgs = opts.force_discard_dirty
        ? ["-C", ws.repo_id, "worktree", "remove", "--force", ws.canonical_path]
        : ["-C", ws.repo_id, "worktree", "remove", ws.canonical_path];
      try {
        execFileSync("git", removeArgs, {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err: any) {
        // F-03: NEVER blindly fs.rmSync when git worktree remove fails!
        throw new RuntimeApiError(
          409,
          "DEPENDENCY_ACTIVE",
          `Git từ chối gỡ worktree '${workspaceId}' (đã giữ nguyên thư mục để tránh mất dữ liệu): ${String(err?.stderr || err?.message || err).slice(0, 240)}`
        );
      }
    }
  }

  return store.updateWorkspaceLifecycle(workspaceId, "ARCHIVED", opts.expected_version);
}
