import { randomUUID, createHash } from 'node:crypto';
import { parseAgentShellPreference, selectAgentShell, type AgentShellPreference } from '../vendor-upstream/minimax-code/agent-shell/contracts.js';
import { createWindowsShellDetector } from '../vendor-upstream/minimax-code/agent-shell/windows-shell-detector.js';
import type { CommandShell } from './command-shell.js';
import type { MaxminiHostStore } from '../db/host-store.js';
import type { AgentTool } from '../vendor-upstream/minimax-code/pi-agent-types.js';

export type Target = 'browser' | 'computer' | 'connector';
export interface SessionDevice {
  readonly kind: Target;
  readonly id: string;
  readonly capabilities: readonly string[];
  invoke(operation: string, input: string, signal: AbortSignal): Promise<string>;
  release(reason: 'takeover' | 'revoke'): void;
}
const defaults = {
  plan: false, review: false, inspector: false, reminders: true, guard: true, reports: true,
  feedback: true, guide: true, observe: false, objects: true, pins: true, shell: true,
  working: true, schedules: true, tasks: true, skills: true, mcp: true,
};
type Flag = keyof typeof defaults;
type LocalObject = {id:string;kind:'canvas'|'checklist';title:string;text:string;pinned:boolean;done:number[]};
interface State {
  shellPreference?:AgentShellPreference; binding?:CommandShell;
  revision:number; flags:typeof defaults; prompt:string; objects:LocalObject[]; opened?:string;
  reactions:Record<string,string>; seen:string[]; telemetry:{turns:number;tools:number;failed:number};
  inspection?:{messages:number;chars:number;tools:number;sources:string[]};
}
function initial():State {
  return {revision:0,flags:{...defaults},prompt:'',objects:[],reactions:{},seen:[],telemetry:{turns:0,tools:0,failed:0}};
}
export class ControlError extends Error {
  constructor(readonly status:number, code:string){super(code);}
}
function reject(status:number,code:string):never {throw new ControlError(status,code);}
const text=(v:unknown,max:number)=>typeof v==='string'&&v.trim()&&v.length<=max?v.trim():reject(400,'invalid_text');
const readOnly = new Set(['read_file','search_files','send_to_user','ask_user','get_goal']);
const gates:Record<string,Flag>={run_command:'shell',working_state:'working',schedule_cron:'schedules',task_manage:'tasks',delegate_assignment:'tasks',manage_assignment:'tasks',load_skill:'skills'};

// Owned by the V2 host. Grants are deliberately process-local and exclusive across sessions.
export class SessionControls {
  private readonly detector=createWindowsShellDetector();
  private readonly approvals=new WeakMap<object,{sid:string;binding:CommandShell}>();
  private owners=new Map<SessionDevice,{sid:string;controller:AbortController}>();
  private readonly blocked:string[];
  private readonly capacity:number;
  private readonly disabled:Set<string>;
  constructor(private store:MaxminiHostStore, env:Record<string,string|undefined>,private devices:readonly SessionDevice[]=[]) {
    this.blocked=(env.SUNNY_BLOCK_TERMS??'').split('|').map(x=>x.trim().toLowerCase()).filter(Boolean);
    this.disabled=new Set((env.SUNNY_DISABLE_SERVICES??'').split(',').map(x=>x.trim()));
    const capacity=Number(env.SUNNY_OBJECT_LIMIT??32);
    this.capacity=Number.isSafeInteger(capacity)&&capacity>=0&&capacity<=100?capacity:32;
    const keys=devices.map(d=>d.kind+':'+d.id);
    if(new Set(keys).size!==keys.length || devices.some(d=>!d.id.trim()||!d.capabilities.length))throw Error('invalid_device_registry');
    store.db.exec('CREATE TABLE IF NOT EXISTS sunny_controls(sid TEXT PRIMARY KEY,state TEXT NOT NULL)');
  }
  enabled(key:string){return !this.disabled.has(key);}
  async prepareShell(sid:string,args:object){
    const before=this.state(sid);
    if(!before.flags.shell || before.flags.plan)reject(403,'session_tool_disabled');
    let binding=before.binding;
    if(!binding){
      const preference=before.shellPreference??'auto';
      if(process.platform==='win32'){
        const found=selectAgentShell(preference,await this.detector.detect());
        if(!found?.executablePath||!found.version)reject(503,'shell_unavailable');
        binding={schemaVersion:1,requestedPreference:preference,family:found.family,version:found.version,executablePath:found.executablePath,resolvedAt:Date.now()};
      }else binding={family:'sh',executablePath:'/bin/sh',version:''};
      const state=this.state(sid);
      if(state.revision!==before.revision)reject(409,'controls_changed');
      if(state.binding)binding=state.binding;
      else{state.binding=binding;this.save(sid,state,false);}
    }
    const fixed=binding;
    return {identity:`${fixed.family} ${fixed.version}|${fixed.executablePath}`,bind:()=>this.approvals.set(args,{sid,binding:fixed})};
  }
  async approvedShell(sid:string,args:object){
    const approval=this.approvals.get(args);this.approvals.delete(args);
    if(!approval||approval.sid!==sid)reject(403,'shell_not_approved');
    const b=approval.binding;
    if(b.family!=='sh'){
      const checked=await this.detector.validate(b);
      if(!checked.available||checked.executablePath!==b.executablePath||checked.family!==b.family||checked.version!==b.version)reject(503,'shell_changed');
    }
    const current=this.state(sid);
    if(!current.flags.shell||current.flags.plan||JSON.stringify(current.binding)!==JSON.stringify(b))reject(409,'shell_changed');
    return b;
  }
  private state(sid:string):State {
    const row=this.store.db.prepare('SELECT state FROM sunny_controls WHERE sid=?').get(sid);
    const s:State=row?JSON.parse(String(row.state)):initial();
    for(const k of Object.keys(defaults) as Flag[])if(!this.enabled(k))s.flags[k]=false;
    return s;
  }
  // Inspection and counters do not change grants or editable user data. Advancing the
  // edit revision for those writes would prevent an immediate in-flight revoke.
  private save(sid:string,s:State,edit=true){
    if(edit)s.revision++;
    this.store.db.prepare('INSERT OR REPLACE INTO sunny_controls VALUES(?,?)').run(sid,JSON.stringify(s));
  }
  flags(sid:string){return this.state(sid).flags;}
  policy(sid:string){
    const flags=this.flags(sid);
    return (name:string)=>this.allowed(sid,name,flags);
  }
  allowed(sid:string,name:string,f=this.flags(sid)){
    if(f.plan&&!readOnly.has(name))return false;
    const gate=name.startsWith('mcp__')?'mcp':Object.hasOwn(gates,name)?gates[name]:undefined;
    return (!gate||f[gate]) && (name!=='memory_store'||this.store.memoryPolicy().enabled);
  }
  prohibited(value:string){return this.blocked.some(term=>value.toLowerCase().includes(term));}
  prompt(sid:string){
    const s=this.state(sid);
    return [s.flags.shell&&!s.flags.plan?`Command shell: ${s.binding?.family??(process.platform==='win32'?(s.shellPreference==='git-bash'?'git-bash':'PowerShell (preferred)'):'sh')} ${s.binding?.version??''}. Use its syntax.`:'',s.flags.plan?'Read-only planning. Explain the plan. Only the user may enable execution.':'',
      s.prompt&&this.enabled('prompt')?`User session preference: ${s.prompt}`:'',
      s.flags.reminders&&s.flags.guide&&!s.seen.includes('first')?'First message: give a short practical next step.':''].filter(Boolean);
  }
  inspect(sid:string,messages:number,chars:number,tools:number){
    const s=this.state(sid);
    if(!s.flags.inspector)return;
    const sources=['host',...(s.prompt&&this.enabled('prompt')?['session']:[]),...(s.flags.plan?['plan']:[])];
    s.inspection={messages,chars,tools,sources};this.save(sid,s,false);
  }
  observe(sid:string,stage:'first'|'task'|'tool'|'report'|'failed'){
    const s=this.state(sid);
    let changed=false;
    if(s.flags.guide&&!s.seen.includes(stage)&&stage!=='failed'&&stage!=='tool'){s.seen.push(stage);changed=true;}
    if(s.flags.observe&&stage!=='task'&&stage!=='report'){
      s.telemetry[stage==='first'?'turns':stage==='tool'?'tools':'failed']++;changed=true;
    }
    if(changed)this.save(sid,s,false);
  }
  private release(d:SessionDevice,reason:'takeover'|'revoke'){
    const lease=this.owners.get(d);this.owners.delete(d);lease?.controller.abort();
    if(lease)try{d.release(reason);}catch{/* Local grant stays revoked even if transport has gone away. */}
  }
  close(sid?:string){for(const [d,l] of this.owners)if(!sid||sid===l.sid)this.release(d,'revoke');}
  forget(sid:string){this.close(sid);this.store.db.prepare('DELETE FROM sunny_controls WHERE sid=?').run(sid);}
  deviceTools(sid:string):AgentTool[]{
    return this.devices.filter(d=>this.owners.get(d)?.sid===sid).map(d=>{
      const lease=this.owners.get(d)!;
      const name=`${d.kind}_use_${createHash('sha256').update(d.id).digest('hex').slice(0,16)}`;
      return {name,label:`${d.kind} · ${d.id}`,description:`Only ${d.kind} ${d.id}. Operations: ${d.capabilities.join(', ')}`,
        riskLevel:'high',requiresApproval:true,parameters:{type:'object',properties:{operation:{type:'string',enum:[...d.capabilities]},input:{type:'string'}},required:['operation','input']},
        execute:async(_,a,signal)=>{
          const op=String(a.operation);
          if(this.owners.get(d)!==lease||!d.capabilities.includes(op)||!this.allowed(sid,name))throw Error('device_unavailable');
          const joined=signal?AbortSignal.any([signal,lease.controller.signal]):lease.controller.signal;
          joined.throwIfAborted();const output=await d.invoke(op,String(a.input),joined);joined.throwIfAborted();
          return {content:[{type:'text',text:output.slice(0,16000)}]};
        }} as AgentTool;
    });
  }
  snapshot(sid:string,channels:string[]){
    const s=this.state(sid);
    const report=s.flags.reports?this.store.db.prepare(`SELECT COUNT(*) AS calls,COALESCE(SUM(input_tokens+output_tokens+cache_read_tokens+cache_write_tokens+unattributed_tokens),0) AS tokens, COALESCE(SUM(unattributed_tokens),0) AS unattributed FROM usage_events WHERE session_id=?`).get(sid):undefined;
    const last=s.flags.feedback?this.store.db.prepare("SELECT id FROM maxmini_persisted_messages WHERE session_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(sid):undefined;
    const devices=this.devices.filter(d=>this.enabled(d.kind)).map(d=>({kind:d.kind,id:d.id,capabilities:d.capabilities,granted:this.owners.get(d)?.sid===sid}));
    const missing=['browser','computer','connector'].filter(k=>!devices.some(d=>d.kind===k));
    const objects=s.flags.objects?s.objects.filter(o=>this.enabled(o.kind)).map(o=>({id:o.id,kind:o.kind,title:o.title,pinned:s.flags.pins&&o.pinned})).sort((a,b)=>Number(b.pinned)-Number(a.pinned)):[];
    const current=objects.find(o=>o.id===s.opened);
    return {sessionId:sid,revision:s.revision,flags:s.flags,report,devices,unavailable:missing,channels,
      shellPreference:s.shellPreference??'auto',shellFamily:s.binding?.family,shellVersion:s.binding?.version,shellSelectable:process.platform==='win32',
      prompt:this.enabled('prompt')?s.prompt:'',inspection:s.flags.inspector?s.inspection:undefined,telemetry:s.flags.observe?s.telemetry:undefined,
      guide:s.flags.guide?(!s.seen.includes('first')?'发送第一条消息':!s.seen.includes('task')?'尝试派发一项任务':!s.seen.includes('report')?'查看返回的任务报告':'已完成'):undefined,
      messageId:last?.id,reaction:last?s.reactions[String(last.id)]:undefined,objects,capacity:this.capacity,used:s.objects.length,
      opened:current?{...s.objects.find(o=>o.id===current.id)!,pinned:current.pinned}:undefined};
  }
  change(sid:string,b:Record<string,unknown>,busy:boolean){
    const s=this.state(sid);
    if(b.revision!==s.revision)reject(409,'controls_changed');
    const action=b.action;
    if(busy && !['takeover','revoke'].includes(String(action)))reject(409,'session_busy');
    if(action==='flag'){
      const key=String(b.key) as Flag;
      if(!Object.hasOwn(defaults,key)||!this.enabled(key)||typeof b.value!=='boolean')reject(400,'invalid_feature');
      s.flags[key]=b.value;
      if(!s.flags.inspector)delete s.inspection;
      if(!s.flags.observe)s.telemetry=initial().telemetry;
      if(s.flags.plan)this.close(sid);
    }else if(action==='shell'&&this.enabled('shell')&&process.platform==='win32'){
      try{s.shellPreference=parseAgentShellPreference(b.text);}catch{reject(400,'invalid_shell');}
      delete s.binding;
    }else if(action==='prompt'&&this.enabled('prompt')){
      s.prompt=b.text===''?'':text(b.text,1000);if(this.prohibited(s.prompt))reject(403,'content_blocked');
    }else if(action==='reset'&&this.enabled('reset')){
      if(b.confirm!==true)reject(400,'confirm_reset');
      this.close(sid);this.save(sid,{...initial(),revision:s.revision,objects:s.objects});return;
    }else if(action==='react'&&s.flags.feedback){
      const id=text(b.id,128);
      if(!this.store.db.prepare("SELECT 1 FROM maxmini_persisted_messages WHERE session_id=? AND id=? AND role='assistant'").get(sid,id))reject(404,'message_not_found');
      if(b.text==='up'||b.text==='down')s.reactions[id]=b.text;
      else if(b.text==='')delete s.reactions[id];else reject(400,'invalid_reaction');
    }else if(action==='grant'||action==='takeover'||action==='revoke'){
      const d=this.devices.find(x=>x.id===b.id&&x.kind===b.kind&&this.enabled(x.kind));
      if(!d)reject(503,'device_unavailable');
      if(action==='grant'){
        if(this.owners.has(d)||s.flags.plan||b.confirm!==true)reject(409,'grant_refused');
        this.owners.set(d,{sid,controller:new AbortController()});
      }else{
        if(this.owners.get(d)?.sid!==sid)reject(409,'not_granted');this.release(d,action);
      }
    }else if(s.flags.objects){
      if(action==='create'){
        if((b.kind!=='canvas'&&b.kind!=='checklist')||!this.enabled(b.kind))reject(400,'invalid_kind');
        if(s.objects.length>=this.capacity)reject(409,'local_capacity_reached');
        const content=text(b.text,12000);
        if(b.kind==='checklist'&&content.split('\n').length>100)reject(400,'too_many_items');
        s.opened=randomUUID();s.objects.push({id:s.opened,title:text(b.title,80),kind:b.kind,text:content,pinned:false,done:[]});
      }else{
        const item=s.objects.find(o=>o.id===b.id&&this.enabled(o.kind));
        if(!item)reject(404,'object_missing');
        if(action==='open')s.opened=item.id;
        else if(action==='pin'&&s.flags.pins)item.pinned=!item.pinned;
        else if(action==='save'&&item.kind==='canvas'){item.text=text(b.text,12000);s.opened=item.id;}
        else if(action==='toggle'&&item.kind==='checklist'){
          const n=b.index;if(typeof n!=='number'||!Number.isInteger(n)||n<0||n>=item.text.split('\n').length)reject(400,'invalid_item');
          item.done=item.done.includes(n)?item.done.filter(x=>x!==n):[...item.done,n];
        }else if(action==='remove'&&b.confirm===true){s.objects=s.objects.filter(o=>o!==item);if(s.opened===item.id)delete s.opened;}
        else reject(400,'invalid_action');
      }
    }else reject(403,'disabled');
    this.save(sid,s);
  }
}

// Compare actual results, not just repeated arguments. A changed file counts as progress.
export function repetitionGuard(){
  let last='',count=0;
  return (name:string,args:unknown,result:unknown)=>{
    const key=createHash('sha256').update(JSON.stringify([name,args,result])).digest('hex');
    count=key===last?count+1:1;last=key;
    return count>=3?'No progress: three or more identical tool results. Change approach or explain the blocker.':'';
  };
}
