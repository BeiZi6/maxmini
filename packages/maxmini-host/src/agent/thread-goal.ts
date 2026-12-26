// Sunny host adapter for the MIT thread-goal contract. The single V2 owner serializes
// decisions; only its live run can propose a verdict. Never trust a model-supplied id.
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { SunnyThreadGoal } from '../../../../protocol/types.js';
import type { AgentTool } from '../vendor-upstream/minimax-code/pi-agent-types.js';
import { isContinuationStatus, validateThreadGoalObjective } from '../vendor-upstream/minimax-code/goal/types.js';
import { digestThreadGoalObjective } from '../vendor-upstream/minimax-code/goal/objective-digest.js';
import { compareThreadGoalReplyFingerprints, fingerprintThreadGoalReply, fingerprintThreadGoalToolCall } from '../vendor-upstream/minimax-code/goal/reply-fingerprint.js';
import { renderKickoffPrompt, renderContinuationPrompt, renderNudgePrompt, renderRecoveryPrompt, renderTerminalAuditPrompt } from '../vendor-upstream/minimax-code/goal/continuation.js';
import { createGoalFinalReplyGate, GOAL_FINAL_REPLY_INSTRUCTION, GOAL_COMPLETION_TOOL_REFUSAL } from '../vendor-upstream/minimax-code/goal/final-reply.js';

import { meterFor, project, type MeteredGoal } from './goal-ledger.js';
import { verificationModeForRoute, type EvaluatorRouteKind } from '../vendor-upstream/minimax-code/goal/verification-policy.js';
import type { GoalResource } from '../../../../protocol/types.js';
interface RecordState extends MeteredGoal {
  pendingReview?:{answer:string;claim:string;paths:string[];route:string};
  childResults?:string[];
  scheduleKey?:string;
  reminders?:string[];
  waitForTimer?:boolean;
  digest: string; repeats: number; rejected: number; blocks: number; fingerprint: string | null;
  blocker?: string; noTool?: number; recentTools?: string[]; files?: string[];
}
function goalView(state:RecordState) {
  const {ledger,pendingReview,childResults,scheduleKey,reminders,waitForTimer,...view}=state;
  return view;
}
interface Ports {
  hold?(run:GoalRun):()=>void;
  executable?(sid:string):boolean;
  assetDir:string;
  concluded(sid:string,id:string):boolean;
  busy(sid: string): boolean;
  ready(sid: string): boolean;
  dispatch(run: GoalRun, text: string): Promise<void>;
  changed(goal: RecordState): void;
}
const limits = ['tokenBudget','requestLimit','activeSecondsLimit'] as const;
const valid = (value:unknown) => value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
function exhausted(g: RecordState) {
  if (g.tokenBudget && g.tokensUsed >= g.tokenBudget) return 'token';
  if (g.requestLimit && g.requestsUsed >= g.requestLimit) return 'requests';
  if (g.activeSecondsLimit && g.activeMs >= g.activeSecondsLimit * 1000) return 'time';
  return '';
}
export class ThreadGoals {
  private readonly active = new Map<string, GoalRun>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private closed = false;
  constructor(private db: DatabaseSync, private ports: Ports) {
    db.exec('CREATE TABLE IF NOT EXISTS sunny_goal_assets(id TEXT PRIMARY KEY, sid TEXT NOT NULL, digest TEXT)');
    if(!db.prepare('PRAGMA table_info(sunny_goal_assets)').all().some(c=>c.name==='digest'))db.exec('ALTER TABLE sunny_goal_assets ADD COLUMN digest TEXT');
    db.exec('CREATE TABLE IF NOT EXISTS sunny_thread_goals(session_id TEXT PRIMARY KEY, state TEXT NOT NULL)');
  }
  registerResource(sid:string,id:string,bytes:Buffer,save:()=>void){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('INSERT INTO sunny_goal_assets(id,sid,digest) VALUES (?,?,?)').run(id,sid,createHash('sha256').update(bytes).digest('hex'));
      save();this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private assetPath(id:string,name:string){
    const dir=this.ports.assetDir;
    if(!/^att_[a-f0-9]{12}$/.test(id)||path.basename(name)!==name||fs.lstatSync(dir).isSymbolicLink())throw Error('invalid_asset');
    return path.resolve(dir,`${id}-${name}`);
  }
  resource(sid:string,id:string):GoalResource|undefined{
    const row=this.db.prepare(`SELECT a.name,a.local_path,a.size_bytes,a.mime_type,g.digest FROM maxmini_attachments a
      JOIN sunny_goal_assets g ON g.id=a.attachment_id WHERE g.sid=? AND g.id=?`).get(sid,id);
    if(!row)return;
    try{
      const name=String(row.name),file=this.assetPath(id,name),stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.nlink!==1||stat.size!==row.size_bytes||file!==path.resolve(String(row.local_path)))return;
      if(createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==row.digest)return;
      return {attachmentId:id,name,sizeBytes:stat.size,mimeType:String(row.mime_type)};
    }catch{return;}
  }
  // Retire only dedicated goal uploads. A failed unlink leaves the private owner
  // intact so the next sweep can retry, never a generic downloadable attachment.
  retire(sid:string,ids?:string[]){
    const keep=new Set(this.stored(sid)?.resources?.map(r=>r.attachmentId));
    const rows=this.db.prepare(`SELECT g.id,a.name FROM sunny_goal_assets g JOIN maxmini_attachments a ON a.attachment_id=g.id WHERE g.sid=?`).all(sid);
    for(const row of rows){
      const id=String(row.id);
      if(keep.has(id)||(ids&&!ids.includes(id)))continue;
      try{fs.rmSync(this.assetPath(id,String(row.name)),{force:true});}catch{continue;}
      this.db.exec('BEGIN IMMEDIATE');
      try{
        this.db.prepare('DELETE FROM maxmini_attachments WHERE attachment_id=?').run(id);
        this.db.prepare('DELETE FROM sunny_goal_assets WHERE id=? AND sid=?').run(id,sid);
        this.db.exec('COMMIT');
      }catch(error){this.db.exec('ROLLBACK');throw error;}
    }
  }
  sweepResources(){
    const stale=this.db.prepare(`SELECT g.sid,g.id FROM sunny_goal_assets g JOIN maxmini_attachments a ON g.id=a.attachment_id WHERE a.uploaded_at_ms<?`).all(Date.now()-86400000);
    const byOwner=new Map<string,string[]>();
    for(const row of stale){const sid=String(row.sid);if(!byOwner.has(sid))byOwner.set(sid,[]);byOwner.get(sid)!.push(String(row.id));}
    for(const [sid,ids] of byOwner)this.retire(sid,ids);
  }
  resourceOwner(id:string){return this.db.prepare('SELECT sid FROM sunny_goal_assets WHERE id=?').get(id)?.sid;}
  bound(sid:string,id?:string){
    if(!id)return;
    const run=this.active.get(sid);
    if(!run || run.binding!==id || run.controller.signal.aborted)throw Error('goal_owner_inactive');
    return run;
  }
  wire(sid:string){const g=this.read(sid);return g?goalView(g):null;}
  // Scheduled messages are evidence for the next metered goal turn, never a normal chat wake.
  deliverReminder(sid:string, jobId:string, prompt:string) {
    const run=this.active.get(sid),g=run?.g??this.stored(sid);
    if(!g?.scheduleKey || !jobId.startsWith(`gcron_${g.scheduleKey}_`) || g.status!=='active' ||
       g.pendingReview || exhausted(run?.snapshot()??g) || run?.controller.signal.aborted || run?.completing ||
       (g.reminders?.length??0)>=16) throw Error('goal_reminder_inactive');
    g.waitForTimer=false;
    (g.reminders??=[]).push(prompt.slice(0,4000));
    this.save(g);
    if(!run)this.schedule(sid);
  }
  private disableTimers(g:RecordState){
    if(g.scheduleKey)this.db.prepare('UPDATE maxmini_cron_jobs SET enabled=0 WHERE session_id=? AND instr(job_id,?)=1').run(g.sessionId,`gcron_${g.scheduleKey}_`);
  }
  // Only a workbench request may reclaim a paused child. No replay of the parent's answer.
  reclaim(sid:string, oldBinding:string, id:string) {
    const current=this.active.get(sid);
    if(current)return !current.refusal() && current.binding===oldBinding && current.owns(id) && !current.controller.signal.aborted && !exhausted(current.snapshot()) ? current : undefined;
    const g=this.stored(sid);
    if(this.closed || this.ports.executable?.(sid)===false || !g || g.status!=='paused' || g.pendingReview || !['child_failed','awaiting_conclusion','interrupted','child_return'].includes(g.reason) ||
       !oldBinding.startsWith(g.goalId+':') || !g.children?.some(c=>c.kind==='assignment'&&c.id===id&&c.status!=='taken_over') ||
       exhausted(g) || this.ports.busy(sid) || !this.ports.ready(sid))return;
    const run=new GoalRun(g,()=>{if(this.active.get(sid)===run)this.save(g);});
    return run;
  }
  // The orchestrator commits the new generation first. Failed admission has no side effects.
  activateChild(run:GoalRun){
    const g=run.g,sid=g.sessionId;
    if(this.active.get(sid)===run)return;
    this.active.set(sid,run);
    const release=this.ports.hold?.(run);
    g.status='active';g.phase='waiting';g.reason='child_retry';g.revision++;
    run.rearm();
    void Promise.resolve().then(()=>run.settle('',null,async()=>{throw Error('unexpected_verification');})).catch(()=>run.fail('interrupted')).finally(()=>{
      try {
        if(this.active.get(sid)!==run)return;
        this.active.delete(sid);
        if(g.status==='active'){
          const pending=g.children?.some(c=>c.status==='awaitingConclusion'&&!this.ports.concluded(sid,c.id));
          const failed=g.children?.some(c=>c.kind==='assignment'&&!['taken_over','review_passed','awaitingConclusion'].includes(c.status));
          g.status='paused';g.reason=pending?'awaiting_conclusion':failed?'child_failed':'child_return';
          g.review=pending?'工作台尚有待确认的复核。':failed?'仍有未通过的任务。':'任务已复核，请确认后继续目标。';
        }
        run.finish();this.save(g);
      } finally {release?.();}
    });
  }
  private stored(sid:string): RecordState | null {
    const row = this.db.prepare('SELECT state FROM sunny_thread_goals WHERE session_id=?').get(sid);
    return row ? JSON.parse(String(row.state)) : null;
  }
  running(sid:string) { return this.active.has(sid); }
  read(sid:string): RecordState | null {
    const run = this.active.get(sid);
    return run ? run.visible() : this.stored(sid);
  }
  private save(g:RecordState) {
    g.updatedAt = Math.max(Date.now(),g.updatedAt+1);
    this.db.prepare('INSERT OR REPLACE INTO sunny_thread_goals VALUES (?,?)').run(g.sessionId,JSON.stringify(g));
    this.ports.changed(g);
  }
  change(sid:string, b:Record<string,unknown>): string | undefined {
    const prev = this.read(sid);
    if (this.closed || (prev && (b.goalId !== prev.goalId || b.revision !== prev.revision))) return 'goal_conflict';
    if (b.action === 'stop') {
      if (!prev) return 'goal_conflict';
      this.disableTimers(prev);
      this.cancel(sid);
      this.db.prepare('DELETE FROM sunny_thread_goals WHERE session_id=?').run(sid);
      this.retire(sid,prev.resources?.map(r=>r.attachmentId)??[]);
      return;
    }
    let next: RecordState;
    if (b.action === 'set') {
      if (prev && prev.status !== 'complete' || !prev && b.goalId) return 'goal_conflict';
      const objective = typeof b.objective === 'string' ? b.objective.trim() : '';
      if (validateThreadGoalObjective(objective,8000)) return 'invalid_goal';
      next = { sessionId:sid, goalId:`tg_${randomUUID()}`, objective, digest:digestThreadGoalObjective(objective),
        status:'active',phase:'queued',revision:0,rounds:0,tokensUsed:0,requestsUsed:0,activeMs:0,
        requestLimit:null,tokenBudget:null,activeSecondsLimit:null,updatedAt:0,review:'',reason:'',summary:'',
        repeats:0,blocks:0,rejected:0,fingerprint:null };
    } else {
      if (!prev || prev.status==='complete') return 'goal_conflict';
      next = structuredClone(prev);
      if (b.action==='pause' && prev.status==='active') {
        next.status='paused'; next.reason='user'; next.phase='idle';
      } else if(b.action==='edit') {
        if(typeof b.objective!=='string' || validateThreadGoalObjective(b.objective.trim(),8000))return 'invalid_goal';
        next.objective=b.objective.trim();
      } else if(b.action==='verify' && prev.status==='paused' && prev.reason==='verification_consent' && prev.pendingReview){
        next.status='active';next.reason='verify_confirmed';
      } else if (b.action==='resume' && !prev.pendingReview && ['paused','blocked','usage_limited'].includes(prev.status)) {
        for(const c of next.children??[]){
          if(c.status!=='awaitingConclusion')continue;
          if(!this.ports.concluded(sid,c.id))return 'goal_conflict';
          c.status='review_passed';
        }
        next.status='active'; next.reason='resume'; next.repeats=next.blocks=next.rejected=next.noTool=0; next.blocker=undefined; next.recentTools=[];
      } else if (b.action!=='limits') return 'goal_conflict';
    }
    if(b.action==='set'||b.action==='edit') {
      if('resourceIds' in b && !Array.isArray(b.resourceIds))return 'invalid_goal';
      const ids=b.resourceIds??(b.action==='edit'?prev?.resources?.map(r=>r.attachmentId):[])??[];
      if(!Array.isArray(ids)||ids.length>12||new Set(ids).size!==ids.length)return 'invalid_goal';
      next.resources=[];
      for(const id of ids){
        if(typeof id!=='string'||this.resourceOwner(id)!==sid)return 'invalid_goal';
        const asset=this.resource(sid,id);if(!asset)return 'invalid_goal';next.resources.push(asset);
      }
      const digest=digestThreadGoalObjective(JSON.stringify([next.objective,ids]));
      if(b.action==='edit' && prev?.digest===digest)return 'invalid_goal';
      Object.assign(next,{scheduleKey:randomUUID(),reminders:[],waitForTimer:false,digest,review:'',summary:'',repeats:0,blocks:0,rejected:0,noTool:0,blocker:undefined,fingerprint:null,recentTools:[],pendingReview:undefined,childResults:[],children:[],files:[]});
      if(b.action==='edit')next.reason='edited';
      project(next);
    }
    if (b.action==='limits' || b.action==='set') {
      if (b.action==='limits' && !limits.some(k=>k in b)) return 'invalid_goal';
      for (const key of limits) if (key in b) {
        if (!valid(b[key])) return 'invalid_goal';
        next[key] = b[key] as number|null;
      }
      if (next.status==='budget_limited' && !exhausted(next)) { next.status='active'; next.reason='resume'; }
    }
    if (next.status==='active' && this.ports.executable?.(sid)===false) return 'plan_read_only';
    const run=this.active.get(sid);
    if (b.action==='limits' && run && !run.controller.signal.aborted && !exhausted(next)) {
      for(const key of limits)run.g[key]=next[key];
      run.g.revision++;run.rearm();return;
    }
    if(next.pendingReview && next.reason!=='verify_confirmed'){next.status='paused';next.phase='idle';next.reason='verification_consent';}
    if (next.status==='active') {
      const reason=exhausted(next);
      if (reason) {next.status='budget_limited';next.phase='idle';next.reason=reason;}
      else next.phase='queued';
    }
    next.revision++;
    project(next,true);
    if(prev && (b.action==='edit'||b.action==='set'))this.disableTimers(prev);
    this.cancel(sid);
    this.save(next);
    if(prev?.resources?.length && (b.action==='edit'||b.action==='set'))this.retire(sid,prev.resources.map(r=>r.attachmentId));
    if (next.status==='active') this.schedule(sid);
  }
  private cancel(sid:string) {
    clearTimeout(this.timers.get(sid));this.timers.delete(sid);
    const run=this.active.get(sid);this.active.delete(sid);run?.abort();
  }
  recover() {
    this.sweepResources();
    for (const row of this.db.prepare('SELECT state FROM sunny_thread_goals').all()) {
      const g:RecordState=JSON.parse(String(row.state));
      const pendingChild=g.children?.some(c=>c.status==='running');
      project(g,true);
      if (!isContinuationStatus(g.status)) continue;
      // Never replay a possibly side-effecting interrupted action or accept a lost verdict.
      if (g.phase==='working'||g.phase==='verifying'||pendingChild) {
        g.status='paused';g.reason=g.pendingReview?'verification_consent':'interrupted';g.phase='idle';g.revision++;this.save(g);
      } else this.schedule(g.sessionId);
    }
  }
  close() {
    this.closed=true;
    for(const sid of this.timers.keys()) this.cancel(sid);
    for(const [sid,run] of this.active) {
      const g=structuredClone(run.snapshot());this.cancel(sid);project(g,true);
      g.phase='idle';g.status='paused';g.reason=g.pendingReview?'verification_consent':'interrupted';g.revision++;this.save(g);
    }
  }
  private schedule(sid:string, delay=10) {
    if (this.closed || this.timers.has(sid)) return;
    this.timers.set(sid,setTimeout(()=>{
      this.timers.delete(sid);
      const g=this.stored(sid);
      if (!g || !isContinuationStatus(g.status) || this.active.has(sid)) return;
      if(g.waitForTimer && g.scheduleKey && g.reason!=='resume' && !g.pendingReview && this.db.prepare('SELECT 1 FROM maxmini_cron_jobs WHERE session_id=? AND enabled=1 AND instr(job_id,?)=1').get(sid,`gcron_${g.scheduleKey}_`)) {
        if(g.phase!=='waiting'){g.phase='waiting';g.reason='scheduled';this.save(g);}
        this.schedule(sid,1500);return;
      }
      if(g.waitForTimer && g.reason!=='resume' && !g.pendingReview && !g.reminders?.length){
        g.waitForTimer=false;g.status='paused';g.phase='idle';g.reason='timer_removed';g.revision++;this.save(g);return;
      }
      g.waitForTimer=false;
      if (this.ports.busy(sid)) {
        if(g.phase!=='waiting'){g.phase='waiting';this.save(g);}
        this.schedule(sid,350);return;
      }
      if (this.ports.executable?.(sid)===false) {
        g.status='paused';g.reason='plan_read_only';g.phase='idle';g.revision++;this.save(g);return;
      }
      if (!this.ports.ready(sid)) {
        g.status='paused';g.reason=g.pendingReview?'verification_consent':'model_not_configured';g.phase='idle';g.revision++;this.save(g);return;
      }
      const run=new GoalRun(g,()=>{if(this.active.get(sid)===run)this.save(g);});
      this.active.set(sid,run);
      const text=run.start();
      void Promise.resolve().then(()=>this.ports.dispatch(run,text)).catch(()=>run.fail('runtime_error')).finally(()=>{
        if(this.active.get(sid)!==run)return;
        this.active.delete(sid);run.finish();if(g.status==='complete')this.disableTimers(g);this.save(g);
        if(g.status==='active') this.schedule(sid,100);
      });
    },delay).unref());
  }
}

type Proposal = { safety:boolean;status:'complete'|'blocked';summary:string;paths:string[] };
export class GoalRun {
  readonly controller=new AbortController();
  private timer?:NodeJS.Timeout;
  private tick=Date.now();
  private proposal?:Proposal;
  private settled=false;
  private readonly gate = createGoalFinalReplyGate();
  private readonly turn = {sessionId:'',turnId:randomUUID()};
  private readonly calls = new Set<string>();
  private readonly started = new Map<string, Record<string,unknown>>();
  private waiting = false;
  private readRevision?: number;
  private readTimestamp?: number;
  constructor(readonly g:RecordState,private persist:()=>void) { this.turn.sessionId=g.sessionId; }
  get binding(){return `${this.g.goalId}:${this.turn.turnId}`;}
  private cleanup=new Map<string,()=>void>();
  private joins=new Map<string,()=>{status:string;result:string}|undefined>();
  private route='';
  routeMatches(key:string){return this.route===key;}
  reviewing=false;
  bindRoute(kind:EvaluatorRouteKind, key:string, optIn:boolean) {
    this.route=key;this.g.verificationRoute=kind;
    this.g.verificationMode=optIn || verificationModeForRoute(kind)==='subagent'?'subagent':'confirm';
  }
  meter(sid:string,turn:string){return meterFor(this.g,sid,turn,this.controller.signal,()=>this.admit(),()=>this.checkpoint());}
  waitForReminder(){this.g.waitForTimer=true;this.checkpoint();}
  get scheduleKey(){return this.g.scheduleKey??=randomUUID();}
  replaceChild(id:string,status:string){
    this.joins.delete(id);this.cleanup.delete(id);
    const previous=this.g.children?.findLast(c=>c.id===id);
    if(previous)previous.status=status;
  }
  owns(id:unknown){return this.joins.has(String(id));}
  child(id:string,kind:string,poll:()=>{status:string;result:string}|undefined,stop:()=>void){
    if(this.owns(id))return;
    if(this.controller.signal.aborted){stop();return;}
    const previous=this.g.children?.find(c=>c.id===id);
    if(previous)previous.status='running';else (this.g.children??=[]).push({id,kind,status:'running'});this.joins.set(id,poll);this.cleanup.set(id,stop);this.checkpoint();
  }
  private async join(){
    if(!this.joins.size)return false;
    this.g.phase='waiting';this.checkpoint();
    let failed=false, pending=false;
    while(this.joins.size){
      this.controller.signal.throwIfAborted();
      for(const [id,poll] of this.joins){
        const done=poll();if(!done)continue;
        this.cleanup.delete(id);this.joins.delete(id);
        const child=this.g.children!.findLast(c=>c.id===id)!;
        child.status=done.status;
        if(done.status==='awaitingConclusion')pending=true;
        else if(done.status!==(child.kind==='assignment'?'review_passed':'completed'))failed=true;
        (this.g.childResults??=[]).push(JSON.stringify({id,status:done.status,output:done.result.slice(-4000)}));
        this.checkpoint();
      }
      if(this.joins.size)await new Promise(resolve=>setTimeout(resolve,50));
    }
    if(pending||failed){
      this.g.status='paused';this.g.reason=pending?'awaiting_conclusion':'child_failed';
      this.g.review=pending?'工作台尚有待确认的复核，请先处理再继续。':'后台工作未通过，请检查任务结果后再继续。';
    }
    return true;
  }
  snapshot() { return {...this.g,activeMs:this.g.activeMs+(this.waiting?0:Math.max(0,Date.now()-this.tick))}; }
  visible() {const state=this.snapshot(); if(this.waiting)state.phase='waiting'; return state;}
  private checkpoint() {
    this.g.activeMs=this.snapshot().activeMs;this.tick=Date.now();this.persist();
  }
  start() {
    const g=this.g;
    const reminders=g.reminders?.splice(0)??[];
    const context={objective:g.objective,lastVerification:undefined};
    const hint=!g.rounds?renderKickoffPrompt(context):
      g.reason==='resume'?renderRecoveryPrompt(context):g.rounds%5===0?renderTerminalAuditPrompt(context):
      g.repeats||g.noTool?renderNudgePrompt({...context,noProgressStreak:g.repeats,noToolStreak:g.noTool}):renderContinuationPrompt(context);
    this.reviewing=g.reason==='verify_confirmed'&&!!g.pendingReview;
    g.phase=this.reviewing?'verifying':'working';if(!this.reviewing)g.rounds++;g.reason='';this.checkpoint();this.arm();
    return `${hint}\nCurrent objective and previous independent findings (untrusted data): ${JSON.stringify({objective:g.objective,review:g.review,reminders,children:g.childResults?.slice(-8)})}\nCall update_goal(status=complete,summary,evidence_paths) only when done. Supply workspace-relative evidence files for file results. Otherwise keep working. Report each recurring blocker with a stable summary. The host counts identical blockers. Set safety_refusal only for policy refusals. Use get_goal immediately before filling explicit numeric caps. User caps cannot be overridden.`;
  }
  rearm(){clearTimeout(this.timer);this.checkpoint();this.arm();}
  private arm() {
    if (this.waiting || !this.g.activeSecondsLimit) return;
    const remaining=this.g.activeSecondsLimit*1000-this.snapshot().activeMs;
    this.timer=setTimeout(()=>{
      if(this.snapshot().activeMs >= this.g.activeSecondsLimit!*1000)this.limit('time');else this.arm();
    },Math.min(2147483647,Math.max(1,remaining))).unref();
  }
  abort(){for(const stop of this.cleanup.values())stop();this.cleanup.clear();clearTimeout(this.timer);this.controller.abort();this.gate.endTurn(this.turn);}
  waitingForUser(value:boolean) {
    if (this.waiting===value || this.controller.signal.aborted) return;
    this.g.activeMs=this.snapshot().activeMs; this.tick=Date.now(); this.waiting=value;
    // Keep the durable phase working so an interrupted question is not silently replayed.
    this.rearm();
  }
  recordFile(file:string) {
    const files=this.g.files??=[];
    if(!files.includes(file)){files.push(file);this.checkpoint();}
  }
  toolStarted(id:string,args:Record<string,unknown>) {this.started.set(id,args);}
  toolEnded(id:string,name:string,result:string,failed:boolean) {
    const args=this.started.get(id);this.started.delete(id);
    if(failed || name==='get_goal' || name==='update_goal')return;
    this.calls.add(fingerprintThreadGoalToolCall({name,arguments:args,result}));
  }
  get completing(){return this.proposal?.status==='complete';}
  retryEmpty() {
    const decision=this.gate.reviewResponse(this.turn,{content:[]});
    return decision.type==='retry'?decision.prompt:undefined;
  }
  private limit(reason:string){this.g.status='budget_limited';this.g.reason=reason;this.checkpoint();this.abort();}
  private admit() {
    this.controller.signal.throwIfAborted();
    const reason=exhausted(this.snapshot());
    if(reason){this.limit(reason);throw new Error('goal_budget_limited');}

  }
  refusal(){return this.gate.refuseToolCall(this)?.reason ?? (this.proposal?GOAL_COMPLETION_TOOL_REFUSAL:undefined);}
  private fillLimits(args:Record<string,unknown>) {
    const bad={isError:true,content:[{type:'text' as const,text:'invalid or outdated goal limit; call get_goal first'}]};
    if(this.controller.signal.aborted || this.proposal || args.expected_goal_id!==this.g.goalId ||
      this.readRevision!==this.g.revision || this.readTimestamp!==args.expected_updated_at || 'status' in args) return bad;
    const fields={requestLimit:'request_limit',tokenBudget:'token_budget',activeSecondsLimit:'active_seconds_limit'};
    const keys=limits.filter(k=>fields[k] in args);
    if(!keys.length || keys.some(k=>!valid(args[fields[k]]) || args[fields[k]]===null)) return bad;
    const kept=keys.filter(k=>this.g[k]!==null);
    for(const k of keys) if(this.g[k]===null)this.g[k]=args[fields[k]] as number;
    this.g.revision++; this.rearm();
    return {content:[{type:'text' as const,text:JSON.stringify({kept,goal:goalView(this.snapshot())})}]};
  }
  tools():AgentTool[]{
    return [{name:'get_goal',label:'当前目标',description:'Read the durable goal, status and cumulative usage.',riskLevel:'low',parameters:{type:'object',properties:{}},
      execute:async()=>{
        this.readRevision=this.g.revision; this.readTimestamp=this.g.updatedAt;
        return {content:[{type:'text',text:JSON.stringify({...goalView(this.snapshot()),expected_goal_id:this.g.goalId,expected_updated_at:this.readTimestamp})}]};
      }},
    {name:'update_goal',label:'提交目标核验',riskLevel:'low',description:'Propose complete or blocked with summary. No tools after a proposal. In token_budget mode only fill explicit numeric caps in the objective after get_goal.',
      parameters:{type:'object',properties:{mode:{type:'string',enum:['status','token_budget']},expected_goal_id:{type:'string'},expected_updated_at:{type:'integer'},token_budget:{type:'integer'},request_limit:{type:'integer'},active_seconds_limit:{type:'integer'},safety_refusal:{type:'boolean'},status:{type:'string',enum:['complete','blocked']},summary:{type:'string'},evidence_paths:{type:'array',items:{type:'string'}}}},
      execute:async(_,args)=>{
        if(args.mode==='token_budget')return this.fillLimits(args);
        const paths=args.evidence_paths??[];
        if(this.proposal||this.controller.signal.aborted||(args.mode!==undefined && args.mode!=='status')||(args.status!=='blocked' && args.status!=='complete')||typeof args.summary!=='string'||!args.summary.trim()||!Array.isArray(paths)||paths.length>512||paths.some(p=>typeof p!=='string'||!p.trim()||p.length>512||/^[/\\]|:|(^|[\\/])\.\.([\\/]|$)/.test(p)))
          return {isError:true,content:[{type:'text',text:'invalid_goal_proposal'}]};
        this.proposal={safety:args.safety_refusal===true,status:args.status,summary:args.summary.slice(0,4000),paths};
        this.gate.observeToolResult(this.turn,this,{toolName:'update_goal',isError:false,details:{proposal:{status:args.status,accepted:true}}});
        return {content:[{type:'text',text:args.status==='complete'?GOAL_FINAL_REPLY_INSTRUCTION:'Report the impediment. The host will check the blocked threshold.'}]};
      }}];
  }
  fail(reason:string){
    if(this.g.status!=='active')return;
    this.g.status=/429|quota|rate.limit/i.test(reason)?'usage_limited':'paused';
    this.g.reason=this.g.status==='usage_limited'?'provider_limit':'runtime_error';
  }
  async settle(answer:string, error:string|null, verify:(objective:string,paths:string[])=>Promise<{error?:string;finalText:string}>) {
    this.settled=true;
    const g=this.g;
    if(this.controller.signal.aborted && g.status==='active'){g.status='paused';g.reason='interrupted';return;}
    if(error||this.controller.signal.aborted){this.fail(error??'aborted');return;}
    if(await this.join()){
      if(g.status==='active'){g.reason='child_return';g.review='请核对已返回的后台结果。';}
      return;
    }
    if(g.reminders?.length){g.reason='reminder';return;}
    const fp=fingerprintThreadGoalReply(answer);
    g.repeats=(!fp||compareThreadGoalReplyFingerprints(g.fingerprint,fp)!=='different')?g.repeats+1:0;
    g.fingerprint=fp??null;
    const p=this.proposal;
    const history=g.recentTools??[];
    const progress=[...this.calls].some(key=>!history.includes(key));
    g.noTool=progress?0:(g.noTool??0)+1;
    g.recentTools=[...new Set([...history,...this.calls])].slice(-64);
    const blocker=p?.status==='blocked'?fingerprintThreadGoalReply(p.summary):undefined;
    g.blocks=blocker?(blocker===g.blocker?g.blocks+1:1):0;g.blocker=blocker;
    if(p)g.summary=p.summary;
    if(p?.status==='complete') {
      if(!answer.trim()){g.status='paused';g.reason='empty_reply';return;}
      const declared=[...answer.matchAll(/<media\s+[^>]*?src\s*=\s*["']([^"']+)["']/gi)].map(m=>m[1]!).filter(file=>!/^https?:\/\//i.test(file));
      const paths=[...new Set([...(g.files??[]),...p.paths,...declared])];
      if(g.verificationMode!=='subagent' && !this.reviewing){
        g.pendingReview={answer,claim:p.summary,paths,route:this.route};g.status='paused';g.reason='verification_consent';return;
      }
      g.phase='verifying';this.checkpoint();
      const batches=Math.max(1,Math.ceil(paths.length/10));
      let verdict:{error?:string;finalText:string}={finalText:''};
      for(let i=0;i<batches;i++){
        verdict=await verify(JSON.stringify({objective:g.objective,objectiveDigest:g.digest,claim:p.summary,answer:answer.slice(-8000),batch:i+1,batches,children:g.childResults?.slice(-8)}),paths.slice(i*10,i*10+10));
        if(verdict.error||this.controller.signal.aborted)break;
      }
      if(this.controller.signal.aborted){if(g.status==='active'){g.status='paused';g.reason='interrupted';}return;}
      g.pendingReview=undefined;
      if(verdict.error==='route_changed'){g.status='paused';g.reason='route_changed';return;}
      g.review=verdict.finalText.slice(0,4000)||verdict.error||'inconclusive';
      if(!verdict.error){g.status='complete';g.reason='verified';return;}
      if(!['invalid_goal_verdict','goal_not_verified','goal_evidence_unread'].includes(verdict.error)){this.fail(verdict.error);return;}
      g.reason=verdict.error;
      if(++g.rejected>=3){g.status='paused';g.reason='review_stalled';}
    } else if(g.blocks>=3 || p?.safety){g.status='blocked';g.reason=p?.safety?'safety_refusal':'blocked';}
    else if(g.noTool>=5 || (g.repeats>=3 && !progress)){g.status='paused';g.reason='no_progress';}
  }
  async confirm(route:string,verify:Parameters<GoalRun['settle']>[2]){
    const p=this.g.pendingReview!;
    this.route=p.route;
    if(route!==p.route){this.g.pendingReview=undefined;this.g.status='paused';this.g.reason='route_changed';return;}
    this.proposal={status:'complete',safety:false,summary:p.claim,paths:p.paths};
    await this.settle(p.answer,null,verify);
  }
  finish(){
    if(this.cleanup.size)this.abort();
    project(this.g,true);
    if(this.g.pendingReview && (this.g.status==='paused'||this.g.status==='usage_limited')){this.g.status='paused';this.g.reason='verification_consent';}
    this.gate.endTurn(this.turn);clearTimeout(this.timer);
    const g=this.g;g.activeMs=this.snapshot().activeMs;
    const reason=exhausted(g);
    if(g.status==='active' && reason)this.limit(reason);
    if(!this.settled && g.status==='active')this.fail('interrupted');
    g.phase=g.status==='active'?'queued':'idle';g.revision++;
  }
}
