package hostclient

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"mime"
	"os"
	"path/filepath"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type Client struct {
	origin     string
	httpClient *http.Client
}

func New(origin string) *Client {
	origin = strings.TrimRight(strings.TrimSpace(origin), "/")
	if origin == "" {
		origin = "http://127.0.0.1:18788"
	}
	return &Client{
		origin: origin,
		httpClient: &http.Client{
			Timeout: 10 * time.Second,
		},
	}
}

func (c *Client) Origin() string { return c.origin }

func (c *Client) doJSON(ctx context.Context, method, path string, reqBody any, out any) error {
	return c.doJSONStatus(ctx, method, path, reqBody, out, 0)
}

func (c *Client) doJSONStatus(ctx context.Context, method, path string, reqBody any, out any, expected int) error {
	var body io.Reader
	if reqBody != nil {
		b, err := json.Marshal(reqBody)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.origin+path, body)
	if err != nil {
		return err
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || (expected != 0 && resp.StatusCode != expected) {
		failure := &HTTPError{Status:resp.StatusCode}

		if resp.StatusCode == http.StatusConflict {
			if result,ok:=out.(*ActionReceipt);ok { _=json.Unmarshal(raw,result) }
			if result, ok := out.(*PermissionReplyResult); ok { _ = json.Unmarshal(raw, result) }
		}
		return failure
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("decode %s: %w", path, err)
		}
	}
	return nil
}

func (c *Client) GetHealth(ctx context.Context) (HealthResponse, error) {
	var out HealthResponse
	err := c.doJSON(ctx, http.MethodGet, "/healthz", nil, &out)
	return out, err
}

func (c *Client) GetWorkbench(ctx context.Context) (WorkbenchSnapshot, error) {
	var out WorkbenchSnapshot
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/bunny/workbench", nil, &out)
	return out, err
}

func (c *Client) CreateSpace(ctx context.Context, name, goal string) (map[string]any, error) {
	var out map[string]any
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/bunny/spaces", map[string]any{
		"name": name,
		"goal": goal,
	}, &out)
	return out, err
}

func (c *Client) GetMessages(ctx context.Context, sessionID string) ([]ChatMessage, error) {
	var resp struct {
		SessionID string        `json:"sessionId"`
		Messages  []ChatMessage `json:"messages"`
	}
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/bunny/sessions/"+url.PathEscape(sessionID)+"/messages", nil, &resp)
	if err == nil && (resp.SessionID != sessionID || resp.Messages == nil) {
		return nil, fmt.Errorf("会话消息快照无效")
	}
	for _, msg := range resp.Messages {
		if msg.SessionID != sessionID {
			return nil, fmt.Errorf("消息所属会话不匹配")
		}
	}
	return resp.Messages, err
}

// CancelTurn acknowledges a request. The terminal state arrives separately over WS.
func (c *Client) CancelTurn(ctx context.Context, sessionID, turnID string) error {
	if strings.TrimSpace(sessionID) == "" || strings.TrimSpace(turnID) == "" {
		return fmt.Errorf("缺少会话或回合编号")
	}
	var reply struct {
		Accepted  bool   `json:"accepted"`
		SessionID string `json:"sessionId"`
		TurnID    string `json:"turnId"`
	}
	path := bunny + "sessions/" + url.PathEscape(sessionID) + "/turns/" + url.PathEscape(turnID) + "/cancel"
	err := c.doJSONStatus(ctx, http.MethodPost, path, struct{}{}, &reply, http.StatusAccepted)
	return acknowledged(reply.Accepted && reply.SessionID == sessionID && reply.TurnID == turnID, err)
}

func (c *Client) SendMessage(ctx context.Context, sessionID, spaceID, clientMsgID, text string, attachments []string) error {
	return c.SendMessageWithEffort(ctx, sessionID, spaceID, clientMsgID, text, "auto", attachments)
}

func (c *Client) SendMessageWithEffort(ctx context.Context, sessionID, spaceID, clientMsgID, text, effort string, attachments []string) error {
	att := make([]map[string]string, 0, len(attachments))
	for _, a := range attachments {
		att = append(att, map[string]string{"name": a})
	}
	payload := map[string]any{
		"clientMsgId": clientMsgID,
		"text":        text,
	}
	if effort != "" {
		payload["effort"] = effort
	}
	if spaceID != "" {
		payload["spaceId"] = spaceID
	}
	if len(att) > 0 {
		payload["attachments"] = att
	}
	return c.doJSON(ctx, http.MethodPost, "/api/v1/bunny/sessions/"+url.PathEscape(sessionID)+"/messages", payload, nil)
}

func (c *Client) ReplyPermission(ctx context.Context, req PermissionRequest, decision string) (PermissionReplyResult, error) {
	var out PermissionReplyResult
	if req.RequestID=="" || req.SessionID=="" || (decision=="allowAlways" && !req.CanAllowAlways()) {return out,fmt.Errorf("审批范围无效")}
	body:=replyOwner(req.SessionID,req.SpaceID,req.OriginTaskID,req.Version)
	body["requestIds"]=[]string{req.RequestID};body["decision"]=decision;body["actorId"]="desktop"
	err:=c.doJSON(ctx,http.MethodPost,bunny+"permissions/reply",body,&out)
	if out.Conflict && out.AuthoritativeDecision!="" && IsStatus(err,http.StatusConflict){return out,nil}
	return out,err
}

func (c *Client) MintPairingCode(ctx context.Context) (PairingBundle, error) {
	var out PairingBundle
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/pairing/short-code", map[string]any{"ttlSeconds": 600}, &out)
	return out, err
}

func (c *Client) GetSetupPrompt(ctx context.Context) (SetupPromptResponse, error) {
	var out SetupPromptResponse
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/host/setup-prompt", nil, &out)
	return out, err
}

func (c *Client) GetUtilityConfig(ctx context.Context) (UtilityModelConfig, error) {
	var out UtilityModelConfig
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/utility/config", nil, &out)
	return out, err
}

func (c *Client) SaveUtilityConfig(ctx context.Context, cfg UtilityModelConfig) (UtilityModelConfig, error) {
	var out UtilityModelConfig
	err := c.doJSON(ctx, http.MethodPut, "/api/v1/utility/config", cfg, &out)
	return out, err
}

func (c *Client) OptimizePrompt(ctx context.Context, draft string) (string, error) {
	var resp struct {
		Optimized string `json:"optimized"`
		Prompt    string `json:"prompt"`
		Result    string `json:"result"`
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/utility/prompt/optimize", map[string]any{
		"draft": draft,
		"text":  draft,
	}, &resp)
	if err != nil {
		return "", err
	}
	if resp.Optimized != "" {
		return resp.Optimized, nil
	}
	if resp.Prompt != "" {
		return resp.Prompt, nil
	}
	if resp.Result != "" {
		return resp.Result, nil
	}
	return draft, nil
}

func (c *Client) GetDynamicModules(ctx context.Context) (DynamicModulesResponse, error) {
	var out DynamicModulesResponse
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/dynamic/modules", nil, &out)
	return out, err
}

func (c *Client) SaveDynamicModuleConfig(ctx context.Context, moduleID string, values map[string]any) (DynamicModuleSchema, error) {
	var out DynamicModuleSchema
	err := c.doJSON(ctx, http.MethodPut, "/api/v1/dynamic/config/"+url.PathEscape(moduleID), map[string]any{
		"values": values,
	}, &out)
	return out, err
}

func (c *Client) ExecuteDynamicAction(ctx context.Context, actionID string) (map[string]any, error) {
	var out map[string]any
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/dynamic/actions/"+url.PathEscape(actionID), map[string]any{}, &out)
	return out, err
}

func (c *Client) GetPairedDevices(ctx context.Context) (PairedDevicesResponse, error) {
	var out PairedDevicesResponse
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/devices", nil, &out)
	return out, err
}

func (c *Client) RevokePairedDevice(ctx context.Context, clientDeviceID string) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/devices/"+url.PathEscape(clientDeviceID)+"/revoke", map[string]any{}, nil)
}

func (c *Client) GetBootstrap(ctx context.Context) (BootstrapResponse, error) {
	var out BootstrapResponse
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/bunny/bootstrap", nil, &out)
	return out, err
}

func (c *Client) GetMagpieStatus(ctx context.Context) (MagpieBridgeStatus, error) {
	var out MagpieBridgeStatus
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/magpie/status", nil, &out)
	return out, err
}

func (c *Client) ProbeMagpie(ctx context.Context, autoBind, force bool) (MagpieProbeResponse, error) {
	var out MagpieProbeResponse
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/magpie/probe", map[string]any{
		"autoBind": autoBind,
		"force":    force,
	}, &out)
	return out, err
}

func (c *Client) GetUsageSummary(ctx context.Context, sessionID string) (UsageSummaryResponse, error) {
	var out UsageSummaryResponse
	p := "/api/v1/usage/summary"
	if sessionID != "" {
		p += "?sessionId=" + url.QueryEscape(sessionID)
	}
	err := c.doJSON(ctx, http.MethodGet, p, nil, &out)
	return out, err
}

func (c *Client) UploadAttachment(ctx context.Context, localPath string) (MessageAttachment, error) {
	return c.uploadTo(ctx, localPath, "/api/v1/bunny/attachments")
}

func (c *Client) uploadTo(ctx context.Context, localPath, endpoint string) (MessageAttachment, error) {
	var out MessageAttachment
	info, err := os.Stat(localPath)
	if err != nil {
		return out, err
	}
	const maxBytes = 20 << 20
	if info.Size() > maxBytes {
		return out, fmt.Errorf("文件超过 20 MB 上限")
	}
	bytesData, err := os.ReadFile(localPath)
	if err != nil {
		return out, err
	}
	name := filepath.Base(localPath)
	mimeType := mime.TypeByExtension(strings.ToLower(filepath.Ext(name)))
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	if idx := strings.Index(mimeType, ";"); idx > 0 {
		mimeType = strings.TrimSpace(mimeType[:idx])
	}
	payload := map[string]any{
		"name":       name,
		"mimeType":   mimeType,
		"dataBase64": base64.StdEncoding.EncodeToString(bytesData),
	}
	err = c.doJSON(ctx, http.MethodPost, endpoint, payload, &out)
	if err == nil && out.AttachmentID == "" { err = fmt.Errorf("宿主未返回附件编号") }
	return out, err
}

func (c *Client) SendMessageWithAttachments(ctx context.Context, sessionID, spaceID, clientMsgID, text, effort string, attachments []MessageAttachment) error {
	_, err := c.PostMessage(ctx, sessionID, spaceID, clientMsgID, text, effort, "preempt", attachments)
	return err
}

func (c *Client) PostMessage(ctx context.Context, sessionID, spaceID, clientMsgID, text, effort, mode string, attachments []MessageAttachment) (MessageReceipt, error) {
	var receipt MessageReceipt
	if sessionID == "" || clientMsgID == "" { return receipt, fmt.Errorf("缺少会话或消息编号") }
	payload := map[string]any{
		"clientMsgId": clientMsgID,
		"text":        text,
	}
	if effort != "" {
		payload["effort"] = effort
	}
	if spaceID != "" {
		payload["spaceId"] = spaceID
	}
	if len(attachments) > 0 {
		ids := make([]map[string]string, 0, len(attachments))
		for _, a := range attachments { ids = append(ids, map[string]string{"attachmentId":a.AttachmentID}) }
		payload["attachments"] = ids
	}
	payload["mode"] = mode
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/bunny/sessions/"+url.PathEscape(sessionID)+"/messages", payload, &receipt)
	return receipt, acknowledged(receipt.Accepted, err)
}

func (c *Client) ListSessions(ctx context.Context) ([]ChatSessionSummary, string, error) {
	var out struct {
		Sessions      []ChatSessionSummary `json:"sessions"`
		MainSessionID string               `json:"mainSessionId"`
	}
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/bunny/sessions", nil, &out)
	return out.Sessions, out.MainSessionID, err
}

func (c *Client) CreateSession(ctx context.Context, title, spaceID string) (ChatSessionSummary, error) {
	return c.CreateSessionWithID(ctx, "", title, spaceID)
}

func (c *Client) CreateSessionWithID(ctx context.Context, id, title, spaceID string) (ChatSessionSummary, error) {
	var out ChatSessionSummary
	body := map[string]any{"sessionId":id}
	if strings.TrimSpace(title) != "" {
		body["title"] = strings.TrimSpace(title)
	}
	if strings.TrimSpace(spaceID) != "" {
		body["spaceId"] = strings.TrimSpace(spaceID)
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/bunny/sessions", body, &out)
	return out, err
}

func (c *Client) DeleteSession(ctx context.Context, sessionID string) error {
	return c.doJSON(ctx, http.MethodDelete, "/api/v1/bunny/sessions/"+url.PathEscape(sessionID), nil, nil)
}

func (c *Client) GetModelCatalog(ctx context.Context) (ModelCatalogSnapshot, error) {
	var out ModelCatalogSnapshot
	err := c.doJSON(ctx, http.MethodGet, "/api/models/catalog", nil, &out)
	return out, err
}

func (c *Client) SyncMagpieCatalog(ctx context.Context, autoBindIfEmpty bool) (ModelCatalogSnapshot, error) {
	var resp struct {
		Catalog ModelCatalogSnapshot `json:"catalog"`
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/magpie/sync", map[string]any{"autoBindIfEmpty": autoBindIfEmpty}, &resp)
	return resp.Catalog, err
}

func (c *Client) UpdateModelRoles(ctx context.Context, patch map[string]any) (ModelCatalogSnapshot, error) {
	var resp struct {
		Catalog ModelCatalogSnapshot `json:"catalog"`
	}
	err := c.doJSON(ctx, http.MethodPut, "/api/models/roles", patch, &resp)
	return resp.Catalog, err
}

func (c *Client) SetSessionModel(ctx context.Context, sessionID, modelRef, effort string) (ChatSessionSummary, error) {
	var out ChatSessionSummary
	body := map[string]any{"modelRef":modelRef, "effort":effort, "setAsPrimary":false}
	err := c.doJSON(ctx, http.MethodPatch, "/api/sessions/"+url.PathEscape(sessionID)+"/model", body, &out)
	return out, acknowledged(out.SessionID==sessionID && out.ModelRef==modelRef && out.Effort!="", err)
}

func (c *Client) GetProviderSheet(ctx context.Context, providerID string) (ProviderSheetResponse, error) {
	var out ProviderSheetResponse
	err := c.doJSON(ctx, http.MethodGet, "/api/models/providers/"+url.PathEscape(providerID), nil, &out)
	return out, err
}

func (c *Client) UpsertModelProvider(ctx context.Context, payload map[string]any) (ModelProviderRecord, error) {
	var out ModelProviderRecord
	method := http.MethodPost
	path := "/api/models/providers"
	if id, ok := payload["id"].(string); ok && strings.TrimSpace(id) != "" {
		if isPatch, _ := payload["_patch"].(bool); isPatch {
			method = http.MethodPatch
			path = "/api/models/providers/" + url.PathEscape(id)
		}
	}
	err := c.doJSON(ctx, method, path, payload, &out)
	return out, err
}

func (c *Client) DeleteModelProvider(ctx context.Context, providerID string) error {
	return c.doJSON(ctx, http.MethodDelete, "/api/models/providers/"+url.PathEscape(providerID), nil, nil)
}

func (c *Client) FetchProviderModels(ctx context.Context, providerID string) ([]ModelCatalogEntry, error) {
	var resp struct {
		Models []ModelCatalogEntry `json:"models"`
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/models/providers/"+url.PathEscape(providerID)+"/fetch-models", map[string]any{}, &resp)
	return resp.Models, err
}

func (c *Client) UpdateProviderEnabledModels(ctx context.Context, providerID string, enabledModels []string, customAdditions []string) (ModelProviderRecord, error) {
	var out ModelProviderRecord
	if enabledModels == nil { enabledModels = []string{} }
	err := c.doJSON(ctx, http.MethodPatch, "/api/models/providers/"+url.PathEscape(providerID), map[string]any{
		"enabledModels":   enabledModels,
		"customAdditions": customAdditions,
	}, &out)
	return out, err
}

func (c *Client) TestProviderConnectivity(ctx context.Context, providerID string) (int, bool, string, error) {
	var resp struct {
		OK        bool   `json:"ok"`
		LatencyMs int    `json:"latencyMs"`
		Error     string `json:"error"`
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/models/providers/"+url.PathEscape(providerID)+"/test", map[string]any{}, &resp)
	return resp.LatencyMs, resp.OK, resp.Error, err
}

func (c *Client) UpsertModelOverride(ctx context.Context, ov ModelCapabilityOverride) error {
	return c.doJSON(ctx, http.MethodPut, "/api/models/overrides", ov, nil)
}

func (c *Client) SaveRoutingGroup(ctx context.Context, group map[string]any) (ModelRoutingGroup, error) {
	var out ModelRoutingGroup
	err := c.doJSON(ctx, http.MethodPost, "/api/models/groups", group, &out)
	return out, err
}

func (c *Client) DeleteRoutingGroup(ctx context.Context, groupID string) error {
	return c.doJSON(ctx, http.MethodDelete, "/api/models/groups/"+url.PathEscape(groupID), nil, nil)
}

func (c *Client) GetFullUsageDashboard(ctx context.Context, sessionID string) (FullUsageDashboardResponse, error) {
	var out FullUsageDashboardResponse
	q := ""
	if strings.TrimSpace(sessionID) != "" {
		q = "?sessionId=" + url.QueryEscape(sessionID)
	}
	err := c.doJSON(ctx, http.MethodGet, "/api/usage/dashboard"+q, nil, &out)
	return out, err
}


