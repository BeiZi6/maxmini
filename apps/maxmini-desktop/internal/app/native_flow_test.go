package app

import (
	"bufio"
	"context"
	"github.com/egoist/mygo/ui"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNativeV2SessionControls(t *testing.T) { runNativeV2(t, "controls") }

func TestNativeV2GoalControls(t *testing.T) { runNativeV2(t, "goal") }

func TestNativeV2MemoryAndArtifactControls(t *testing.T) {
	runNativeV2(t, "library")
}

func TestNativeV2WorkbenchAndQuestionnaire(t *testing.T) {
	runNativeV2(t, "workbench")
}

// Run after pnpm build. Use a separate host per scenario so actions in the
// library always target the intended file. The save dialog and UI queue are local.
func runNativeV2(t *testing.T, scenario string) {
	if os.Getenv("SUNNY_NATIVE_V2") != "1" {
		t.Skip("set SUNNY_NATIVE_V2=1 after building the workspace host")
	}
	root, err := filepath.Abs("../../../..")
	if err != nil {
		t.Fatal(err)
	}
	base := filepath.Join(root, ".tmp")
	if err = os.MkdirAll(base, 0700); err != nil {
		t.Fatal(err)
	}
	dir, err := os.MkdirTemp(base, "native-v2-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	const start = `import fs from 'node:fs';import path from 'node:path';
 import { createLocalRuntimeHostV2 } from './packages/maxmini-host/dist/packages/maxmini-host/src/runtime/local-runtime-host-v2.js';
 const dir=process.argv[1];const runtime=await createLocalRuntimeHostV2({host:'127.0.0.1',port:0,dataDir:dir,workspaceRoot:dir,minimaxHomeDir:dir,compatSkillDirs:[],env:{MAGPIE_CONFIG_DIR:dir,SUNNY_GOAL_VERIFICATION:'subagent'},allowMagpieDefaultPortProbe:false,enableCronLoop:false,enableReportSweepLoop:false});
 const {origin}=await runtime.start();const sessionId=runtime.bridge.mainSessionId;
 const file=path.join(dir,'native.txt');fs.writeFileSync(file,'abc');
 const library=process.argv[2]==='library';
 if(process.argv[2]==='goal'){
 const {createServer}=await import('node:http');let count=0;
 const llm=createServer(async(req,res)=>{let raw='';for await(const b of req)raw+=b;
 const wire=JSON.parse(raw);const n=++count;
 if(n<=2)return;
 let delta={content:'已核对'};
 if(n===3)delta={tool_calls:[{index:0,id:'proposal',function:{name:'update_goal',arguments:JSON.stringify({status:'complete',summary:'native proof',evidence_paths:['native.txt']})}}]};
 if(n===5)delta={tool_calls:[{index:0,id:'evidence',function:{name:'read_file',arguments:JSON.stringify({path:'native.txt'})}}]};
 if(n===6 && JSON.stringify(wire.messages.at(-1)).includes('abc'))delta={content:JSON.stringify({verdict:'pass',evidence:['abc'],unchecked:[]})};
 res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:6,completion_tokens:3,total_tokens:9}})+'\n\ndata: [DONE]\n\n');
 });await new Promise(r=>llm.listen(0,'127.0.0.1',r));
 runtime.harness.updateConfig({mode:'live',provider:'local-proxy',apiFormat:'openai-chat',model:'fixture',baseUrl:'http://127.0.0.1:'+llm.address().port+'/v1',allowKeylessLocalBaseUrl:true});
 }else if(process.argv[2]==='controls'){
 const r=await fetch(origin+'/api/v1/bunny/sessions/'+sessionId+'/controls',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'create',kind:'checklist',title:'真实清单',text:'复核文件',revision:0})});if(!r.ok)throw Error('failed to create checklist');
 }else if(library){
 runtime.bridge.captureArtifact({sessionId,spaceId:null,name:'native.txt',path:file,role:'deliverable',size:3,mimeType:'text/plain',deliveredAtMs:1});
 const proposed=await fetch(origin+'/api/v1/bunny/memory',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId,content:'only after review'})});
 if(proposed.status!==201)throw Error('proposal failed');
 }else{
 const space=runtime.bridge.createSpace({name:'本地验收',initialContextMd:'# 验收\n## 推进建议\n复核用量；复核配对'});
 for(const state of ['running','stalled','failed','taken_over','waiting_approval','future']) {
   runtime.bridge.upsertAssignment({sessionId:'native-'+state,spaceId:space.id,title:'case-'+state,state});
 }
 for(const [name,role] of [['first.txt','deliverable'],['latest.txt','deliverable'],['evidence.txt','evidence']]) {
   runtime.bridge.captureArtifact({sessionId:'native-running',spaceId:space.id,name,path:file,role,size:3,mimeType:'text/plain',deliveredAtMs:1});
 }
 runtime.bridge.askQuestionnaire({sessionId,spaceId:null,version:1,requestId:'native-q',title:'确认验收范围',agentName:'Sunny',steps:[
  {id:'theme',question:'先检查哪种外观？',selectionMode:'single',options:[{id:'dark',label:'深色',recommended:true},{id:'light',label:'浅色'}]},
  {id:'comment',question:'有需要重点复核的细节吗？',selectionMode:'single',allowFreeText:true,options:[]},
  {id:'views',question:'需要检查哪些页面？（可多选）',selectionMode:'multiple',options:[{id:'chat',label:'会话'},{id:'usage',label:'用量'}]}
 ]});
 }
 console.log(origin);process.stdin.resume();process.stdin.once('end',async()=>{
  const answers=runtime.bridge.getQuestionnaireAnswer('native-q')?.answers;
  await runtime.stop();
  if(process.argv[2]==='workbench' && (answers?.[0]?.selectedOptionIds?.join()!=='light'||answers[1]?.freeText!=='revised'||answers[2]?.selectedOptionIds?.join()!=='chat,usage'))process.exit(2);
  process.exit(0);});`
	cmd := exec.Command("node", "--input-type=module", "-e", start, dir, scenario)
	cmd.Dir = root
	cmd.Stderr = os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		in.Close()
		if err := cmd.Wait(); err != nil {
			t.Error(err)
		}
	}()
	scanner := bufio.NewScanner(out)
	var origin string
	for scanner.Scan() {
		if strings.HasPrefix(scanner.Text(), "http://127.0.0.1:") {
			origin = scanner.Text()
			break
		}
	}
	if origin == "" {
		t.Fatal("host unavailable")
	}
	a := New(Config{HostOrigin: origin, DesktopVersion: "0.3.0"})
	updates := make(chan func(), 64)
	a.postUI = func(f func()) { updates <- f }
	dest := filepath.Join(dir, "saved.txt")
	a.pickSavePath = func(name string) (string, error) { return dest, nil }
	uiTest := ui.NewTester(a.View, 1184, 791)
	uiTest.Frame()
	frame := func() { uiTest.Frame(); uiTest.Frame() }
	click := func(label string) {
		t.Helper()
		if err := uiTest.Click(label); err != nil {
			t.Fatalf("click %s: %v", label, err)
		}
		frame()
		t.Log("clicked", label)
	}
	wait := func(n int) {
		t.Helper()
		for j := 0; j < n; j++ {
			select {
			case f := <-updates:
				f()
				frame()
			case <-time.After(5 * time.Second):
				t.Fatal("no UI update")
			}
		}
	}
	show := func(label string) {
		t.Helper()
		if _, ok := uiTest.Find(label); !ok {
			t.Fatal("missing", label)
		}
	}
	if scenario == "controls" {
		click("设置")
		click("会话控制")
		wait(1)
		click("PowerShell")
		wait(1)
		click("刷新状态")
		wait(1)
		if a.controls.data.ShellPreference != "powershell" {
			t.Fatal("shell not committed")
		}
		click("只读计划")
		wait(1)
		show("允许执行")
		click("逐次审阅写入")
		wait(1)
		show("恢复常规审批")
		click("固定")
		wait(1)
		show("取消固定")
		click("完成")
		wait(1)
		show("撤销完成")
		click("允许执行")
		wait(1)
		show("只读计划")
		if a.controls.data == nil || len(a.controls.data.Opened.Done) != 1 || !a.controls.data.Objects[0].Pinned || a.controls.data.Flags["plan"] {
			t.Fatal("controls not committed")
		}
		return
	}
	if scenario == "goal" {
		click("设置")
		click("会话目标")
		wait(1)
		show("启动目标")
		typeAt := func(label, text string) {
			t.Helper()
			r, ok := uiTest.Find(label)
			if !ok {
				t.Fatal("missing input label", label)
			}
			uiTest.ClickAt(r.X+20, r.Y+r.H+20)
			uiTest.Type(text)
			frame()
		}
		typeAt("新目标", "check native.txt")
		typeAt("请求次数", "12")
		if a.goal.objective != "check native.txt" || a.goal.limits[1] != "12" {
			t.Fatal("goal inputs not received", a.goal.objective, a.goal.limits)
		}
		frame()
		click("启动目标")
		wait(1)
		awaitCount := func(n int) {
			t.Helper()
			for i := 0; i < 80; i++ {
				g, err := a.client.Goal(context.Background(), a.activeSessionID, nil)
				if err == nil && g != nil && g.RequestsUsed >= n {
					return
				}
				time.Sleep(25 * time.Millisecond)
			}
			t.Fatal("no request", n)
		}
		awaitCount(1)
		click("暂停目标")
		wait(1)
		show("已暂停")
		click("编辑目标")
		show("修改目标")
		file := filepath.Join(t.TempDir(), "criteria.txt")
		if err := os.WriteFile(file, []byte("inspect native.txt"), 0600); err != nil {
			t.Fatal(err)
		}
		a.addGoalFile(file)
		wait(1)
		show("criteria.txt")
		click("保存目标")
		wait(1)
		show("资料 · criteria.txt")
		click("编辑目标")
		click("移除")
		click("保存目标")
		wait(1)
		if len(a.goal.data.Resources) != 0 || a.goal.data.RequestsUsed != 1 {
			t.Fatal("asset edit changed accounting")
		}
		click("继续目标")
		wait(1)
		awaitCount(2)
		click("暂停目标")
		wait(1)
		a.goal.limits[1] = "15"
		frame()
		click("保存限额")
		wait(1)
		click("继续目标")
		wait(1)
		awaitCount(6)
		for i := 0; i < 50; i++ {
			click("刷新目标")
			wait(1)
			if a.goal.data != nil && a.goal.data.Status == "complete" {
				break
			}
			time.Sleep(35 * time.Millisecond)
		}
		show("核验通过 · 已结案")
		if !strings.Contains(a.goal.data.Review, "abc") || a.goal.limits[1] != "15" {
			t.Fatal("missing proof or limits")
		}
		click("清除目标")
		click("确认清除")
		wait(1)
		show("启动目标")
		return
	}
	if scenario == "workbench" {
		boot, err := a.client.GetBootstrap(context.Background())
		if err != nil || len(boot.PendingQuestionnaires) != 1 || boot.Workbench == nil || len(boot.Workbench.InProgress) != 1 {
			t.Fatal("missing bootstrap", err)
		}
		wb := *boot.Workbench
		sp := wb.InProgress[0]
		if wb.CursorSeq != boot.CursorSeq || wb.AsOfMs <= 0 || sp.TotalTasks != 6 || sp.RunningCount != 1 || sp.StalledCount != 1 || sp.FailedCount != 1 || sp.AwaitingCount != 1 || sp.EndedCount != 2 || len(sp.SuggestedNextSteps) != 2 {
			t.Fatalf("unexpected projection: %+v", wb)
		}
		a.workbench = wb
		a.workbench.Stale = true
		frame()
		show("上次同步的事项，可能已过期")
		click("重新同步")
		wait(1)
		if a.workbench.Stale || a.workbench.Partial {
			t.Fatal("still stale")
		}
		show("建议：复核用量；复核配对")
		show("latest.txt")
		show("待同步")
		show("待处理 1 · 失败 1 · 停滞 1")
		click("已结束 · 2")
		uiTest.Advance(time.Second)
		frame()
		show("已接管")
		show("失败")
		q := boot.PendingQuestionnaires[0]
		a.addQuestion(q)
		frame()
		show("确认验收范围")
		click("深色 · 推荐")
		click("浅色")
		if a.questionAnswers(q) != nil {
			t.Fatal("incomplete answer")
		}
		r, ok := uiTest.Find("有需要重点复核的细节吗？")
		if !ok {
			t.Fatal("missing second question")
		}
		uiTest.ClickAt(r.X+24, r.Y+r.H+30)
		uiTest.Type("revised")
		frame()
		if *a.questFreeText[q.ID()]["comment"] != "revised" {
			t.Fatal("text input not received")
		}
		click("会话")
		click("用量")
		before, _ := uiTest.Find("提交回答")
		uiTest.Scroll(r.X+100, r.Y, 0, 190)
		frame()
		after, _ := uiTest.Find("提交回答")
		t.Log("submit geometry", before, after)
		if after.Y >= before.Y || after.H <= 0 {
			t.Fatal("cannot scroll down")
		}
		click("提交回答")
		wait(1)
		if len(a.questionnaires) != 0 {
			t.Fatal("still pending")
		}
		boot, err = a.client.GetBootstrap(context.Background())
		if err != nil || len(boot.PendingQuestionnaires) != 0 {
			t.Fatal("bootstrap did not clear")
		}
		return
	}
	click("设置")
	click("长期记忆")
	wait(1)
	show("only after review")
	click("允许写入")
	wait(1)
	show("已保存  1")
	click("关闭")
	wait(1)
	show("开启")
	click("撤回")
	click("确认撤回")
	wait(1)
	show("已保存  0")
	click("开启")
	wait(1)
	show("关闭")
	click("交付物")
	wait(1)
	show("native.txt")
	show("交付物 · 3 B · ba7816bf8f01cfea")
	click("预览")
	wait(2)
	show("abc")
	show("交付物 · 已读 · 3 B · ba7816bf8f01cfea")
	click("下载")
	wait(2)
	check := func() {
		data, err := os.ReadFile(dest)
		if err != nil || string(data) != "abc" {
			t.Fatal("save failed", err)
		}
	}
	check()
	click("授权 1 小时")
	wait(2)
	show("已授权")
	if err = os.Remove(dest); err != nil {
		t.Fatal(err)
	}
	click("按授权取件")
	wait(2)
	check()
	click("撤销授权")
	click("确认撤销授权")
	wait(2)
	show("链接已撤销")
	click("撤回文件")
	click("确认撤回文件")
	wait(2)
	show("已撤回")
	if _, ok := uiTest.Find("下载"); ok {
		t.Fatal("revoked download still present")
	}
}
