import type { ResolvedAgentShell } from '../vendor-upstream/minimax-code/agent-shell/contracts.js';

export type CommandShell = ResolvedAgentShell | {family:'sh';executablePath:'/bin/sh';version:''};

export function commandLine(command:string,binding?:CommandShell):[string,string[]] {
  if(binding?.family==='git-bash')return [binding.executablePath,['--noprofile','--norc','-c',command]];
  if(binding?.family==='sh'||(!binding&&process.platform!=='win32'))return ['/bin/sh',['-c',command]];
  return [binding?.executablePath??'powershell.exe',['-NoProfile','-NonInteractive','-Command',command]];
}
