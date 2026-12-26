package hostclient

import (
	"context"
	"net/url"
)

type ThreadGoal struct {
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
