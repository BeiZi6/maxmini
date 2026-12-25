package app

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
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
							upBtn := ui.Box(c.Key("smart-scroll-up")).Size(btnSize, btnSize).Radius(btnSize/2).Background(p.Popover).Border(1, p.Border).Shadow(0, 6, 18, -4, p.CardShadow).Center().Cursor(ui.CursorPointer).Tooltip("Click: start of reply · Double-click: top").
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
							dnBtn := ui.Box(c.Key("smart-scroll-down")).Size(btnSize, btnSize).Radius(btnSize/2).Background(p.Popover).Border(1, p.Border).Shadow(0, 6, 18, -4, p.CardShadow).Center().Cursor(ui.CursorPointer).Tooltip("Follow bottom").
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

		for _, req := range a.approvals {
			a.viewApprovalCard(c, p, req)
		}
		for _, q := range a.questionnaires {
			a.viewQuestionnaireCard(c, p, q)
		}

		a.viewComposerDock(c, p)
	})
}

func (a *App) viewEmptyChatHero(c *ui.Context, p Palette) {
	ui.Column(c).Fill().Center().Padding(32).Gap(12).Children(func() {
		if bm := a.ensureAvatarBitmap(); bm != nil {
			ui.Box(c).Padding(3).Radius(32).Background(p.Card).Border(1, p.Border).Shadow(0, 6, 20, -4, p.CardShadow).Children(func() {
				ui.Image(c, bm).Size(56, 56).Radius(28)
			})
		}
		ui.Text(c, "Sunny is ready").FontSize(19).FontWeight(600).TextColor(p.Foreground)
		ui.Text(c, "Ask anything, coordinate agents, or pair your iPhone for remote desktop.").FontSize(13).TextColor(p.MutedFg)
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
					ui.Column(c).MaxWidth(560).PaddingX(15).PaddingY(10).Radius(16).Background(p.ChatUserBg).Border(1, p.Hairline).Children(func() {
						markdown.View(c, content, &a.userMdOpts)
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
						statusTag(c, "Streaming", p.SecondaryFg, p.Secondary)
					}
					ui.Spacer(c)
					if !msg.Streaming {
						a.viewCopyMarkdownButton(c, p, msg.ID, content)
					}
				})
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
				ui.Text(c, "Approval Required").FontSize(12.5).FontWeight(600).TextColor(p.Foreground)
				statusTag(c, req.ToolName, p.SecondaryFg, p.Secondary)
				ui.Spacer(c)
			})
			ui.Text(c, req.Summary).FontSize(12.5).LineHeight(1.42).TextColor(p.SecondaryFg)
			if req.CommandLine != "" {
				ui.Box(c).FillWidth().PaddingX(10).PaddingY(6).Radius(8).Background(p.CodeBlockBg).Border(1, p.CodeBlockEdge).Children(func() {
					ui.Text(c, req.CommandLine).FontSize(11.5).TextColor(p.Foreground)
				})
			}
			ui.Row(c).Gap(8).PaddingY(2).Children(func() {
				if solidPillButton(c, "perm-once-"+req.RequestID, "Allow Once", true, false, p).Clicked() {
					a.submitPermissionDecision(req.RequestID, "allowOnce")
				}
				if solidPillButton(c, "perm-always-"+req.RequestID, "Allow Always", false, false, p).Clicked() {
					a.submitPermissionDecision(req.RequestID, "allowAlways")
				}
				if pillActionButton(c, "perm-deny-"+req.RequestID, "Deny", false, p, nil).Clicked() {
					a.submitPermissionDecision(req.RequestID, "deny")
				}
			})
		})
	})
}

func (a *App) submitPermissionDecision(requestID, decision string) {
	kept := a.approvals[:0]
	for _, r := range a.approvals {
		if r.RequestID != requestID {
			kept = append(kept, r)
		}
	}
	a.approvals = kept
	a.setToast("Permission decision sent: " + decision)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = a.client.ReplyPermissions(ctx, []string{requestID}, decision)
	}()
}

func (a *App) viewQuestionnaireCard(c *ui.Context, p Palette, q hostclient.QuestionnaireRequest) {
	ui.Row(c).FillWidth().Justify(ui.Center).PaddingX(24).PaddingY(4).Children(func() {
		ui.Column(c.Key("quest-"+q.QuestionnaireID)).FillWidth().MaxWidth(740).Padding(13).Radius(14).Background(p.Card).Border(1, p.Border).Gap(9).Children(func() {
			title := q.Title
			if title == "" {
				title = "Sunny needs your decision"
			}
			ui.Text(c, title).FontSize(13).FontWeight(600).TextColor(p.Foreground)
			if a.questChoices[q.QuestionnaireID] == nil {
				a.questChoices[q.QuestionnaireID] = map[string]string{}
			}
			for _, step := range q.Steps {
				ui.Text(c, step.Question).FontSize(12.5).TextColor(p.SecondaryFg)
				ui.Row(c).Wrap().Gap(6).Children(func() {
					for _, opt := range step.Options {
						selected := a.questChoices[q.QuestionnaireID][step.ID] == opt.Label
						if pillActionButton(c, "qopt-"+q.QuestionnaireID+"-"+step.ID+"-"+opt.Label, opt.Label, selected, p, nil).Clicked() {
							a.questChoices[q.QuestionnaireID][step.ID] = opt.Label
						}
					}
				})
			}
			ui.Row(c).Gap(8).Children(func() {
				if solidPillButton(c, "qsub-"+q.QuestionnaireID, "Submit", true, false, p).Clicked() {
					choices := a.questChoices[q.QuestionnaireID]
					var answers []map[string]any
					for stepID, label := range choices {
						answers = append(answers, map[string]any{"stepId": stepID, "selectedLabels": []string{label}})
					}
					a.removeQuestionnaire(q.QuestionnaireID)
					go func() {
						ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
						defer cancel()
						_ = a.client.ReplyQuestionnaire(ctx, q.QuestionnaireID, answers)
					}()
				}
				if pillActionButton(c, "qdis-"+q.QuestionnaireID, "Dismiss", false, p, nil).Clicked() {
					a.removeQuestionnaire(q.QuestionnaireID)
					go func() {
						ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
						defer cancel()
						_ = a.client.DismissQuestionnaire(ctx, q.QuestionnaireID)
					}()
				}
			})
		})
	})
}

func (a *App) removeQuestionnaire(id string) {
	kept := a.questionnaires[:0]
	for _, q := range a.questionnaires {
		if q.QuestionnaireID != id {
			kept = append(kept, q)
		}
	}
	a.questionnaires = kept
	delete(a.questChoices, id)
}

func (a *App) viewComposerDock(c *ui.Context, p Palette) {
	svc := c.Services()
	ui.Row(c).FillWidth().Justify(ui.Center).Padding(8, 24, 14, 24).Children(func() {
		// Exact Alma composer geometry: Radius 18.875 + 1px p.Border + p.ComposerBg
		dock := ui.Column(c).FillWidth().MaxWidth(740).PaddingX(14).PaddingY(10).Radius(18.875).Background(p.ComposerBg).Border(1, p.Border).Shadow(0, 6, 20, -4, p.CardShadow).Gap(8)
		if dropped := dock.DroppedFiles(); len(dropped) > 0 {
			a.draftAttachments = append(a.draftAttachments, dropped...)
		}
		dock.Children(func() {
			if len(a.draftAttachments) > 0 {
				ui.Row(c).Wrap().Gap(6).AlignItems(ui.Center).Children(func() {
					for _, att := range a.draftAttachments {
						statusTag(c, att, p.Foreground, p.Secondary)
					}
					if pillActionButton(c, "att-clear", "Clear", false, p, nil).Clicked() {
						a.draftAttachments = nil
					}
				})
			}

			ui.TextAreaBase(c.Key("chat-composer"), &a.draftText).
				Bind(&a.chatInputHandle).
				Label("Message Sunny").
				FillWidth().
				MinHeight(42).
				MaxHeight(120).
				FontSize(13.5).
				TextColor(p.Foreground).
				PlaceholderColor(p.MutedFg).
				Placeholder("Message Sunny...  (Ctrl+V pastes native Markdown · drop files to attach)").
				OnTextKey(func(k ui.TextKey) bool {
					if k.Key != ui.KeyV || k.Mods != ui.Cmd || k.Composing() {
						return false
					}
					return a.handleNativeMarkdownPaste(k, svc)
				})

			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
				// Icon-only magic wand button (no "Optimize" text per user preference)
				optDisabled := a.optimizing || strings.TrimSpace(a.draftText) == ""
				optTip := "Optimize prompt"
				if a.optimizing {
					optTip = "Optimizing..."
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
					draft := a.draftText
					a.optimizing = true
					go func() {
						ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
						defer cancel()
						opt, err := a.client.OptimizePrompt(ctx, draft)
						a.runOnUI(func() {
							a.optimizing = false
							if err == nil && opt != "" {
								a.draftText = opt
								a.setToast("Prompt optimized")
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

				ui.Spacer(c)
				ui.Text(c, "Direct · Loopback").FontSize(11).TextColor(p.MutedFg)

				// Alma circular send button using achromatic Primary / PrimaryFg
				canSend := strings.TrimSpace(a.draftText) != ""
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

func (a *App) sendCurrentDraft() {
	text := strings.TrimSpace(a.draftText)
	if text == "" {
		return
	}
	clientMsgID := fmt.Sprintf("desk-%d", time.Now().UnixNano())
	sessionID := a.activeSessionID
	spaceID := a.activeSpaceID
	att := append([]string(nil), a.draftAttachments...)

	a.draftText = ""
	a.draftAttachments = nil
	a.messages = append(a.messages, hostclient.ChatMessage{
		ID:          clientMsgID,
		SessionID:   sessionID,
		Role:        "user",
		Text:        text,
		Attachments: att,
		CreatedAtMs: time.Now().UnixMilli(),
	})
	a.chatList.FollowEnd = true
	a.chatList.ScrollToEnd()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		if err := a.client.SendMessage(ctx, sessionID, spaceID, clientMsgID, text, att); err != nil {
			a.runOnUI(func() {
				a.setToast("Send failed: " + err.Error())
			})
		}
	}()
}
