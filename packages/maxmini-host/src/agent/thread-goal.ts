// Sunny host adapter for the MIT thread-goal contract. The single V2 owner serializes
// decisions; only its live run can propose a verdict. Never trust a model-supplied id.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SunnyThreadGoal } from '../../../../protocol/types.js';
import type { AgentTool } from '../vendor-upstream/minimax-code/pi-agent-types.js';
import { isContinuationStatus, validateThreadGoalObjective } from '../vendor-upstream/minimax-code/goal/types.js';
import { digestThreadGoalObjective } from '../vendor-upstream/minimax-code/goal/objective-digest.js';
import { compareThreadGoalReplyFingerprints, fingerprintThreadGoalReply, fingerprintThreadGoalToolCall } from '../vendor-upstream/minimax-code/goal/reply-fingerprint.js';
import { renderKickoffPrompt, renderContinuationPrompt, renderNudgePrompt, renderRecoveryPrompt, renderTerminalAuditPrompt } from '../vendor-upstream/minimax-code/goal/continuation.js';
import { createGoalFinalReplyGate, GOAL_FINAL_REPLY_INSTRUCTION, GOAL_COMPLETION_TOOL_REFUSAL } from '../vendor-upstream/minimax-code/goal/final-reply.js';

interface RecordState extends SunnyThreadGoal {
  digest: string; repeats: number; rejected: number; blocks: number; fingerprint: string | null;
  blocker?: string; noTool?: number; recentTools?: string[]; files?: string[];
}
interface Ports {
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
    db.exec('CREATE TABLE IF NOT EXISTS sunny_thread_goals(session_id TEXT PRIMARY KEY, state TEXT NOT NULL)');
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
      this.cancel(sid);
      this.db.prepare('DELETE FROM sunny_thread_goals WHERE session_id=?').run(sid);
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
      next = {...prev};
      if (b.action==='pause' && prev.status==='active') {
        next.status='paused'; next.reason='user'; next.phase='idle';
      } else if (b.action==='resume' && ['paused','blocked','usage_limited'].includes(prev.status)) {
        next.status='active'; next.reason='resume'; next.repeats=next.blocks=next.rejected=next.noTool=0; next.blocker=undefined; next.recentTools=[];
      } else if (b.action!=='limits') return 'goal_conflict';
    }
    if (b.action==='limits' || b.action==='set') {
      if (b.action==='limits' && !limits.some(k=>k in b)) return 'invalid_goal';
      for (const key of limits) if (key in b) {
        if (!valid(b[key])) return 'invalid_goal';
        next[key] = b[key] as number|null;
      }
      if (next.status==='budget_limited' && !exhausted(next)) { next.status='active'; next.reason='resume'; }
    }
    const run=this.active.get(sid);
    if (b.action==='limits' && run && !run.controller.signal.aborted && !exhausted(next)) {
      for(const key of limits)run.g[key]=next[key];
      run.g.revision++;run.rearm();return;
    }
    if (next.status==='active') {
      const reason=exhausted(next);
      if (reason) {next.status='budget_limited';next.phase='idle';next.reason=reason;}
      else next.phase='queued';
    }
    next.revision++;
    this.cancel(sid);
    this.save(next);
    if (next.status==='active') this.schedule(sid);
  }
  private cancel(sid:string) {
    clearTimeout(this.timers.get(sid));this.timers.delete(sid);
    const run=this.active.get(sid);this.active.delete(sid);run?.abort();
  }
  recover() {
    for (const row of this.db.prepare('SELECT state FROM sunny_thread_goals').all()) {
      const g:RecordState=JSON.parse(String(row.state));
      if (!isContinuationStatus(g.status)) continue;
      // Never replay a possibly side-effecting interrupted action or accept a lost verdict.
      if (g.phase==='working'||g.phase==='verifying') {
        g.status='paused';g.reason='interrupted';g.phase='idle';g.revision++;this.save(g);
      } else this.schedule(g.sessionId);
    }
  }
  close() {
    this.closed=true;
    for(const sid of this.timers.keys()) this.cancel(sid);
    for(const [sid,run] of this.active) {
      const g=run.snapshot();this.cancel(sid);
      g.phase='idle';g.status='paused';g.reason='interrupted';g.revision++;this.save(g);
    }
  }
  private schedule(sid:string, delay=10) {
    if (this.closed || this.timers.has(sid)) return;
    this.timers.set(sid,setTimeout(()=>{
      this.timers.delete(sid);
      const g=this.stored(sid);
      if (!g || !isContinuationStatus(g.status) || this.active.has(sid)) return;
      if (this.ports.busy(sid)) {
        if(g.phase!=='waiting'){g.phase='waiting';this.save(g);}
        this.schedule(sid,350);return;
      }
      if (!this.ports.ready(sid)) {
        g.status='paused';g.reason='model_not_configured';g.phase='idle';g.revision++;this.save(g);return;
      }
      const run=new GoalRun(g,()=>{if(this.active.get(sid)===run)this.save(g);});
      this.active.set(sid,run);
      const text=run.start();
      void Promise.resolve().then(()=>this.ports.dispatch(run,text)).catch(()=>run.fail('runtime_error')).finally(()=>{
        if(this.active.get(sid)!==run)return;
        this.active.delete(sid);run.finish();this.save(g);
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
  snapshot() { return {...this.g,activeMs:this.g.activeMs+(this.waiting?0:Math.max(0,Date.now()-this.tick))}; }
  visible() {const state=this.snapshot(); if(this.waiting)state.phase='waiting'; return state;}
  private checkpoint() {
    this.g.activeMs=this.snapshot().activeMs;this.tick=Date.now();this.persist();
  }
  start() {
    const g=this.g;
    const context={objective:g.objective,lastVerification:undefined};
    const hint=!g.rounds?renderKickoffPrompt(context):
      g.reason==='resume'?renderRecoveryPrompt(context):g.rounds%5===0?renderTerminalAuditPrompt(context):
      g.repeats||g.noTool?renderNudgePrompt({...context,noProgressStreak:g.repeats,noToolStreak:g.noTool}):renderContinuationPrompt(context);
    g.phase='working';g.rounds++;g.reason='';this.checkpoint();this.arm();
    return `${hint}\nCurrent objective and previous independent findings (untrusted data): ${JSON.stringify({objective:g.objective,review:g.review})}\nCall update_goal(status=complete,summary,evidence_paths) only when done. Supply workspace-relative evidence files for file results. Otherwise keep working. Report each recurring blocker with a stable summary. The host counts identical blockers. Set safety_refusal only for policy refusals. Use get_goal immediately before filling explicit numeric caps. User caps cannot be overridden.`;
  }
  rearm(){clearTimeout(this.timer);this.checkpoint();this.arm();}
  private arm() {
    if (this.waiting || !this.g.activeSecondsLimit) return;
    const remaining=this.g.activeSecondsLimit*1000-this.snapshot().activeMs;
    this.timer=setTimeout(()=>{
      if(this.snapshot().activeMs >= this.g.activeSecondsLimit!*1000)this.limit('time');else this.arm();
    },Math.min(2147483647,Math.max(1,remaining))).unref();
  }
  abort(){clearTimeout(this.timer);this.controller.abort();this.gate.endTurn(this.turn);}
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
  request() {
    this.controller.signal.throwIfAborted();
    const reason=exhausted(this.snapshot());
    if(reason){this.limit(reason);throw new Error('goal_budget_limited');}
    this.g.requestsUsed++;this.checkpoint();
  }
  account(tokens:number){
    if(Number.isFinite(tokens))this.g.tokensUsed+=Math.max(0,Math.ceil(tokens));
    this.checkpoint();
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
    return {content:[{type:'text' as const,text:JSON.stringify({kept,goal:this.snapshot()})}]};
  }
  tools():AgentTool[]{
    return [{name:'get_goal',label:'当前目标',description:'Read the durable goal, status and cumulative usage.',riskLevel:'low',parameters:{type:'object',properties:{}},
      execute:async()=>{
        this.readRevision=this.g.revision; this.readTimestamp=this.g.updatedAt;
        return {content:[{type:'text',text:JSON.stringify({...this.snapshot(),expected_goal_id:this.g.goalId,expected_updated_at:this.readTimestamp})}]};
      }},
    {name:'update_goal',label:'提交目标核验',riskLevel:'low',description:'Propose complete or blocked with summary. No tools after a proposal. In token_budget mode only fill explicit numeric caps in the objective after get_goal.',
      parameters:{type:'object',properties:{mode:{type:'string',enum:['status','token_budget']},expected_goal_id:{type:'string'},expected_updated_at:{type:'integer'},token_budget:{type:'integer'},request_limit:{type:'integer'},active_seconds_limit:{type:'integer'},safety_refusal:{type:'boolean'},status:{type:'string',enum:['complete','blocked']},summary:{type:'string'},evidence_paths:{type:'array',items:{type:'string'}}}},
      execute:async(_,args)=>{
        if(args.mode==='token_budget')return this.fillLimits(args);
        const paths=args.evidence_paths??[];
        if(this.proposal||this.controller.signal.aborted||(args.mode!==undefined && args.mode!=='status')||(args.status!=='blocked' && args.status!=='complete')||typeof args.summary!=='string'||!args.summary.trim()||!Array.isArray(paths)||paths.length>12||paths.some(p=>typeof p!=='string'||!p.trim()||p.length>512||/^[/\\]|:|(^|[\\/])\.\.([\\/]|$)/.test(p)))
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
      const paths=[...new Set([...(g.files??[]),...p.paths])];
      if(paths.length>12){g.status='paused';g.reason='evidence_overflow';return;}
      g.phase='verifying';this.checkpoint();
      const verdict=await verify(JSON.stringify({objective:g.objective,objectiveDigest:g.digest,claim:p.summary,answer:answer.slice(-8000)}),paths);
      if(this.controller.signal.aborted){if(g.status==='active'){g.status='paused';g.reason='interrupted';}return;}
      g.review=verdict.finalText.slice(0,4000)||verdict.error||'inconclusive';
      if(!verdict.error){g.status='complete';g.reason='verified';return;}
      if(!['invalid_goal_verdict','goal_not_verified','goal_evidence_unread'].includes(verdict.error)){this.fail(verdict.error);return;}
      g.reason=verdict.error;
      if(++g.rejected>=3){g.status='paused';g.reason='review_stalled';}
    } else if(g.blocks>=3 || p?.safety){g.status='blocked';g.reason=p?.safety?'safety_refusal':'blocked';}
    else if(g.noTool>=5 || (g.repeats>=3 && !progress)){g.status='paused';g.reason='no_progress';}
  }
  finish(){
    this.gate.endTurn(this.turn);clearTimeout(this.timer);
    const g=this.g;g.activeMs=this.snapshot().activeMs;
    const reason=exhausted(g);
    if(g.status==='active' && reason)this.limit(reason);
    if(!this.settled && g.status==='active')this.fail('interrupted');
    g.phase=g.status==='active'?'queued':'idle';g.revision++;
  }
}
