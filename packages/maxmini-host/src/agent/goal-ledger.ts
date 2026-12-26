import { randomUUID } from 'node:crypto';
import type { GoalRequestKind, SunnyThreadGoal } from '../../../../protocol/types.js';

type Usage = {inputTokens:number;outputTokens:number;cacheReadTokens?:number;cacheWriteTokens?:number;estimated?:boolean;totalTokens:number};
export interface Entry {
  id:string; kind:GoalRequestKind; sessionId:string; turnId:string;
  phase:'reserved'|'settled'|'unknown'; usage?:Usage;
}
export interface MeteredGoal extends SunnyThreadGoal { ledger?:Entry[] }

// Rows and their projection share one atomic SQLite state write. Never infer old
// requests from chat history, and never void an interrupted request optimistically.
export function project(g:MeteredGoal, interrupted=false) {
  const rows=g.ledger??=[];
  const a:NonNullable<SunnyThreadGoal['accounting']>=g.accounting??={version:2,legacyRequests:g.requestsUsed,workRequests:0,graceRequests:0,reservedRequests:0,unknownRequests:0,usageIncomplete:g.requestsUsed>0,byKind:{}};
  if(!g.tokenUsage && !g.tokensUsed)g.tokenUsage={input:0,output:0,cacheRead:0,cacheWrite:0};
  if(interrupted)for(const child of g.children??[])if(child.status==='running')child.status='interrupted';
  if(interrupted)for(const row of rows)if(row.phase==='reserved'){row.phase='unknown';a.unknownRequests++;a.reservedRequests--;a.usageIncomplete=true;}
  return a;
}
export function meterFor(g:MeteredGoal, sessionId:string,turnId:string,signal:AbortSignal,admit:()=>void,save:()=>void) {
  let current:Entry|undefined;
  return {
    signal,
    request(kind:GoalRequestKind='decision') {
      signal.throwIfAborted();
      if(current){
        const a=project(g);current.phase='unknown';current=undefined;
        a.reservedRequests--;a.unknownRequests++;a.usageIncomplete=true;save();
      }
      admit();
      const a=project(g);
      current={id:randomUUID(),sessionId,turnId,kind,phase:'reserved'};
      g.ledger!.push(current); g.requestsUsed++; a.reservedRequests++;
      (a.byKind[kind]??={requests:0,tokens:0}).requests++;
      save();
    },
    account(_total:number,u?:Usage) {
      if(!current || signal.aborted || current.phase!=='reserved')return;
      const a=project(g), row=current; current=undefined;
      row.phase='settled';a.reservedRequests--;
      if(row.kind==='grace')a.graceRequests++;
      if(row.kind==='work')a.workRequests++;
      if(!u || u.estimated)a.usageIncomplete=true;
      const n=(v?:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:0;
      const input=n(u?.inputTokens), output=n(u?.outputTokens), cacheRead=n(u?.cacheReadTokens),cacheWrite=n(u?.cacheWriteTokens);
      const sum=input+output+cacheRead+cacheWrite;
      const tokens=Math.max(n(_total),n(u?.totalTokens),sum);
      if(tokens!==sum)a.usageIncomplete=true;
      row.usage={inputTokens:input,outputTokens:output,cacheReadTokens:cacheRead,cacheWriteTokens:u?.cacheWriteTokens===undefined?undefined:cacheWrite,totalTokens:tokens,estimated:u?.estimated};
      if(g.tokenUsage){
        if(tokens>sum)g.tokenUsage.unattributed=(g.tokenUsage.unattributed??0)+tokens-sum;
        g.tokenUsage.input+=input;g.tokenUsage.output+=output;g.tokenUsage.cacheRead+=cacheRead;g.tokenUsage.cacheWrite+=cacheWrite;
        if(u?.cacheWriteTokens===undefined)g.tokenUsage.cacheWriteUnreported=true;
      }
      a.byKind[row.kind]!.tokens+=tokens; g.tokensUsed+=tokens;save();
    },
  };
}
