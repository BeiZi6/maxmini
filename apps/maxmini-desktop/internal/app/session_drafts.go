package app
import (
 "slices"
 "github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
)
type tabDraft struct { text,model,effort string; paths []string;next bool }
func (a *App)saveDraft(){a.tabs[a.activeSessionID]=tabDraft{a.draftText,a.sessionModelRef,a.selectedEffort,a.draftAttachments,a.nextTurn}}
func(a *App)restoreDraft(id string){
 d,ok:=a.tabs[id];if !ok {for _,s:=range a.chatSessions {if s.SessionID==id {d.model=s.ModelRef;d.effort=s.Effort}}}
 if d.effort=="" {d.effort="auto"}
 a.draftText,a.sessionModelRef,a.selectedEffort,a.draftAttachments,a.nextTurn=d.text,d.model,d.effort,d.paths,d.next
}
func(a *App)acceptDraft(id,text string,paths []string,r hostclient.MessageReceipt){
 if id==a.activeSessionID {a.saveDraft()};d:=a.tabs[id]
 if d.text==text && slices.Equal(d.paths,paths) {d.text="";d.paths=nil;a.tabs[id]=d}
 if r.MissingReason!="" {a.setToast("宿主已接收，模型暂不可用")}
 if id!=a.activeSessionID{return};a.restoreDraft(id)
 if r.UserMessage.ID!="" {for _,m:=range a.messages{if m.ID==r.UserMessage.ID{return}}
 i:=len(a.messages);for i>0 && r.UserMessage.TurnID!="" && a.messages[i-1].TurnID==r.UserMessage.TurnID {i--};a.messages=slices.Insert(a.messages,i,r.UserMessage)}
 a.chatList.FollowEnd=true;a.chatList.ScrollToEnd()
}
