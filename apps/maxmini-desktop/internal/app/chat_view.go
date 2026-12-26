package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
)

func (a *App) viewChatPane(c *ui.Context, p Palette) {
	ui.Column(c).Fill().Background(p.Background).Children(func() {
		ui.Box(c).FillWidth().Grow(1).Children(func() {
			if len(a.messages) == 0 {
				a.viewEmptyChatHero(c, p)
			} else {
				ui.List(c.Key("chat-list"), &a.chatList, len(a.messages)).
					Fill().
					ItemKey(func(i int) any {
						if i >= 0 && i < len(a.messages) {
							return a.messages[i].ID
						}
						return i
					}).
					Rows(func(row ui.ListRow) {
						if row.Index < 0 || row.Index >= len(a.messages) {
							return
						}
						a.viewChatMessageRow(row.Context, p, a.messages[row.Index])
					})
			}

			// Alma cvBtnSize (32.5) circular floating smart scroll buttons (on-demand spring visibility)
			if len(a.messages) > 0 {
				const btnSize = float32(32.5)
				offset, content, viewport := a.chatList.Metrics()
				scrollable := content > viewport+28
				atEnd := a.chatList.AtEnd() || (content-viewport-offset) <= 28
				showUp := scrollable && offset > 24
				showDown := scrollable && !atEnd
				if showUp || showDown {
					ui.Column(c).Absolute().Right(22).Bottom(16).Gap(7).Children(func() {
						if showUp {
							upBtn := ui.Box(c.Key("smart-scroll-up")).Size(btnSize, btnSize).Radius(btnSize/2).Background(p.Popover).Border(1, p.Border).Shadow(0, 6, 18, -4, p.CardShadow).Center().Cursor(ui.CursorPointer).Tooltip("单击回到回复开头，双击回到顶部").
								Transition(ui.ElementTransition{Enter: &ui.Motion{Y: 6, Opacity: 0}, Exit: &ui.Motion{Y: 4, Opacity: 0}, Animation: &MotionSnappySpring})
							if upBtn.Hovered() {
								upBtn.Background(p.CardHover)
							}
							applyTactileButtonPose(upBtn, false, 0.93)
							if upBtn.Clicked() {
								a.handleSmartScrollUp()
							}
							upBtn.Draw(func(pt *ui.Painter, r ui.Rect) {
								drawIconArrowUp(pt, ui.Rect{X: r.X + 8.5, Y: r.Y + 8.5, W: 15.5, H: 15.5}, p.Foreground)
							})
						}

						if showDown {
							dnBtn := ui.Box(c.Key("smart-scroll-down")).Size(btnSize, btnSize).Radius(btnSize/2).Background(p.Popover).Border(1, p.Border).Shadow(0, 6, 18, -4, p.CardShadow).Center().Cursor(ui.CursorPointer).Tooltip("跟随最新消息").
								Transition(ui.ElementTransition{Enter: &ui.Motion{Y: 6, Opacity: 0}, Exit: &ui.Motion{Y: 4, Opacity: 0}, Animation: &MotionSnappySpring})
							if dnBtn.Hovered() {
								dnBtn.Background(p.CardHover)
							}
							applyTactileButtonPose(dnBtn, false, 0.93)
							if dnBtn.Clicked() {
								a.handleSmartScrollDown()
							}
							dnBtn.Draw(func(pt *ui.Painter, r ui.Rect) {
								drawIconArrowDown(pt, ui.Rect{X: r.X + 8.5, Y: r.Y + 8.5, W: 15.5, H: 15.5}, p.Foreground)
							})
						}
					})
				}
			}
		})

if len(a.approvals)+len(a.questionnaires)>0 {
 ui.Scroll(c.Key("pending")).FillWidth().MaxHeight(338).Children(func(){
 ui.Column(c).FillWidth().Children(func(){
 for _,req:= range a.approvals { a.viewApprovalCard(c,p,req) }
 for _,q:= range a.questionnaires {a.viewQuestionnaireCard(c,p,q)}
 })
 })
}

		a.viewStopGeneration(c, p)
		a.viewComposerDock(c, p)
	})
}

func effortLabelZH(tier string) string {
	switch tier {
	case "auto":
		return "自动 (Auto)"
	case "off":
		return "关闭"
	case "on":
		return "开启"
	case "minimal":
		return "最低"
	case "low":
		return "低"
	case "medium":
		return "中"
	case "high":
		return "高"
	case "xhigh":
		return "超高"
	default:
		return tier
	}
}

func effortPillShortLabel(pref string) string {
	if pref == "" || pref == "auto" {
		return "Auto"
	}
	return effortLabelZH(pref)
}

func (a *App) supportedEffortsForUI() ([]string, bool) {
	if entry := a.findCatalogModel(a.activeChatModelRef()); entry != nil {
		if !entry.Reasoning || len(entry.SupportedEfforts) == 0 {
			return nil, false
		}
		return entry.SupportedEfforts, true
	}
	if cap := a.runtimeCfg.EffortCapability; cap != nil {
		if cap.Kind == "fixed_only" || !cap.SupportsEffortControl {
			return nil, false
		}
		if len(cap.SupportedEfforts) > 0 {
			return cap.SupportedEfforts, true
		}
	}
	return []string{"off", "low", "medium", "high"}, true
}

func (a *App) viewEmptyChatHero(c *ui.Context, p Palette) {
	svc := c.Services()
	ui.Column(c).Fill().Center().Padding(32).Gap(12).Children(func() {
		if bm := a.ensureAvatarBitmap(); bm != nil {
			ui.Box(c).Padding(3).Radius(32).Background(p.Card).Border(1, p.Border).Shadow(0, 6, 20, -4, p.CardShadow).Children(func() {
				ui.Image(c, bm).Size(56, 56).Radius(28)
			})
		}
		ui.Text(c, "Sunny").FontSize(19).FontWeight(600).TextColor(p.Foreground)
		sub := "已连接本机宿主机"
		if a.runtimeCfg.Model != "" {
			sub = "已连接 · " + a.runtimeCfg.Model
		} else if !a.magpieStatus.Online && !a.runtimeCfg.Ready {
			sub = "尚未绑定模型线路"
		}
		ui.Text(c, sub).FontSize(13).TextColor(p.MutedFg)
		if a.runtimeCfg.Model == "" && !a.magpieStatus.Online {
			if solidPillButton(c, "empty-copy-agent-cfg", "复制 Agent 自动配置指令", false, false, p).Clicked() {
				a.copyAgentConfigPrompt(svc)
			}
		}
	})
}

func (a *App) viewCopyMarkdownButton(c *ui.Context, p Palette, msgID, rawMarkdown string) {
	svc := c.Services()
	copied := a.copiedMsgID == msgID && !a.copiedMsgAt.IsZero() && c.Now().Sub(a.copiedMsgAt) < 2*time.Second
	btn := ui.Box(c.Key("copy-md-"+msgID)).Size(22, 22).Radius(6).Center().Cursor(ui.CursorPointer).Tooltip("Copy Markdown source")
	if btn.Hovered() {
		btn.Background(p.HoverFill)
	}
	if btn.Clicked() {
		svc.WriteClipboard(rawMarkdown)
		a.copiedMsgID = msgID
		a.copiedMsgAt = c.Now()
		a.setToast("Markdown copied to clipboard")
		c.After(2 * time.Second)
	}
	btn.Draw(func(pt *ui.Painter, r ui.Rect) {
		iconRect := ui.Rect{X: r.X + 4, Y: r.Y + 4, W: 14, H: 14}
		if copied {
			drawIconCheck(pt, iconRect, p.Green)
		} else {
			drawIconCopy(pt, iconRect, p.MutedFg)
		}
	})
}

func (a *App) viewChatMessageRow(c *ui.Context, p Palette, msg hostclient.ChatMessage) {
	ui.Row(c).FillWidth().Justify(ui.Center).PaddingX(24).PaddingY(10).Children(func() {
		ui.Column(c).FillWidth().MaxWidth(740).Children(func() {
			content := msg.Content()
			if msg.Role == "user" {
				// Exact Alma ChatUserBg right-aligned pill bubble with full Markdown + native MD copy
				ui.Row(c).FillWidth().Justify(ui.End).AlignItems(ui.Start).Gap(6).Children(func() {
					a.viewCopyMarkdownButton(c, p, msg.ID, content)
					ui.Column(c).MaxWidth(560).PaddingX(15).PaddingY(10).Radius(16).Background(p.ChatUserBg).Border(1, p.Hairline).Gap(6).Children(func() {
						if len(msg.Attachments) > 0 {
							ui.Row(c).Wrap().Gap(5).Children(func() {
								for _, att := range msg.Attachments {
									label := att.Name
									if label == "" {
										label = filepath.Base(att.LocalPath)
									}
									statusTag(c, label, p.Foreground, p.Secondary)
								}
							})
						}
						if strings.TrimSpace(content) != "" {
							markdown.View(c, content, &a.userMdOpts)
						}
					})
				})
				return
			}

			// Assistant (Sunny): clean borderless Alma editorial prose with full-format GFM/Math/Alerts Markdown
			ui.Column(c).FillWidth().Gap(7).Children(func() {
				ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
					if bm := a.ensureAvatarBitmap(); bm != nil {
						ui.Image(c, bm).Size(22, 22).Radius(11)
					} else {
						ui.Box(c).Size(22, 22).Radius(11).Background(p.Secondary)
					}
					ui.Text(c, "Sunny").FontSize(12.5).FontWeight(600).TextColor(p.Foreground)
					if msg.Streaming {
						lbl := "思考中…"
						if msg.ToolProgress != "" {
							lbl = msg.ToolProgress
						}
						statusTag(c, lbl, p.SecondaryFg, p.Secondary)
					}
					ui.Spacer(c)
					if !msg.Streaming {
						a.viewCopyMarkdownButton(c, p, msg.ID, content)
					}
				})
				if msg.ThinkingText != "" || msg.EffortResolved != "" {
					a.viewThinkingDisclosure(c, p, msg)
				}
				ui.Box(c).FillWidth().PaddingStart(30).Children(func() {
					if msg.Streaming {
						markdown.Stream(c, content, &a.mdOpts)
					} else {
						markdown.View(c, content, &a.mdOpts)
					}
				})
			})
		})
	})
}

func (a *App) viewThinkingDisclosure(c *ui.Context, p Palette, msg hostclient.ChatMessage) {
	if a.thinkingExpanded == nil {
		a.thinkingExpanded = map[string]bool{}
	}
	open := a.thinkingExpanded[msg.ID]
	title := "思考过程"
	if msg.Streaming {
		title = "思考中"
	}
	if msg.EffortResolved != "" {
		resZH := effortLabelZH(msg.EffortResolved)
		if msg.EffortMode == "auto" {
			if msg.Streaming {
				title = fmt.Sprintf("思考中 · Auto (%s)", resZH)
			} else {
				title = fmt.Sprintf("思考过程 · Auto · %s", resZH)
			}
		} else {
			title = fmt.Sprintf("%s · %s", title, resZH)
		}
	}
	ui.Column(c.Key("think-box-"+msg.ID)).FillWidth().PaddingStart(30).Gap(6).Children(func() {
		header := ui.Row(c.Key("think-toggle-"+msg.ID)).PaddingX(10).PaddingY(5).Radius(8).Background(p.RecessedWell).Border(1, p.Hairline).AlignItems(ui.Center).Gap(6).Cursor(ui.CursorPointer)
		if header.Hovered() {
			header.Background(p.HoverFill)
		}
		if header.Clicked() {
			a.thinkingExpanded[msg.ID] = !open
		}
		header.Children(func() {
			ui.Box(c).Size(12, 12).Draw(func(pt *ui.Painter, r ui.Rect) {
				if open {
					drawIconChevronDown(pt, r, p.MutedFg)
				} else {
					drawIconChevronRight(pt, r, p.MutedFg)
				}
			})
			ui.Text(c, title).FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
			if open && msg.EffortReason != "" {
				ui.Spacer(c)
				meta := "智能判档 · " + msg.EffortReason
				if msg.EffortLatencyMs > 0 {
					meta = fmt.Sprintf("%s · %dms", meta, msg.EffortLatencyMs)
				}
				ui.Text(c, meta).FontSize(10.5).TextColor(p.MutedFg)
			}
		})
		if open && msg.ThinkingText != "" {
			ui.Box(c).FillWidth().Padding(10, 12).Radius(9).Background(p.RecessedWell).Border(1, p.Hairline).Children(func() {
				ui.Text(c, msg.ThinkingText).FontSize(12).TextColor(p.MutedFg)
			})
		}
	})
}

func (a *App) handleSmartScrollUp() {
	now := time.Now()
	a.chatList.FollowEnd = false
	if !a.lastUpClickAt.IsZero() && now.Sub(a.lastUpClickAt) <= 300*time.Millisecond {
		a.lastUpClickAt = time.Time{}
		a.chatList.ScrollTo(0, ui.Start)
		return
	}
	a.lastUpClickAt = now
	first, last := a.chatList.Visible()
	target := first
	for i := last; i >= 0; i-- {
		if i < len(a.messages) && a.messages[i].Role == "assistant" {
			target = i
			break
		}
	}
	if target < 0 {
		target = 0
	}
	a.chatList.ScrollTo(target, ui.Start)
}

func (a *App) handleSmartScrollDown() {
	a.chatList.FollowEnd = true
	a.chatList.ScrollToEnd()
}

func (a *App) readClipboardMarkdown(fallbackPlain func() string) (string, bool) {
	if a.clipboardMarkdownReader != nil {
		return a.clipboardMarkdownReader(fallbackPlain)
	}
	return readNativeClipboardMarkdown(fallbackPlain)
}

func replaceSelectionRunes(current string, start, end int, insertion string) string {
	runes := []rune(current)
	if start > end {
		start, end = end, start
	}
	if start < 0 {
		start = 0
	}
	if end < 0 {
		end = 0
	}
	if start > len(runes) {
		start = len(runes)
	}
	if end > len(runes) {
		end = len(runes)
	}
	return string(runes[:start]) + insertion + string(runes[end:])
}

// handleNativeMarkdownPaste intercepts Cmd/Ctrl+V via TextAreaBase.OnTextKey before the editor's
// default plain-text paste runs. When the clipboard contains semantic HTML (CF_HTML), it converts
// it to clean GFM Markdown and writes directly via k.SetText; when there is no rich HTML, it returns
// false so the editor performs lossless native plain-text Markdown paste with caret/undo intact.
func (a *App) handleNativeMarkdownPaste(k ui.TextKey, svc ui.Services) bool {
	pasted, fromHTML := a.readClipboardMarkdown(func() string {
		return svc.ReadClipboard()
	})
	if !fromHTML || pasted == "" {
		return false
	}
	start, end := k.Selection()
	updated := replaceSelectionRunes(k.Text(), start, end, pasted)
	k.SetText(updated)
	a.setToast("Pasted rich content as Markdown")
	return true
}

func (a *App) viewApprovalCard(c *ui.Context, p Palette, req hostclient.PermissionRequest) {
	ui.Row(c).FillWidth().Justify(ui.Center).PaddingX(24).PaddingY(4).Children(func() {
		ui.Column(c.Key("perm-"+req.RequestID)).FillWidth().MaxWidth(740).Padding(13).Radius(14).Background(p.Card).Border(1, p.Border).Gap(8).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
				ui.Box(c).Size(22, 22).Radius(6).Background(p.AmberSoft).Center().Draw(func(pt *ui.Painter, r ui.Rect) {
					drawIconShield(pt, ui.Rect{X: r.X + 4, Y: r.Y + 4, W: 14, H: 14}, p.Amber)
				})
				ui.Text(c, "需要你的授权确认").FontSize(12.5).FontWeight(600).TextColor(p.Foreground)
				statusTag(c, req.ToolName, p.SecondaryFg, p.Secondary)
				if req.RiskLevel == "high" {
					statusTag(c, "高危 · 仅单次", p.Destructive, p.AmberSoft)
				}
				ui.Spacer(c)
			})
			if len(req.Summary)>180 || strings.Count(req.Summary, "\n")>2 {
				ui.Scroll(c.Key("summary-"+req.RequestID)).FillWidth().Height(122).Children(func(){
					ui.Text(c, req.Summary).FillWidth().FontSize(12.5).LineHeight(1.42).TextColor(p.SecondaryFg)
				})
			} else {
				ui.Text(c, req.Summary).FillWidth().FontSize(12.5).LineHeight(1.42).TextColor(p.SecondaryFg)
			}
ui.Text(c,a.requestSource(req.SessionID,req.SpaceID)+"  ·  "+req.CanonicalScope).FontSize(11).TextColor(p.MutedFg)
			if req.CommandLine != "" {
				ui.Box(c).FillWidth().PaddingX(10).PaddingY(6).Radius(8).Background(p.CodeBlockBg).Border(1, p.CodeBlockEdge).Children(func() {
					ui.Text(c, req.CommandLine).FontSize(11.5).TextColor(p.Foreground)
				})
			}
if a.pendingBusy[req.RequestID] {ui.Text(c,"正在确认…").FontSize(12).TextColor(p.MutedFg);return}
if req.ExpiresAtMs>0 && time.Now().UnixMilli()>=req.ExpiresAtMs {ui.Text(c,"已过期").FontSize(12).TextColor(p.MutedFg);return}
			ui.Row(c).Gap(8).PaddingY(2).Children(func() {
				if solidPillButton(c, "perm-once-"+req.RequestID, "批准一次", true, false, p).Clicked() {
					a.submitPermissionDecision(req.RequestID, "allowOnce")
				}
				if req.CanAllowAlways() {
					if solidPillButton(c, "perm-always-"+req.RequestID, "本会话允许", false, false, p).Clicked() {
						a.submitPermissionDecision(req.RequestID, "allowAlways")
					}
				}
				if pillActionButton(c, "perm-deny-"+req.RequestID, "拒绝", false, p, nil).Clicked() {
					a.submitPermissionDecision(req.RequestID, "deny")
				}
			})
		})
	})
}

func (a *App) submitPermissionDecision(requestID, decision string) {
 if a.pendingBusy[requestID] {return}
 var pending hostclient.PermissionRequest
 for _,req:=range a.approvals { if req.RequestID==requestID && (req.Status==""||req.Status=="pending") && (req.ExpiresAtMs==0||req.ExpiresAtMs>time.Now().UnixMilli()) && (decision!="allowAlways"||req.CanAllowAlways()) {pending=req;break} }
 if pending.SessionID=="" || a.audit{return};a.pendingBusy[requestID]=true
 go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		res, err := a.client.ReplyPermission(ctx, pending, decision)
a.runOnUI(func(){
 delete(a.pendingBusy,requestID)
 for _,r:=range a.approvals {if r.RequestID==requestID && r.Version!=pending.Version {return}}
 if err!=nil {
 a.setToast("审批提交失败，请重试："+err.Error())
				return
			}
if !res.Conflict && (res.RejectedReason!="" || !sliceContainsStr(res.ResolvedIDs,requestID) && !(res.Deduplicated && res.AuthoritativeDecision==decision)) { a.setToast("宿主机未确认该请求，请刷新后重试");return }
 removed:=map[string]bool{requestID:true}
			for _, id := range res.ResolvedIDs {
				removed[id] = true
			}
			kept := a.approvals[:0]
			for _, r := range a.approvals {
				if !removed[r.RequestID] {
					kept = append(kept, r)
				}
			}
			a.approvals = kept
			if res.Conflict {
a.setToast("其他设备已处理："+map[string]string{"allowOnce":"批准一次","allowAlways":"本会话允许","deny":"拒绝"}[res.AuthoritativeDecision])
			} else {
				a.setToast("已提交审批决定")
			}
		})
	}()
}

func (a *App) viewQuestionnaireCard(c *ui.Context, p Palette, q hostclient.QuestionnaireRequest) {
	qID := q.ID()
	ui.Row(c).FillWidth().Justify(ui.Center).PaddingX(24).PaddingY(4).Children(func() {
		ui.Column(c.Key("quest-"+qID)).FillWidth().MaxWidth(740).Padding(13).Radius(14).Background(p.Card).Border(1, p.Border).Gap(9).Children(func() {
			title := q.Title
			if title == "" {
				title = "需要你补充决定"
			}
			ui.Text(c, title).FontSize(13).FontWeight(600).TextColor(p.Foreground)
ui.Text(c,a.requestSource(q.SessionID,q.SpaceID)).FontSize(11).TextColor(p.MutedFg)
if q.ExpiresAtMs>0 && time.Now().UnixMilli()>=q.ExpiresAtMs {ui.Text(c,"问卷已过期").FontSize(12).TextColor(p.MutedFg);return}
if a.questSelectedIDs[qID]==nil {a.questSelectedIDs[qID]=map[string][]string{}}
if a.questFreeText[qID]==nil {a.questFreeText[qID]=map[string]*string{}}
			for _, step := range q.Steps {
				isMulti := strings.EqualFold(step.SelectionMode, "multiple")
				ui.Text(c, step.Question).FontSize(12.5).TextColor(p.SecondaryFg)
				ui.Row(c).Wrap().Gap(6).Children(func() {
					curIDs := a.questSelectedIDs[qID][step.ID]
					for _, opt := range step.Options {
optID:=opt.ID
if optID=="" {continue}
						selected := sliceContainsStr(curIDs, optID)
label:=opt.Label
if opt.Recommended {label+=" · 推荐"}
if pillActionButton(c,"qopt-"+qID+"-"+step.ID+"-"+optID,label,selected,p,nil).Tooltip(opt.Description).Clicked() {
							if isMulti {
								a.questSelectedIDs[qID][step.ID] = toggleStrInSlice(curIDs, optID)
							} else {
								a.questSelectedIDs[qID][step.ID] = []string{optID}
							}
						}
					}
				})
if a.questFreeText[qID][step.ID]==nil {a.questFreeText[qID][step.ID]=new(string)}
if step.AllowFreeText==nil || *step.AllowFreeText {
label:="补充说明（可选）";if len(step.Options)==0 || step.AllowFreeText!=nil {label="补充说明或直接回答…"}
ui.TextInput(c.Key("qft-"+qID+"-"+step.ID),a.questFreeText[qID][step.ID]).FillWidth().Placeholder(label)
}
}
answers:=a.questionAnswers(q)
if a.pendingBusy[qID] {ui.Text(c,"正在提交…").FontSize(12).TextColor(p.MutedFg);return}
ui.Row(c).Gap(8).Children(func(){
if solidPillButton(c,"qsub-"+qID,"提交回答",true,len(answers)==0,p).Clicked() && len(answers)>0 {a.submitQuestions(q,answers)}
if pillActionButton(c,"qdis-"+qID,"取消问卷",false,p,nil).Clicked(){a.submitQuestions(q,nil)}
})
		})
	})
}

func sliceContainsStr(list []string, target string) bool {
	for _, v := range list {
		if v == target {
			return true
		}
	}
	return false
}

func toggleStrInSlice(list []string, target string) []string {
	out := make([]string, 0, len(list)+1)
	found := false
	for _, v := range list {
		if v == target {
			found = true
			continue
		}
		out = append(out, v)
	}
	if !found {
		out = append(out, target)
	}
	return out
}

func (a *App) removeQuestionnaire(id string) {
	kept := a.questionnaires[:0]
	for _, q := range a.questionnaires {
		if q.ID() != id {
			kept = append(kept, q)
		}
	}
	a.questionnaires = kept
	delete(a.questChoices, id)
	delete(a.questSelectedIDs, id)
	delete(a.questFreeText, id)
}

func (a *App) viewComposerDock(c *ui.Context, p Palette) {
	svc := c.Services()
	ui.Row(c).FillWidth().Justify(ui.Center).Padding(8, 24, 14, 24).Children(func() {
		// Exact Alma composer geometry: Radius 18.875 + 1px p.Border + p.ComposerBg
		dock := ui.Column(c).FillWidth().MaxWidth(740).PaddingX(14).PaddingY(10).Radius(18.875).Background(p.ComposerBg).Border(1, p.Border).Shadow(0, 6, 20, -4, p.CardShadow).Gap(8)
		if dropped := dock.DroppedFiles(); len(dropped) > 0 {
			a.AddDraftAttachments(dropped)
		}
		dock.Children(func() {
			if len(a.draftAttachments) > 0 {
				ui.Row(c).Wrap().Gap(6).AlignItems(ui.Center).Children(func() {
					for idx, att := range a.draftAttachments {
						attIdx := idx
						attLabel := formatDraftAttachmentLabel(att)
						ui.Row(c.Key(fmt.Sprintf("att-chip-%d", attIdx))).Height(26).PaddingX(8).Radius(8).Background(p.RecessedWell).Border(1, p.Border).AlignItems(ui.Center).Gap(6).Children(func() {
							ui.Box(c).Size(12, 12).Draw(func(pt *ui.Painter, r ui.Rect) { drawIconFile(pt, r, p.SecondaryFg) })
							ui.Text(c, attLabel).FontSize(11.5).TextColor(p.Foreground).MaxLines(1).Ellipsis("…").MaxWidth(180)
							rmBtn := ui.Box(c.Key(fmt.Sprintf("att-rm-%d", attIdx))).Size(16, 16).Radius(5).Center().Cursor(ui.CursorPointer).Tooltip("移除此附件")
							if rmBtn.Hovered() {
								rmBtn.Background(p.HoverFill)
							}
							if rmBtn.Clicked() {
								a.RemoveDraftAttachment(attIdx)
							}
							rmBtn.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconCloseSmall(pt, ui.Rect{X: r.X + 3, Y: r.Y + 3, W: 10, H: 10}, p.MutedFg) })
						})
					}
					if pillActionButton(c, "att-clear", "清空", false, p, nil).Clicked() {
						a.draftAttachments = nil
					}
				})
			}

			ui.TextAreaBase(c.Key("chat-composer-"+a.activeSessionID), &a.draftText).
				Bind(&a.chatInputHandle).
				Label("向 Sunny 发消息").
				FillWidth().
				MinHeight(42).
				MaxHeight(120).
				FontSize(13.5).
				TextColor(p.Foreground).
				PlaceholderColor(p.MutedFg).
				Placeholder("向 Sunny 发消息…  (Ctrl+V 粘贴 Markdown · 支持拖入文件)").
				OnTextKey(func(k ui.TextKey) bool {
					if k.Key != ui.KeyV || k.Mods != ui.Cmd || k.Composing() {
						return false
					}
					return a.handleNativeMarkdownPaste(k, svc)
				})

			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
				// Explicit circular attachment picker button (native Windows file dialog)
				attBtn := ui.Box(c.Key("btn-add-attachment")).Size(30, 30).Radius(15).Background(p.Secondary).Border(1, p.Hairline).Center().Cursor(ui.CursorPointer).Tooltip("添加图片或文件")
				if attBtn.Hovered() {
					attBtn.Background(p.CardHover)
				}
				applyTactileButtonPose(attBtn, false, 0.94)
				if attBtn.Clicked() {
					a.openAttachmentPicker()
				}
				attBtn.Draw(func(pt *ui.Painter, r ui.Rect) {
					drawIconPlus(pt, ui.Rect{X: r.X + 7, Y: r.Y + 7, W: 16, H: 16}, p.Foreground)
				})

				// Icon-only magic wand button (no "Optimize" text per user preference)
				optDisabled := a.optimizing || strings.TrimSpace(a.draftText) == ""
				optTip := "优化提示词"
				if a.optimizing {
					optTip = "正在优化…"
				}
				optBtn := ui.Box(c.Key("btn-optimize")).Size(30, 30).Radius(15).Background(p.Secondary).Border(1, p.Hairline).Center().Disabled(optDisabled).Tooltip(optTip)
				if optDisabled {
					optBtn.Opacity(0.45)
				} else {
					optBtn.Cursor(ui.CursorPointer)
					if optBtn.Hovered() {
						optBtn.Background(p.CardHover)
					}
				}
				if optBtn.Clicked() && !optDisabled {
					sessionID:=a.activeSessionID
draft := a.draftText
					a.optimizing = true
					go func() {
						ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
						defer cancel()
						opt, err := a.client.OptimizePrompt(ctx, draft)
						a.runOnUI(func() {
							a.optimizing = false
							if err == nil && opt != "" && a.activeSessionID==sessionID && a.draftText==draft {
								a.draftText = opt
								a.setToast("已优化提示词")
							}
						})
					}()
				}
				optBtn.Draw(func(pt *ui.Painter, r ui.Rect) {
					col := p.Foreground
					if optDisabled {
						col = p.MutedFg
					}
					drawIconWand(pt, ui.Rect{X: r.X + 7, Y: r.Y + 7, W: 16, H: 16}, col)
				})

				// Quick model switcher capsule [◈ 模型名 ▾] (real-time linkage with effort capability)
				mShort := a.activeChatModelShortName()
				mBtn := ui.Row(c.Key("btn-chat-model-capsule")).Height(26).PaddingX(9).Radius(8).Background(p.RecessedWell).Border(1, p.Border).AlignItems(ui.Center).Gap(5).Cursor(ui.CursorPointer).Tooltip("快捷切换当前对话模型")
				if mBtn.Hovered() || (a.modelPickerOpen && a.modelPickerTarget == "chat") {
					mBtn.Background(p.HoverFill)
				}
				if mBtn.Clicked() {
					a.effortMenuOpen = false
					a.modelPickerTarget = "chat"
					a.modelPickerFilter = "all"
					a.modelPickerSearch = ""
					a.modelPickerOpen = !a.modelPickerOpen
				}
				mBtn.Children(func() {
					ui.Text(c, "◈").FontSize(11).TextColor(p.Amber)
					ui.Text(c, mShort).FontSize(11.5).FontWeight(500).TextColor(p.Foreground).MaxLines(1).Ellipsis("…").MaxWidth(156)
					ui.Text(c, "▾").FontSize(10).TextColor(p.MutedFg)
				})

				// Auto thinking effort selector capsule (hidden for fixed_only models)
				if supported, ok := a.supportedEffortsForUI(); ok {
					curPref := a.selectedEffort
					if curPref == "" {
						curPref = "auto"
					}
					effBtn := ui.Row(c.Key("btn-effort-capsule")).Height(26).PaddingX(9).Radius(8).Background(p.RecessedWell).Border(1, p.Border).AlignItems(ui.Center).Gap(5).Cursor(ui.CursorPointer).Tooltip("思考强度（默认 Auto 智能判档）")
					if effBtn.Hovered() || a.effortMenuOpen {
						effBtn.Background(p.HoverFill)
					}
					if effBtn.Clicked() {
						a.effortMenuOpen = !a.effortMenuOpen
					}
					effBtn.Children(func() {
						ui.Box(c).Size(11, 11).Draw(func(pt *ui.Painter, r ui.Rect) {
							drawIconSparkle(pt, r, p.SecondaryFg)
						})
						ui.Text(c, effortPillShortLabel(curPref)).FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg).NoWrap()
					})
					if a.effortMenuOpen {
						options := append([]string{"auto"}, supported...)
						ui.Row(c.Key("effort-picker-row")).Padding(2).Radius(8).Background(p.RecessedWell).Border(1, p.Border).Gap(2).AlignItems(ui.Center).Children(func() {
							for _, opt := range options {
								sel := curPref == opt
								lbl := effortLabelZH(opt)
								if opt == "auto" {
									lbl = "Auto"
								}
								itemBtn := ui.Box(c.Key("eff-opt-"+opt)).PaddingX(7).PaddingY(3).Radius(6).Cursor(ui.CursorPointer)
								tc := p.MutedFg
								if sel {
									itemBtn.Background(p.Card).Border(1, p.Hairline)
									tc = p.Foreground
								} else if itemBtn.Hovered() {
									itemBtn.Background(p.HoverFill)
									tc = p.Foreground
								}
								if itemBtn.Clicked() {
									a.selectedEffort = opt
									a.effortMenuOpen = false
								}
								itemBtn.Children(func() {
									ui.Text(c, lbl).FontSize(11).FontWeight(500).TextColor(tc).NoWrap()
								})
							}
						})
					}
				}

				ui.Spacer(c)

				// Alma circular send button using achromatic Primary / PrimaryFg
				mode:="立即发送";if a.nextTurn {mode="下一轮发送"};if pillActionButton(c,"send-mode",mode,a.nextTurn,p,nil).Clicked(){a.nextTurn=!a.nextTurn}
canSend := !a.modelBusy && !a.sending[a.activeSessionID] && (strings.TrimSpace(a.draftText) != "" || len(a.draftAttachments)>0)
				sendBg := p.Secondary
				sendFg := p.MutedFg
				if canSend {
					sendBg = p.Primary
					sendFg = p.PrimaryFg
				}
				sendBtn := ui.Box(c.Key("btn-send")).Size(30, 30).Radius(15).Background(sendBg).Center().Disabled(!canSend)
				if canSend {
					sendBtn.Cursor(ui.CursorPointer)
					if sendBtn.Hovered() {
						sendBtn.Opacity(0.88)
					}
				}
				if sendBtn.Clicked() && canSend {
					a.sendCurrentDraft()
				}
				sendBtn.Draw(func(pt *ui.Painter, r ui.Rect) {
					drawIconArrowUp(pt, ui.Rect{X: r.X + 7.5, Y: r.Y + 7.5, W: 15, H: 15}, sendFg)
				})
			})
		})
	})
}

func formatDraftAttachmentLabel(pathOrName string) string {
	base := filepath.Base(pathOrName)
	if info, err := os.Stat(pathOrName); err == nil && !info.IsDir() {
		sz := info.Size()
		switch {
		case sz >= 1<<20:
			return fmt.Sprintf("%s · %.1f MB", base, float64(sz)/(1<<20))
		case sz >= 1024:
			return fmt.Sprintf("%s · %d KB", base, (sz+512)/1024)
		default:
			return fmt.Sprintf("%s · %d B", base, sz)
		}
	}
	return base
}

func (a *App) AddDraftAttachments(paths []string) {
	for _, p := range paths {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		dup := false
		for _, ex := range a.draftAttachments {
			if ex == p {
				dup = true
				break
			}
		}
		if !dup {
			a.draftAttachments = append(a.draftAttachments, p)
		}
	}
}

func (a *App) RemoveDraftAttachment(index int) {
	if index < 0 || index >= len(a.draftAttachments) {
		return
	}
	a.draftAttachments = append(a.draftAttachments[:index], a.draftAttachments[index+1:]...)
}

func (a *App) openAttachmentPicker() {
	session:=a.activeSessionID
win := a.currentWindow()
	go func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
			Parent:      win,
			Title:       "添加图片或文件",
			ButtonLabel: "添加",
			Multiple:    true,
			Filters: []mygo.FileFilter{
				{Name: "所有支持文件", Extensions: []string{"png", "jpg", "jpeg", "webp", "gif", "pdf", "md", "txt", "json", "ts", "tsx", "js", "go", "swift", "py", "log", "csv", "yaml", "yml", "xml", "zip"}},
				{Name: "图片", Extensions: []string{"png", "jpg", "jpeg", "webp", "gif"}},
				{Name: "文档与代码", Extensions: []string{"md", "txt", "pdf", "json", "ts", "go", "swift", "py", "log", "csv"}},
			},
		})
		if err != nil || len(paths) == 0 {
			return
		}
		a.runOnUI(func() {
			if session==a.activeSessionID {a.AddDraftAttachments(paths)}
		})
	}()
}

func (a *App) sendCurrentDraft() {
 if a.audit || a.modelBusy || a.sending[a.activeSessionID] {return}
	text := strings.TrimSpace(a.draftText)
	if text == "" && len(a.draftAttachments) == 0 {
		return
	}
	clientMsgID := fmt.Sprintf("desk-%d", time.Now().UnixNano())
	sessionID := a.activeSessionID
	spaceID := a.activeSpaceID
	rawPaths := append([]string(nil), a.draftAttachments...)
	a.sending[sessionID]=true
 mode:="preempt";if a.nextTurn {mode="next_turn"}
 original:=a.draftText
 effort := a.selectedEffort
	if effort == "" {
		effort = "auto"
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		uploaded := make([]hostclient.MessageAttachment, 0, len(rawPaths))
		for _, lp := range rawPaths {
			if rec, err := a.client.UploadAttachment(ctx, lp); err == nil {
				uploaded = append(uploaded, rec)
			} else {
				a.runOnUI(func() {
					delete(a.sending,sessionID);a.setToast("附件上传失败（" + filepath.Base(lp) + "）：" + err.Error())
				})
				return
			}
		}
		receipt,err:=a.client.PostMessage(ctx,sessionID,spaceID,clientMsgID,text,effort,mode,uploaded)
 a.runOnUI(func(){
 delete(a.sending,sessionID);if err!=nil {a.setToast("发送失败，已保留草稿："+err.Error());return}
 a.acceptDraft(sessionID,original,rawPaths,receipt)
 })
	}()
}
