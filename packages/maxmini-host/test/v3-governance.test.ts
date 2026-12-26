import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { LocalBunnyRuntimeBridge, SpaceContextConflictError, type RuntimeBridgeOptions } from "../src/runtime-bridge.js";

function fixture(t: TestContext) {
  const temp = path.resolve(process.cwd(), ".tmp");
  fs.mkdirSync(temp, { recursive: true });
  const dir = fs.mkdtempSync(path.join(temp, ".v3-governance-"));
  const bridges = new Set<LocalBunnyRuntimeBridge>();
  const open = (options: Partial<RuntimeBridgeOptions> = {}) => {
    const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: dir, ...options });
    bridges.add(bridge);
    return bridge;
  };
  const close = (bridge: LocalBunnyRuntimeBridge) => {
    bridge.close();
    bridges.delete(bridge);
  };
  t.after(() => {
    for (const bridge of bridges) close(bridge);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, open, close };
}

test("15: numeric revisions cannot overwrite an external edit after restart", (t) => {
  const { open, close } = fixture(t);
  const first = open();
  const { id } = first.createSpace({ name: "Example" });
  const before = first.readSpaceContext(id);
  const filename = first.getSpaceContextPath(id);
  close(first);
  fs.writeFileSync(filename, fs.readFileSync(filename, "utf8").replace("</summary>", "\n## Decisions\nkeep me\n</summary>"));
  const second = open();
  assert.throws(() => second.writeSpaceContext(id, "stale", before.revision), SpaceContextConflictError);
  assert.throws(() => second.writeSpaceContext(id, "stale", 1), SpaceContextConflictError);
  assert.equal(second.readSpaceContext(id).sections.Decisions, "keep me");
});

test("15: parsed summary alone drives CAS; stale sections, tidy and size boundaries", (t) => {
  const { open } = fixture(t);
  const a = open(), b = open();
  const { id } = a.createSpace({ name: "Brief", goal: "DB", initialContextMd: "preamble\n## 约定\nkeep\n## 进展\nold" });
  const before = b.readSpaceContext(id);
  assert.match(before.revision, /^[a-f0-9]{12}$/);
  a.updateSpace(id, { goal: "DB2" });
  assert.equal(a.readSpaceContext(id).revision, before.revision);
  const changed = a.writeSpaceContext(id, { sections: { 进展: "x".repeat(12000) } }, before.revision);
  assert.match(changed.content, /^preamble/);
  assert.equal(changed.needsTidy, true);
  assert.match(fs.readFileSync(a.getSpaceContextPath(id), "utf8"), /<goal>\nDB2/);
  assert.throws(() => b.writeSpaceContext(id, { sections: { 约定: "lost" } }, before.revision), e =>
    e instanceof SpaceContextConflictError && e.statusCode === 409 && e.modelDetails.current_revision === changed.revision
    && e.modelDetails.current_sections?.[0]?.content === "## 约定\nkeep" && !e.modelDetails.current_content_truncated);
  assert.throws(() => a.tidySpaceContext(id, "lost", changed.revision), /Locked/);
  assert.throws(() => a.writeSpaceContext(id, "x".repeat(32001), changed.revision), /too long/);
  a.tidySpaceContext(id, "## 约定\nkeep", changed.revision);
  assert.ok(fs.readFileSync(path.join(a.getSpaceDir(id), "context-archive.md"), "utf8").includes(changed.content));
  fs.writeFileSync(a.getSpaceContextPath(id), "x".repeat(32001));
  assert.throws(() => a.writeSpaceContext(id, "bad", changed.revision), e => e instanceof SpaceContextConflictError
    && e.modelDetails.current_content_truncated && e.modelDetails.current_summary?.length === 32000);
  assert.throws(() => a.writeSpaceContext(id, "bad", changed.revision, "task"), /read_only/);
});

test("16: split, migrate, merge, restore and stale writers keep one session link", t => {
  const { open, close } = fixture(t);
  const a = open();
  const src = a.createSpace({ name: "A" }), target = a.createSpace({ name: "B" });
  for (const sessionId of ["x", "y"]) a.upsertAssignment({ sessionId, spaceId: src.id, title: "done", state: "completed" });
  const stale = a.getAssignment("x")!;
  const split = { operationId: "split", opKind: "split", sourceSpaceId: src.id, sessionIds: ["x"], targetSpaceId: "new" } as const;
  assert.equal(a.governSpace({ ...split, sessionIds: ["x"], sourceRevision: 0 }).ok, false);
  assert.ok(a.governSpace({ ...split, sessionIds: ["x"] }).ok);
  assert.equal(a.getAssignment("y")!.spaceId, src.id);
  assert.equal(a.getAssignment("x")!.spaceId, "new");
  assert.throws(() => a.upsertAssignment(stale), /migration_required/);
  const move = { operationId: "move", opKind: "migrate", sourceSpaceId: "new", targetSpaceId: target.id } as const;
  assert.ok(a.governSpace(move).ok);
  assert.ok(a.governSpace({ operationId: "merge", opKind: "merge", sourceSpaceId: src.id, targetSpaceId: target.id }).ok);
  assert.equal(a.listSpaces().some(s => s.id === src.id), false);
  assert.equal(a.listSpaces({ includeArchived: true }).find(s => s.id === src.id)?.mergedInto, target.id);
  assert.equal(a.governSpace({ operationId: "invalid", opKind: "restore", sourceSpaceId: src.id }).ok, false);
  const archive = { operationId: "archive", opKind: "archive", sourceSpaceId: target.id } as const;
  assert.ok(a.governSpace(archive).ok);
  assert.throws(() => a.writeSpaceContext(target.id, "bad", a.readSpaceContext(target.id).revision), /archived/);
  close(a);
  const b = open();
  assert.ok(b.governSpace(archive).deduplicated);
  assert.ok(b.governSpace({ ...archive, operationId: "restore", opKind: "restore" }).ok);
  assert.deepEqual(b.bunnyDb.prepare("SELECT space_id FROM local_runtime_task_space_sessions").all().map(r => r.space_id), [target.id, target.id]);
});

for (const phase of ["after-stage", "after-commit"] as const) test(`16: ${phase} rollback or roll forward`, t => {
  const { open, close } = fixture(t);
  let armed = false;
  const a = open({ governanceFault: p => { if (armed && p === phase) throw new Error("injected"); } });
  const { id } = a.createSpace({ name: "Fault" });
  const input = { operationId: "fault", sourceSpaceId: id, opKind: "archive" } as const;
  armed = true;
  assert.throws(() => a.governSpace(input), /injected/);
  close(a);
  const b = open();
  assert.equal(b.listSpaces().length, phase === "after-stage" ? 1 : 0);
  assert.equal(Boolean(b.governSpace(input).deduplicated), phase === "after-commit");
  assert.ok(JSON.parse(fs.readFileSync(path.join(b.getSpaceDir(id), "meta.json"), "utf8")).archivedAtMs);
});

for (const opKind of ["restore", "merge", "migrate", "split"] as const) {
  for (const phase of ["after-stage", "after-commit"] as const) test(`16: ${opKind} ${phase} preserves links and retries once`, t => {
    const { open, close } = fixture(t);
    let armed = false;
    const a = open({ governanceFault: p => { if (armed && p === phase) throw new Error("fault"); } });
    const src = a.createSpace({ name: "From" });
    const target = opKind === "split" ? "split-new" : a.createSpace({ name: "To" }).id;
    a.upsertAssignment({ sessionId: "s", title: "Example", state: "completed", spaceId: src.id });
    if (opKind === "restore") assert.ok(a.governSpace({ opKind: "archive", sourceSpaceId: src.id, operationId: "prior" }).ok);
    const input = { opKind, sourceSpaceId: src.id, targetSpaceId: opKind === "restore" ? null : target, sessionIds: ["s"], operationId: "fault" };
    armed = true;
    assert.throws(() => a.governSpace(input), /fault/);
    close(a);
    const b = open();
    if (opKind !== "restore") assert.equal(b.getAssignment("s")?.spaceId, phase === "after-stage" ? src.id : target);
    assert.equal(Boolean(b.governSpace(input).deduplicated), phase === "after-commit");
    assert.ok(b.governSpace(input).deduplicated);
    assert.equal(b.getAssignment("s")?.spaceId, opKind === "restore" ? src.id : target);
    assert.equal(b.bunnyDb.prepare("SELECT * FROM local_runtime_task_space_sessions WHERE session_id='s'").all().length, 1);
  });
}

test("02: allowAlways matches exact session and command only; expiration denies a waiting call", t => {
  let now = 10;
  const { open } = fixture(t);
  const a = open({ nowMs: () => now });
  for (const id of ["first", "same", "other", "command"]) a.askPermission({ requestId: id,
    sessionId: id === "other" ? "other" : "s", spaceId: null, fingerprint: "fp", toolName: "run_command", summary: "ask",
    canonicalScope: "scope", commandLine: id === "command" ? "git diff" : "git status", riskLevel: "low", expiresAtMs: 20 });
  assert.deepEqual(a.replyPermissions(["first"], "allowAlways").resolvedIds, ["first", "same"]);
  assert.equal(a.listPendingPermissions().length, 2);
  now = 20;
  assert.equal(a.replyPermissions(["other"], "allowOnce").rejectedReason, "permission_expired");
  assert.equal(a.listPendingPermissions().length, 0);
});

test("02: approval batch is atomic, scoped and terminal across restart", t => {
  const { open, close } = fixture(t);
  const a = open(), b = open();
  let n = 0;
  a.on("permission.resolved", () => n++);
  for (const id of ["1", "2", "3"]) a.askPermission({ requestId: id, sessionId: "s", spaceId: null, fingerprint: "f", toolName: "t", summary: "ask", riskLevel: id === "2" ? "high" : "low" });
  assert.ok(b.replyPermissions(["1", "2"], "allowAlways").conflict);
  assert.ok(b.replyPermissions(["1"], "allowOnce", "pc", 2).conflict);
  assert.deepEqual(b.replyPermissions(["1"], "allowOnce", "phone", 1).resolvedIds, ["1"]);
  assert.equal(a.replyPermissions(["2", "1"], "deny").authoritativeDecision, "allowOnce");
  assert.equal(a.listPendingPermissions().length, 2);
  assert.equal(n, 1);
  close(a); close(b);
  const c = open();
  assert.equal(c.listPendingPermissions().length, 0);
  assert.equal(c.replyPermissions(["2"], "allowOnce").rejectedReason, "permission_expired");
  assert.equal(c.replyPermissions(["1"], "allowOnce").receipts?.["1"]?.decidedBy, "phone");
});

test("03: questionnaire owner, answer validation and once-only task event survive restart", t => {
  const { open, close } = fixture(t);
  const a = open();
  const q = a.askQuestionnaire({ requestId: "q", sessionId: "s", spaceId: null, agentName: "bunny", title: "ask", originTaskId: "task", async: true,
    steps: [{ id: "one", question: "Q", selectionMode: "multiple", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], allowFreeText: false }] });
  close(a);
  const b = open(), c = open();
  const good = [{ stepId: "one", selectedOptionIds: ["a"] }];
  assert.equal(b.validateAndReplyQuestionnaire("q", good, 1, { sessionId: "other" }).statusCode, 409);
  for (const bad of [[], [...good, ...good], [{ ...good[0]!, selectedOptionIds: ["a", "a"] }], [{ ...good[0]!, freeText: "extra" }]]) {
    assert.equal(b.validateAndReplyQuestionnaire("q", bad).statusCode, 400);
  }
  assert.equal(b.listPendingQuestionnaires().length, 1);
  assert.ok(b.validateAndReplyQuestionnaire("q", good, 42, { sessionId: "s", version: 1 }).ok);
  assert.ok(c.validateAndReplyQuestionnaire("q", good).alreadyAnswered);
  assert.equal(c.validateAndReplyQuestionnaire("q", [{ stepId: "one", selectedOptionIds: ["b"] }]).statusCode, 409);
  c.restorePendingQuestionnaire(q);
  assert.equal(c.listPendingQuestionnaires().length, 0);
  assert.equal(c.getQuestionnaireAnswer("q")?.submittedAt, 42);
  assert.equal(c.bunnyDb.prepare("SELECT * FROM local_runtime_assignment_task_events WHERE event_type='user_answer'").all().length, 1);
});

test("15: compaction replay, provenance, rollback, expiry and tiered budget", t => {
  let now = 10;
  const { open } = fixture(t);
  const a = open({ nowMs: () => now });
  a.appendMessage({ sessionId: a.mainSessionId, id: "m", role: "user", markdown: "original", turnId: "t", createdAtMs: 5 });
  const delta = { sessionId: a.mainSessionId, batchId: "b", coveredMessageIds: ["m"], baseRevision: 0,
    operations: [{ op: "add", kind: "constraint", sourceMessageId: "m", text: "keep" }] } as const;
  assert.throws(() => a.applyWorkingStateDelta({ ...delta, coveredMessageIds: [] }), /source_out/);
  const id = a.applyWorkingStateDelta(delta).entryIds[0]!;
  assert.equal(a.applyWorkingStateDelta(delta).replayed, 1);
  assert.throws(() => a.applyWorkingStateDelta({ ...delta, batchId: "different" }), /stale/);
  assert.ok(a.confirmWorkingState(id));
  const updated = a.supersedeWorkingState(id, "replace")!;
  assert.equal(a.rollbackWorkingState(updated.id)?.source?.messageId, "m");
  const q = a.addWorkingState("open_question", "why?");
  assert.ok(a.answerWorkingState(q.id, "because"));
  const wd = a.addWorkingState("constraint", "撤回");
  assert.ok(a.withdrawWorkingState(wd.id));
  assert.equal(a.closeWorkingState(wd.id), false);
  a.addWorkingState("constraint", "expires", { expiresAtMs: now + 1 });
  now++;
  assert.ok(a.listRecentlyClosedWorkingState().some(e => e.closeReason === "expired"));
  a.addWorkingState("open_question", "问".repeat(2600));
  const header = a.renderWorkingStateHeader();
  assert.ok(header.tokens <= 2500 && header.truncated > 0 && header.text.includes("keep"));
  assert.ok(a.renderGlobalConstraintExcerpt().join("").includes("keep"));
  now += 7 * 86400000;
  assert.equal(a.listRecentlyClosedWorkingState().length, 0);
});

// The child kills itself inside the production transaction callback. No JS finally/close can run.
for (const phase of ['after-stage','after-commit'] as const) test(`16 SIGKILL: all five operations ${phase}`, {timeout:20000}, t => {
  for (const opKind of ['archive','restore','merge','migrate','split'] as const) {
    const {dir,open,close}=fixture(t);
    const a=open();
    const src=a.createSpace({name:'source'}).id;
    const target=opKind==='split'?'split-new':opKind==='archive'||opKind==='restore'?null:a.createSpace({name:'target'}).id;
    a.upsertAssignment({sessionId:'s',title:'history',spaceId:src,state:'completed'});
    const file=path.join(dir,'check.txt');
    fs.writeFileSync(file,'kept');
    const art=a.captureArtifact({sessionId:'s',spaceId:src,name:'check.txt',path:file,role:'deliverable',mimeType:'text/plain',size:4,deliveredAtMs:1});
    if(opKind==='restore')assert.ok(a.governSpace({operationId:'before',sourceSpaceId:src,opKind:'archive'}).ok);
    const input={operationId:'kill',opKind,sourceSpaceId:src,targetSpaceId:target,...(opKind==='split'?{sessionIds:['s']}:{})};
    close(a);
    const code=`import {LocalBunnyRuntimeBridge} from ${JSON.stringify(new URL('../src/runtime-bridge.js',import.meta.url).href)};
      import fs from 'node:fs';
      const bridge=new LocalBunnyRuntimeBridge({bunnyDataDir:process.cwd(),governanceFault:phase=>{
        if(phase===${JSON.stringify(phase)}) {fs.writeFileSync('killed',phase);process.kill(process.pid,'SIGKILL');}
      }});
      bridge.governSpace(${JSON.stringify(input)});`;
    const result=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:dir,encoding:'utf8',timeout:5000,windowsHide:true});
    assert.ifError(result.error);
    assert.notEqual(result.status,0,`${opKind}: ${result.stderr}`);
    assert.ok(fs.existsSync(path.join(dir,'killed')),`${opKind}: ${result.stderr}`);
    const b=open();
    assert.equal(b.getAssignment('s')?.spaceId,phase==='after-commit' && target ? target : src);
    const retry=b.governSpace(input);
    assert.ok(retry.ok,JSON.stringify(retry));
    assert.equal(Boolean(retry.deduplicated),phase==='after-commit');
    assert.ok(b.governSpace(input).deduplicated);
    assert.equal(b.getAssignment('s')?.spaceId,target??src);
    assert.equal(b.getArtifact(art.id)?.spaceId,target??src);
    assert.equal(fs.readFileSync(b.artifactSnapshot(art.id),'utf8'),'kept');
    assert.equal(b.bunnyDb.prepare("SELECT count(*) n FROM local_runtime_task_space_sessions WHERE session_id='s'").get()?.n,1);
    assert.equal(b.bunnyDb.prepare('SELECT count(*) n FROM sunny_space_files').get()?.n,0);
    assert.equal(Boolean(JSON.parse(fs.readFileSync(path.join(b.getSpaceDir(src),'meta.json'),'utf8')).archivedAtMs),['archive','merge'].includes(opKind));
    close(b);
  }
});

test('19: repeated upgrade reconciles duplicate links, pending decisions and obsolete grants', t=>{
  const {open,close,dir}=fixture(t);
  const a=open();
  const src=a.createSpace({name:'authoritative'}),other=a.createSpace({name:'other'});
  a.upsertAssignment({sessionId:'s',spaceId:src.id,title:'task',state:'completed'});
  const file=path.join(dir,'versions');fs.writeFileSync(file,'before');
  const input={sessionId:'s',spaceId:src.id,name:'same.md',role:'deliverable' as const,path:file,mimeType:'text/plain',size:6,deliveredAtMs:1};
  const old=a.captureArtifact(input);
  const grant=a.createArtifactGrant(old.id,old.version!,60000)!;
  fs.writeFileSync(file,'after');a.captureArtifact(input);
  a.bunnyDb.exec('DROP INDEX sunny_unique_space_session; ALTER TABLE sunny_artifact_access DROP COLUMN superseded; UPDATE sunny_artifact_access SET revoked_at_ms=NULL');
  a.bunnyDb.prepare('INSERT INTO local_runtime_task_space_sessions(space_id,session_id,created_at_ms) VALUES(?,?,?)').run(other.id,'s',999999);
  a.askQuestionnaire({sessionId:'s',spaceId:src.id,agentName:'agent',title:'answer',requestId:'pending',steps:[{id:'step',question:'?',selectionMode:'single',options:[{id:'yes',label:'Y'}]}]});
  close(a);
  for(let i=0;i<2;i++){
    const b=open();
    assert.deepEqual(b.bunnyDb.prepare("SELECT space_id FROM local_runtime_task_space_sessions WHERE session_id='s'").all().map(x=>x.space_id),[src.id]);
    assert.equal(b.resolveArtifactGrant(grant.id),undefined);
    assert.ok(b.artifactAccess(old.id).superseded);
    assert.equal(b.listPendingQuestionnaires().length,1);
    close(b);
  }
});
