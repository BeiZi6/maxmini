package app

import (
	"bufio"
	"github.com/egoist/mygo/ui"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Run after pnpm build. Only the modal OS path choice is supplied by the test.
func TestNativeV2MemoryAndArtifactControls(t *testing.T) {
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
 const dir=process.argv[1];const runtime=await createLocalRuntimeHostV2({host:'127.0.0.1',port:0,dataDir:dir,workspaceRoot:dir,minimaxHomeDir:dir,compatSkillDirs:[],env:{MAGPIE_CONFIG_DIR:dir},allowMagpieDefaultPortProbe:false,enableCronLoop:false,enableReportSweepLoop:false});
 const {origin}=await runtime.start();const sessionId=runtime.bridge.mainSessionId;
 const file=path.join(dir,'native.txt');fs.writeFileSync(file,'abc');
 runtime.bridge.captureArtifact({sessionId,spaceId:null,name:'native.txt',path:file,role:'deliverable',size:3,mimeType:'text/plain',deliveredAtMs:1});
 const proposed=await fetch(origin+'/api/v1/bunny/memory',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId,content:'only after review'})});
 if(proposed.status!==201)throw Error('proposal failed');
 console.log(origin);process.stdin.resume();process.stdin.once('end',async()=>{await runtime.stop();process.exit(0)});`
	cmd := exec.Command("node", "--input-type=module", "-e", start, dir)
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
	uiTest := ui.NewTester(a.View, 1280, 820)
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
