package hostclient

import (
	"context"
	"net/url"
)

type ControlObject struct {
	ID, Kind, Title, Text string
	Pinned                bool
	Done                  []int
}
type ControlReport struct{ Calls, Tokens, Unattributed int }
type Inspection struct {
	Messages, Chars, Tools int
	Sources                []string
}
type Controls struct {
	ShellSelectable                               bool
	ShellPreference, ShellFamily, ShellVersion    string
	SessionID, Prompt, Guide, MessageID, Reaction string
	Flags                                         map[string]bool
	Revision, Used, Capacity                      int
	Report                                        *ControlReport
	Inspection                                    *Inspection
	Telemetry                                     *struct{ Turns, Tools, Failed int }
	Objects                                       []ControlObject
	Opened                                        *ControlObject
	Devices                                       []struct {
		ID, Kind     string
		Capabilities []string
		Granted      bool
	}
	Unavailable, Channels []string
}

func (c *Client) SessionControls(ctx context.Context, sid string, b map[string]any) (*Controls, error) {
	var result Controls
	endpoint := "/api/v1/bunny/sessions/" + url.PathEscape(sid) + "/controls"
	var err error
	if b == nil {
		err = c.doJSON(ctx, "GET", endpoint, nil, &result)
	} else {
		err = c.doJSON(ctx, "POST", endpoint, b, &result)
	}
	return &result, err
}
