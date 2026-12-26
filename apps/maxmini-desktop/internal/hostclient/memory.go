package hostclient

import (
	"context"
	"errors"
)

type MemoryItem struct{ ID, Scope, SpaceID, SessionID, SourceSessionID, Title, Content string }
type MemorySnapshot struct {
	Enabled           bool
	Revision          int64
	Pending, Approved []MemoryItem
}

func (c *Client) MemoryReview(ctx context.Context, action, id string, revision int64) (*MemorySnapshot, error) {
	var out MemorySnapshot
	method := "GET"
	var body any
	if action != "" {
		method = "POST"
		body = map[string]any{"action": action, "id": id, "baseRevision": revision}
	}
	if err := c.doJSONStatus(ctx, method, bunny+"memory/review", body, &out, 200); err != nil {
		return nil, err
	}
	if out.Pending == nil || out.Approved == nil || (action != "" && out.Revision <= revision) {
		return nil, errors.New("宿主机未确认记忆状态")
	}
	return &out, nil
}
