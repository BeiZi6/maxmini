package hostclient

import (
	"context"
	"net/url"
)

type GoalCounts struct{ Requests, Tokens int }
type GoalAccounting struct {
	WorkRequests, GraceRequests, ReservedRequests, UnknownRequests, LegacyRequests int
	UsageIncomplete                                                                bool
	ByKind                                                                         map[string]GoalCounts
}
type GoalTokens struct {
	Input, Output, CacheRead, CacheWrite, Unattributed int
	CacheWriteUnreported                               bool
}

func (c *Client) GoalResource(ctx context.Context, sid, localPath string) (MessageAttachment, error) {
	return c.uploadTo(ctx, localPath, "/api/v1/bunny/sessions/"+url.PathEscape(sid)+"/goal/resources")
}

type ThreadGoal struct {
	Accounting                                           *GoalAccounting
	TokenUsage                                           *GoalTokens
	Resources                                            []MessageAttachment
	VerificationMode, VerificationRoute                  string
	Children                                             []struct{ ID, Kind, Status string }
	GoalID                                               string `json:"goalId"`
	Objective, Status, Phase, Reason, Review, Summary    string
	Revision, Rounds, TokensUsed, RequestsUsed, ActiveMs int
	TokenBudget, RequestLimit, ActiveSecondsLimit        *int
}

func (c *Client) Goal(ctx context.Context, sid string, body map[string]any) (*ThreadGoal, error) {
	var result struct {
		Goal *ThreadGoal `json:"goal"`
	}
	path := "/api/v1/bunny/sessions/" + url.PathEscape(sid) + "/goal"
	var err error
	if body == nil {
		err = c.doJSON(ctx, "GET", path, nil, &result)
	} else {
		err = c.doJSON(ctx, "POST", path, body, &result)
	}
	return result.Goal, err
}
