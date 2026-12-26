/** H8: task execution locations and durable ownership of isolated Git checkouts. */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

const exec = promisify(execFile);

export interface WorktreeAllocation {
  allocationId: string;
  taskId: string;
  requestedPath: string;
  repoRoot: string | null;
  effectiveCwd: string;
  isWorktree: boolean;
  branchName: string | null;
  worktreePath: string | null;
  createdAtMs: number;
}

export interface WorktreeDiffReport {
  taskId: string;
  effectiveCwd: string;
  branchName: string | null;
  statusShort: string;
  diffText: string;
}

export class WorktreeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WorktreeError";
    this.code = code;
  }
}

interface Claim {
  allocation: WorktreeAllocation;
  exclusive: boolean;
  base: string | null;
}

function within(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

function checkPath(ok: boolean): void {
  if (!ok) throw new WorktreeError("WORKSPACE_OUT_OF_BOUNDS", "Path is outside the authorized workspace or has changed");
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE"]) {
    delete (env as NodeJS.ProcessEnv)[key];
  }
  const { stdout } = await exec("git", ["--no-optional-locks", "-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`, ...args], {
    cwd, env, windowsHide: true, timeout: 20_000, maxBuffer: 8 * 1024 * 1024,
  });
  return stdout.trimEnd();
}

export class WorktreeExecutionService {
  private readonly worktreesBaseDir: string;
  private readonly registry: string;
  private readonly workspaceRoot?: string;

  constructor(options: { dataDir: string; workspaceRoot?: string }) {
    fs.mkdirSync(options.dataDir, { recursive: true });
    const data = fs.realpathSync(options.dataDir);
    this.workspaceRoot = options.workspaceRoot && fs.realpathSync(options.workspaceRoot);
    this.worktreesBaseDir = path.join(data, "task-worktrees");
    this.registry = path.join(data, "task-worktrees.sqlite");
    this.withDb(db => db.exec("CREATE TABLE IF NOT EXISTS claims(task TEXT PRIMARY KEY, id TEXT UNIQUE, payload TEXT NOT NULL)"));
  }

  private withDb<T>(fn: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(this.registry);
    try { return fn(db); } finally { db.close(); }
  }

  private claims(db: DatabaseSync): Claim[] {
    return db.prepare("SELECT payload FROM claims").all().map(row => JSON.parse(String(row.payload)) as Claim);
  }

  private reserve(claim: Claim): void {
    const a = claim.allocation;
    const target = a.worktreePath ?? a.requestedPath;
    this.withDb(db => {
      db.exec("BEGIN IMMEDIATE");
      for (const { allocation: other, exclusive } of this.claims(db)) {
        const occupied = other.worktreePath ?? other.requestedPath;
        if (a.taskId === other.taskId || ((exclusive || claim.exclusive) && (within(occupied, target) || within(target, occupied)))) {
          throw new WorktreeError("WORKSPACE_OCCUPIED", `Task or path occupied by ${other.taskId}`);
        }
      }
      db.prepare("INSERT INTO claims VALUES (?, ?, ?)").run(a.taskId, a.allocationId, JSON.stringify(claim));
      db.exec("COMMIT");
    });
  }

  private release(a: WorktreeAllocation): void {
    this.withDb(db => db.prepare("DELETE FROM claims WHERE task=? AND id=?").run(a.taskId, a.allocationId));
  }

  private getClaim(taskId: string): Claim | null {
    return this.withDb(db => {
      const row = db.prepare("SELECT payload FROM claims WHERE task=?").get(taskId);
      return row ? JSON.parse(String(row.payload)) as Claim : null;
    });
  }

  getAllocation(taskId: string): WorktreeAllocation | null {
    return this.getClaim(taskId)?.allocation ?? null;
  }

  // Only the orchestrator can establish a predecessor relationship. Keep the same
  // claim, checkout, branch and base; never replace dirty work with a fresh clone.
  async resumeIsolated(taskId: string, workspace: string, predecessor?: string): Promise<WorktreeAllocation> {
    const current = this.getClaim(taskId);
    const claim = current ?? (predecessor ? this.getClaim(predecessor) : null);
    if (!claim) {
      if (predecessor) throw new WorktreeError('WORKTREE_MISSING', 'Predecessor checkout is unavailable');
      return this.allocate({ taskId, workspacePath: workspace, worktree: true });
    }
    const a = claim.allocation;
    checkPath(a.isWorktree && claim.exclusive && a.requestedPath === fs.realpathSync(workspace)
      && a.taskId === (current ? taskId : predecessor) && fs.realpathSync(a.effectiveCwd) === a.effectiveCwd);
    await this.verifyTree(a);
    if (current) {
      checkPath(this.getClaim(taskId)?.allocation.allocationId === a.allocationId);
      return a;
    }
    const prior = a.taskId;
    a.taskId = taskId;
    const moved = this.withDb(db => db.prepare('UPDATE claims SET task=?,payload=? WHERE task=? AND id=?')
      .run(taskId, JSON.stringify(claim), prior, a.allocationId));
    checkPath(moved.changes === 1);
    return a;
  }

  listAllocations(): WorktreeAllocation[] {
    return this.withDb(db => this.claims(db).map(c => c.allocation));
  }

  async resolveGitRepoRoot(targetPath: string): Promise<string | null> {
    try {
      const target = fs.realpathSync(targetPath);
      const cwd = fs.statSync(target).isDirectory() ? target : path.dirname(target);
      const root = fs.realpathSync(await git(cwd, "rev-parse", "--show-toplevel"));
      return within(root, cwd) ? root : null;
    } catch { return null; }
  }

  async allocate(input: {
    taskId: string;
    workspacePath: string;
    worktree?: boolean;
    exclusive?: boolean;
    branchPrefix?: string;
    workspaceRoot?: string;
  }): Promise<WorktreeAllocation> {
    if (!input.taskId.trim() || !input.workspacePath.trim() || !fs.existsSync(input.workspacePath)) {
      throw new WorktreeError("WORKSPACE_MISSING", "Expected a task ID and an existing workspace path");
    }
    const requestedPath = fs.realpathSync(input.workspacePath);
    const stat = fs.statSync(requestedPath);
    checkPath(stat.isDirectory() || stat.isFile());
    const cwd = stat.isDirectory() ? requestedPath : path.dirname(requestedPath);
    for (const root of [this.workspaceRoot, input.workspaceRoot]) {
      if (root) checkPath(within(fs.realpathSync(root), cwd));
    }
    const repoRoot = await this.resolveGitRepoRoot(cwd);
    const id = crypto.randomUUID();
    const a: WorktreeAllocation = {
      allocationId: `alloc_${id}`, taskId: input.taskId, requestedPath, repoRoot, effectiveCwd: cwd,
      isWorktree: false, branchName: null, worktreePath: null, createdAtMs: Date.now(),
    };
    if (!input.worktree) {
      this.reserve({ allocation: a, exclusive: input.exclusive === true, base: null });
      return a;
    }
    if (!repoRoot) throw new WorktreeError("NOT_A_GIT_REPOSITORY", "Isolation requires a Git repository");
    const slug = input.taskId.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 32);
    const prefix = input.branchPrefix ?? "sunny-wt";
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(prefix) || prefix.includes("..")) {
      throw new WorktreeError("WORKTREE_CREATE_FAILED", "Invalid branch prefix");
    }
    const branchName = `${prefix}/${slug}-${id.slice(0, 12)}`;
    fs.mkdirSync(this.worktreesBaseDir, { recursive: true });
    checkPath(fs.realpathSync(this.worktreesBaseDir) === this.worktreesBaseDir);
    const worktreePath = path.join(this.worktreesBaseDir, id);
    const subdir = path.join(worktreePath, path.relative(repoRoot, cwd));
    checkPath(within(worktreePath, subdir));
    Object.assign(a, { isWorktree: true, worktreePath, branchName, effectiveCwd: subdir });
    let base: string;
    try { base = await git(repoRoot, "rev-parse", "--verify", "HEAD^{commit}"); }
    catch { throw new WorktreeError("WORKTREE_CREATE_FAILED", "Worktree requires a checked-in HEAD"); }
    const claim = { allocation: a, exclusive: true, base };
    this.reserve(claim);
    let created = false;
    let added = false;
    let ownsBranch = false;
    try {
      fs.mkdirSync(worktreePath);
      created = true;
      // Separate checkout from branch creation: a failed add cannot leave a branch behind.
      await git(repoRoot, "worktree", "add", "--detach", worktreePath, base);
      added = true;
      this.checkTreePath(a);
      if (!fs.existsSync(subdir)) a.effectiveCwd = worktreePath;
      else checkPath(fs.realpathSync(subdir) === subdir && fs.statSync(subdir).isDirectory());
      await git(worktreePath, "switch", "--no-track", "-c", branchName);
      ownsBranch = true;
      this.withDb(db => db.prepare("UPDATE claims SET payload=? WHERE id=?").run(JSON.stringify(claim), a.allocationId));
      return a;
    } catch (err) {
      let removed = !added;
      if (added) removed = await this.removeTree(claim, !ownsBranch, false);
      else if (created) {
        try { fs.rmdirSync(worktreePath); } catch { /* Never recursively delete a partial checkout. */ }
      }
      if (removed) this.release(a);
      throw new WorktreeError("WORKTREE_CREATE_FAILED", `Failed to create Git worktree: ${String(err)}`);
    }
  }

  private checkTreePath(a: WorktreeAllocation): void {
    const tree = a.worktreePath!;
    checkPath(/^alloc_[0-9a-f-]{36}$/.test(a.allocationId) && tree === path.join(this.worktreesBaseDir, a.allocationId.slice(6))
      && fs.realpathSync(tree) === tree && within(tree, a.effectiveCwd) && fs.realpathSync(a.repoRoot!) === a.repoRoot);
  }

  private async verifyTree(a: WorktreeAllocation, detached = false): Promise<void> {
    this.checkTreePath(a);
    const tree = a.worktreePath!;
    const [root, sourceGit, treeGit, branch] = await Promise.all([
      this.resolveGitRepoRoot(tree), git(a.repoRoot!, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      git(tree, "rev-parse", "--path-format=absolute", "--git-common-dir"), git(tree, "branch", "--show-current"),
    ]);
    checkPath(root === tree && fs.realpathSync(sourceGit) === fs.realpathSync(treeGit) && branch === (detached ? "" : a.branchName));
  }

  async getDiff(taskId: string): Promise<WorktreeDiffReport | null> {
    const claim = this.getClaim(taskId);
    if (!claim?.allocation.repoRoot) return null;
    const { allocation: a, base } = claim;
    const cwd = a.worktreePath ?? a.effectiveCwd;
    if (!fs.existsSync(cwd)) return null;
    if (a.isWorktree) await this.verifyTree(a);
    else checkPath(fs.realpathSync(cwd) === cwd && await this.resolveGitRepoRoot(cwd) === a.repoRoot);
    const scope = a.isWorktree ? [] : ["--", path.relative(cwd, a.requestedPath) || "."];
    const [statusShort, diff] = await Promise.all([
      git(cwd, "status", "--short", "--untracked-files=all", ...scope),
      git(cwd, "diff", "--no-ext-diff", "--no-textconv", base ?? "HEAD", ...scope),
    ]);
    return { taskId, effectiveCwd: a.effectiveCwd, branchName: a.branchName, statusShort, diffText: diff.slice(0, 65_536) };
  }

  private async removeTree({ allocation: a, base }: Claim, detached: boolean, keepBranch: boolean): Promise<boolean> {
    const tree = a.worktreePath!;
    try {
      await this.verifyTree(a, detached);
      // Git's ordinary removal can discard ignored files. Explicitly protect those too.
      if (await git(tree, "status", "--porcelain", "--untracked-files=all", "--ignored", "--ignore-submodules=none")) return false;
      if (detached && await git(tree, "rev-parse", "HEAD") !== base) return false;
      this.checkTreePath(a);
      await git(a.repoRoot!, "worktree", "remove", tree);
    } catch { return false; }
    if (!detached && !keepBranch && a.branchName) {
      try {
        const tip = await git(a.repoRoot!, "rev-parse", "--verify", `refs/heads/${a.branchName}`);
        if (tip === base) await git(a.repoRoot!, "branch", "-d", "--", a.branchName);
      } catch { /* A changed, checked-out or unmerged branch is retained. */ }
    }
    return true;
  }

  async cleanup(taskId: string, options?: { keepBranch?: boolean }): Promise<{ cleaned: boolean; worktreeRemoved: boolean }> {
    const claim = this.getClaim(taskId);
    if (!claim) return { cleaned: false, worktreeRemoved: false };
    const { allocation: a } = claim;
    if (a.isWorktree && !await this.removeTree(claim, false, options?.keepBranch === true)) {
      return { cleaned: false, worktreeRemoved: false };
    }
    this.release(a);
    return { cleaned: true, worktreeRemoved: a.isWorktree };
  }

  /** Host shutdown is not task completion. Explicit cleanup releases durable claims. */
  async disposeAll(): Promise<void> {}
}
