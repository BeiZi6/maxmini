package hostclient

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"time"
)

// Only expose status to the desktop; error bodies may contain provider secrets.
type HTTPError struct {
	Status int `json:"-"`
}

func (e *HTTPError) Error() string { return fmt.Sprintf("宿主机请求失败（%d）", e.Status) }
func IsStatus(err error, status int) bool {
	var e *HTTPError
	return errors.As(err, &e) && e.Status == status
}
func acknowledged(ok bool, err error) error {
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("宿主机未确认操作")
	}
	return nil
}

type MessageReceipt struct {
	Accepted       bool        `json:"accepted"`
	UserMessage    ChatMessage `json:"userMessage"`
	RuntimeStatus  string      `json:"runtimeStatus"`
	SuggestedTitle string      `json:"suggestedTitle"`
	MissingReason  string      `json:"missingReason"`
}
type ActionReceipt struct {
	OK              bool   `json:"ok"`
	AlreadyAnswered bool   `json:"alreadyAnswered"`
	Status          string `json:"status"`
	Reason          string `json:"reason"`
}

const bunny = "/api/v1/bunny/"

func replyOwner(session, space, task string, version int) map[string]any {
	body := map[string]any{"sessionId": session}
	if space != "" {
		body["spaceId"] = space
	}
	if task != "" {
		body["originTaskId"] = task
	}
	if version > 0 {
		body["version"] = version
	}
	return body
}

func (c *Client) SubmitQuestionnaire(ctx context.Context, q QuestionnaireRequest, answers []map[string]any) (ActionReceipt, error) {
	var out ActionReceipt
	if q.SessionID == "" || q.ID() == "" {
		return out, errors.New("问卷来源无效")
	}
	body := replyOwner(q.SessionID, q.SpaceID, q.OriginTaskID, q.Version)
	body["requestId"] = q.ID()
	action := "dismiss"
	if answers != nil {
		action = "reply"
		body["answers"] = answers
		body["submittedAt"] = time.Now().UnixMilli()
	}
	err := c.doJSON(ctx, "POST", bunny+"questionnaires/"+url.PathEscape(q.ID())+"/"+action, body, &out)
	return out, acknowledged(out.OK, err)
}

type Brief struct {
	SpaceID  string            `json:"spaceId"`
	Content  string            `json:"content"`
	Revision json.RawMessage   `json:"revision"`
	Sections map[string]string `json:"sections"`
}

func (c *Client) ReadBrief(ctx context.Context, id string) (Brief, error) {
	var b Brief
	err := c.doJSON(ctx, "GET", bunny+"spaces/"+url.PathEscape(id)+"/context", nil, &b)
	return b, acknowledged(b.SpaceID == id && len(b.Revision) > 0 && string(b.Revision) != "null", err)
}
func (c *Client) SaveBrief(ctx context.Context, b Brief) (Brief, error) {
	var out Brief
	err := c.doJSON(ctx, "PUT", bunny+"spaces/"+url.PathEscape(b.SpaceID)+"/context", map[string]any{"content": b.Content, "expectedRevision": b.Revision}, &out)
	return out, acknowledged(out.SpaceID == b.SpaceID && len(out.Revision) > 0, err)
}
func (c *Client) Assignments(ctx context.Context, space string) ([]TaskNode, error) {
	var out struct {
		Assignments []TaskNode `json:"assignments"`
	}
	err := c.doJSON(ctx, "GET", bunny+"assignments?spaceId="+url.QueryEscape(space), nil, &out)
	return out.Assignments, err
}
func (t TaskNode) HasIdentity() bool {
	return t.TaskID != "" && t.SessionID != "" && t.AssignerSessionID != "" && t.Generation > 0 && t.AssignedAt > 0 && t.ReportKey != ""
}
func (t TaskNode) ReviewAction() (string, string) {
	if !t.HasIdentity() || t.CompletionReason != "" {
		return "", ""
	}
	switch t.Review {
	case "failed", "stopped":
		return "retry-review", "重新核验"
	case "awaitingConclusion":
		if t.VerdictRevision < 1 {
			return "", ""
		}
		if t.VerdictClaim != t.VerdictRevision {
			return "claim-verdict", "领取核验结论"
		}
		if t.VerdictResult == "pass" {
			return "conclude", "确认通过并结案"
		}
	}
	return "", ""
}
func (c *Client) TaskAction(ctx context.Context, t TaskNode, action, reason, text, operationID string) error {
	path := bunny + "assignments/" + url.PathEscape(t.SessionID) + "/" + action
	body := map[string]any{"reason": reason, "prompt": text, "objective": text, "operationId": operationID, "requestId": operationID, "sessionId": t.SessionID}
	if t.AssignerSessionID != "" {
		body["assignerSessionId"] = t.AssignerSessionID
	}
	if t.HasIdentity() {
		body["taskId"] = t.TaskID
		body["generation"] = t.Generation
		body["reportKey"] = t.ReportKey
		body["assignedAt"] = t.AssignedAt
		if t.VerdictRevision > 0 {
			body["revision"] = t.VerdictRevision
		}
	}
	switch action {
	case "stop":
		var out TaskNode
		err := c.doJSON(ctx, "POST", path, body, &out)
		return acknowledged(out.SessionID == t.SessionID && (out.State == "stopped" || out.State == "review_failed"), err)
	case "retry-report":
		if !t.HasIdentity() || !t.ReportPending || t.ReportID == "" || t.ReportAttempts < 6 {
			return errors.New("报告已变化")
		}
		body["reportId"] = t.ReportID
	case "retry-review", "claim-verdict", "conclude":
		if expected, _ := t.ReviewAction(); expected != action {
			return errors.New("核验状态已变化")
		}
		body["userRequested"] = true
	case "append", "cancel", "takeover":
	default:
		return errors.New("不支持的任务操作")
	}
	var res ActionReceipt
	err := c.doJSON(ctx, "POST", path, body, &res)
	return acknowledged(res.OK, err)
}

type Artifact struct {
	ID, Name, Role, SessionID, Version, ReadVersion, MimeType, GrantState string
	Size, Revision                                                        int64
	Revoked, Superseded                                                   bool
	Grants                                                                []ArtifactGrant
}

func (c *Client) Artifacts(ctx context.Context, id string) ([]Artifact, error) {
	var out struct {
		Artifacts []Artifact `json:"artifacts"`
	}
	err := c.doJSON(ctx, "GET", bunny+"artifacts?includeRevoked=1&spaceId="+url.QueryEscape(id), nil, &out)
	return out.Artifacts, err
}
