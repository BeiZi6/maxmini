package app

import (
	"bytes"
	"context"
	"fmt"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

type artifactPreview struct {
	id, version, text string
	bitmap            *ui.Bitmap
	width, height     float32
}

func (a *App) refreshArtifacts(d *workspaceDetail) {
	if a.audit || d == nil {
		return
	}
	d.fileSeq++
	seq, space := d.fileSeq, d.space.SpaceID
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		files, err := a.client.Artifacts(ctx, space)
		a.runOnUI(func() {
			if a.detail != d || d.fileSeq != seq {
				return
			}
			if err != nil {
				d.notice = "交付物尚未同步，请刷新"
				d.filePreview = nil
				return
			}
			d.files = files
			var earliest int64
			for _, file := range files {
				for _, grant := range file.Grants {
					if earliest == 0 || grant.ExpiresAtMs < earliest {
						earliest = grant.ExpiresAtMs
					}
				}
			}
			if earliest > time.Now().UnixMilli() {
				time.AfterFunc(time.Until(time.UnixMilli(earliest))+time.Second, func() {
					a.runOnUI(func() {
						if a.detail == d && d.fileSeq == seq {
							a.refreshArtifacts(d)
						}
					})
				})
			}
			if d.filePreview != nil {
				for _, f := range files {
					if f.ID == d.filePreview.id && f.Version == d.filePreview.version && f.Available() {
						return
					}
				}
				d.filePreview = nil
			}
		})
	}()
}
func makePreview(f hostclient.Artifact, data []byte) *artifactPreview {
	v := &artifactPreview{id: f.ID, version: f.Version}
	if cfg, _, err := image.DecodeConfig(bytes.NewReader(data)); err == nil && cfg.Width > 0 && cfg.Height > 0 && cfg.Width <= 8192 && cfg.Height <= 8192 && cfg.Width*cfg.Height <= 16000000 {
		if bm, e := ui.DecodeBitmap(data); e == nil {
			v.bitmap = bm
			scale := min(1.0, 400/float32(cfg.Width), 240/float32(cfg.Height))
			v.width = float32(cfg.Width) * scale
			v.height = float32(cfg.Height) * scale
			return v
		}
	}
	if utf8.Valid(data) && !bytes.Contains(data, []byte{0}) {
		v.text = string(data[:min(len(data), 16384)])
		if len(data) > 16384 {
			v.text = strings.ToValidUTF8(v.text, "") + "\n… 仅显示前 16 KB"
		}
	} else {
		v.text = "此格式无法内嵌预览，请下载后查看"
	}
	return v
}
func saveArtifact(target string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(target), ".sunny-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	_, err = tmp.Write(data)
	closeErr := tmp.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(name, target)
}
func (a *App) artifactAction(d *workspaceDetail, f hostclient.Artifact, action, link string) {
	if d.busy || a.audit || !f.Available() {
		return
	}
	d.busy = true
	d.notice = ""
	d.fileConfirm = ""
	d.filePreview = nil
	go func() {
		var err error
		var preview *artifactPreview
		var notice string
		if action == "download" || action == "content" {
			var target string
			if action == "download" {
				if a.pickSavePath != nil {
					target, err = a.pickSavePath(filepath.Base(f.Name))
				} else {
					target, err = mygo.Dialog.Save(mygo.SaveDialogOptions{Title: "保存交付物", DefaultPath: filepath.Base(f.Name)})
				}
			}
			if err == nil && (action == "content" || target != "") {
				data, e := a.client.FetchArtifact(context.Background(), f, action == "content", link)
				err = e
				if err == nil && f.ReadVersion != f.Version {
					err = a.client.ReadArtifact(context.Background(), f)
				}
				if err == nil {
					if action == "content" {
						preview = makePreview(f, data)
					} else {
						err = saveArtifact(target, data)
						notice = "已保存到 " + target
					}
				}
			}
		} else {
			err = a.client.ChangeArtifact(context.Background(), f, action, link)
			notice = map[string]string{"grant": "已授权配对设备取件，1 小时内有效", "revoke-link": "已撤销该链接", "revoke": "已撤回文件及其全部链接"}[action]
		}
		a.runOnUI(func() {
			if a.detail != d {
				return
			}
			d.busy = false
			if err != nil {
				notice = "操作未完成：" + err.Error()
				if hostclient.IsStatus(err, 409) || hostclient.IsStatus(err, 410) {
					notice = "文件已更新或授权失效，请核对最新状态"
				}
			}
			d.notice = notice
			d.filePreview = preview
			a.refreshArtifacts(d)
		})
	}()
}
func (a *App) artifactList(c *ui.Context, p Palette, d *workspaceDetail, session string) {
	ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
		if !d.library {
			ui.Text(c, "交付物与证据").FontSize(13).Bold().TextColor(p.Foreground)
		}
		ui.Spacer(c)
		if pillActionButton(c, "sync-files", "刷新", false, p, nil).Clicked() {
			a.refreshArtifacts(d)
		}
	})
	n := 0
	for _, f := range d.files {
		if session != "" && f.SessionID != session {
			continue
		}
		n++
		ui.Column(c.Key("artifact-" + f.ID)).FillWidth().Padding(11).Gap(7).Radius(10).Background(p.RecessedWell).Children(func() {
			role := "证据"
			if f.Role == "deliverable" {
				role = "交付物"
			}
			state := map[string]string{"active": "已授权", "revoked": "链接已撤销", "expired": "授权已过期", "none": "未授权"}[f.GrantState]
			if state == "" {
				state = "未授权"
			}
			if f.Superseded {
				state = "旧版 · 已替换"
			} else if f.Revoked {
				state = "已撤回"
			} else if !f.Available() {
				state = "旧记录 · 请重新交付"
			}
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
				ui.Text(c, f.Name).FontSize(13).Bold().TextColor(p.Foreground).Grow(1).MinWidth(0).MaxLines(1).Ellipsis("…").Tooltip(f.Name)
				ui.Text(c, state).FontSize(12).TextColor(p.SecondaryFg)
			})
			if f.Available() && f.ReadVersion == f.Version {
				role += " · 已读"
			}
			ui.Text(c, fmt.Sprintf("%s · %d B · %s", role, f.Size, f.Version)).FontSize(11).TextColor(p.MutedFg)
			if !f.Available() {
				return
			}
			button := func(action, label, link string, confirm bool) {
				key := f.ID + "-" + action + "-" + link
				armed := d.fileConfirm == key
				if armed {
					label = "确认" + label
				}
				if pillActionButton(c, key, label, armed, p, nil).Clicked() {
					if confirm && !armed {
						d.fileConfirm = key
					} else {
						a.artifactAction(d, f, action, link)
					}
				}
			}
			ui.Row(c).FillWidth().Wrap().Gap(6).Children(func() {
				button("content", "预览", "", false)
				button("download", "下载", "", false)
				if len(f.Grants) == 0 {
					button("grant", "授权 1 小时", "", false)
				}
				button("revoke", "撤回文件", "", true)
			})
			for _, g := range f.Grants {
				ui.Row(c.Key("grant-" + g.ID)).FillWidth().Wrap().Gap(6).AlignItems(ui.Center).Children(func() {
					ui.Text(c, time.UnixMilli(g.ExpiresAtMs).Format("01/02 15:04 到期")).FontSize(11).TextColor(p.SecondaryFg)
					button("download", "按授权取件", g.ID, false)
					button("revoke-link", "撤销授权", g.ID, true)
				})
			}
			if v := d.filePreview; v != nil && v.id == f.ID && v.version == f.Version {
				if v.bitmap != nil {
					ui.Image(c, v.bitmap).Size(v.width, v.height)
				} else {
					ui.Text(c, v.text).FontSize(12).TextColor(p.Foreground).MaxLines(40)
				}
				if pillActionButton(c, "close-file-"+f.ID, "收起预览", false, p, nil).Clicked() {
					d.filePreview = nil
				}
			}
		})
	}
	if n == 0 {
		ui.Text(c, "暂无交付物").FontSize(12).TextColor(p.MutedFg)
	}
}
