package hostclient

import (
	"context"
	"errors"
	"net/url"
)

type SpaceRecord struct {
	ID, Name, Goal, MergedInto string
	ArchivedAtMs               *int64
	Revision                   *int64
}

func (c *Client) Spaces(ctx context.Context) ([]SpaceRecord, error) {
	var out struct{ Spaces []SpaceRecord }
	err := c.doJSON(ctx, "GET", bunny+"spaces?includeArchived=true", nil, &out)
	return out.Spaces, acknowledged(out.Spaces != nil, err)
}

type GovernanceInput struct {
	OperationID           string   `json:"operationId"`
	OpKind                string   `json:"opKind"`
	SourceSpaceID         string   `json:"sourceSpaceId"`
	TargetSpaceID         string   `json:"targetSpaceId,omitempty"`
	Preview               bool     `json:"preview"`
	TargetName            string   `json:"targetName,omitempty"`
	TargetSummary         *string  `json:"targetSummary,omitempty"`
	SessionIDs            []string `json:"sessionIds,omitempty"`
	SourceRevision        *int64   `json:"sourceRevision,omitempty"`
	TargetRevision        *int64   `json:"targetRevision,omitempty"`
	SourceContextRevision string   `json:"sourceContextRevision,omitempty"`
	TargetContextRevision string   `json:"targetContextRevision,omitempty"`
}

type GovernanceImpact struct {
	SessionIDs, Active, Pending, Schedules, Reports, Artifacts, Dependencies []string
	SourceContextRevision, TargetContextRevision                             string
}
type GovernanceResult struct {
	OK, Preview                               bool
	OperationID, SourceSpaceID, TargetSpaceID string
	SourceRevision, TargetRevision            *int64
	Impact                                    *GovernanceImpact
}

func (c *Client) Govern(ctx context.Context, in GovernanceInput) (GovernanceResult, error) {
	var out GovernanceResult
	if in.OperationID == "" || in.SourceSpaceID == "" || in.SourceRevision == nil || *in.SourceRevision < 0 || (!in.Preview && in.SourceContextRevision == "") {
		return out, errors.New("缺少事项预览版本")
	}
	switch in.OpKind {
	case "merge", "migrate":
		if in.TargetSpaceID == "" || in.TargetSpaceID == in.SourceSpaceID || in.TargetRevision == nil || *in.TargetRevision < 0 || (!in.Preview && in.TargetContextRevision == "") {
			return out, errors.New("目标事项或版本无效")
		}
	case "split":
		if len(in.SessionIDs) == 0 || in.TargetRevision != nil || in.TargetContextRevision != "" || in.TargetSpaceID == in.SourceSpaceID || (in.TargetSpaceID == "") != in.Preview {
			return out, errors.New("拆分目标与预览不匹配")
		}
	case "archive", "restore":
		if in.TargetSpaceID != "" || in.TargetRevision != nil || in.TargetContextRevision != "" {
			return out, errors.New("不应指定已有目标事项")
		}
	default:
		return out, errors.New("未知事项操作")
	}
	// Never fall back to /govern: older hosts can ignore the preview flag.
	path := bunny + "spaces/governance/preview"
	if !in.Preview {
		path = bunny + "spaces/" + url.PathEscape(in.SourceSpaceID) + "/govern"
	}
	err := c.doJSON(ctx, "POST", path, in, &out)
	return out, acknowledged(validGovernanceResult(in, out), err)
}

func validGovernanceResult(in GovernanceInput, out GovernanceResult) bool {
	if !out.OK || out.OperationID != in.OperationID || out.SourceSpaceID != in.SourceSpaceID || out.Preview != in.Preview || out.SourceRevision == nil {
		return false
	}
	if in.OpKind == "split" {
		if out.TargetSpaceID == "" || out.TargetSpaceID == in.SourceSpaceID || (in.Preview && out.TargetRevision != nil) || (!in.Preview && (out.TargetRevision == nil || out.TargetSpaceID != in.TargetSpaceID)) {
			return false
		}
	} else if out.TargetSpaceID != in.TargetSpaceID || (out.TargetRevision == nil) != (in.TargetRevision == nil) {
		return false
	}
	if !in.Preview {
		return *out.SourceRevision > *in.SourceRevision && (in.TargetRevision == nil || *out.TargetRevision > *in.TargetRevision)
	}
	i := out.Impact
	if i == nil || i.SourceContextRevision == "" || *out.SourceRevision != *in.SourceRevision || i.Active == nil || i.Pending == nil || i.Reports == nil || i.Schedules == nil || i.Dependencies == nil || i.Artifacts == nil || i.SessionIDs == nil {
		return false
	}
	return in.TargetRevision == nil || (*out.TargetRevision == *in.TargetRevision && i.TargetContextRevision != "")
}
