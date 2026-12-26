package hostclient

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"
)

type ArtifactGrant struct {
	ID          string
	ExpiresAtMs int64
}

func (f Artifact) Available() bool {
	return !f.Revoked && !f.Superseded && f.ID != "" && len(f.Version) == 16
}
func (f Artifact) route(action string) string {
	return bunny + "artifacts/" + url.PathEscape(f.ID) + "/" + action
}
func (c *Client) ChangeArtifact(ctx context.Context, f Artifact, action, grantID string) error {
	if !f.Available() || f.SessionID == "" {
		return errors.New("文件版本失效")
	}
	body := map[string]any{"sessionId": f.SessionID, "version": f.Version}
	var result struct {
		ID, Version string
		Revoked     bool
		ExpiresAtMs int64
	}
	status := 200
	switch action {
	case "grant":
		status = 201
	case "revoke-link":
		if grantID == "" {
			return errors.New("未指定授权")
		}
		body["grantId"] = grantID
	case "revoke":
	default:
		return errors.New("未知文件操作")
	}
	err := c.doJSONStatus(ctx, "POST", f.route(action), body, &result, status)
	if action == "grant" {
		return acknowledged(result.ID != "" && result.Version == f.Version && result.ExpiresAtMs > time.Now().UnixMilli(), err)
	}
	return acknowledged(result.Revoked, err)
}
func (c *Client) ReadArtifact(ctx context.Context, f Artifact) error {
	if !f.Available() {
		return errors.New("文件版本失效")
	}
	var receipt struct {
		ReadVersion string
		Revoked     bool
	}
	err := c.doJSONStatus(ctx, "POST", f.route("read"), map[string]any{"version": f.Version, "baseRevision": f.Revision}, &receipt, 200)
	if err != nil {
		return err
	}
	return acknowledged(receipt.ReadVersion == f.Version && !receipt.Revoked, nil)
}
func (c *Client) FetchArtifact(ctx context.Context, f Artifact, preview bool, grantID string) ([]byte, error) {
	if !f.Available() || f.Size < 0 || f.Size > 128<<20 {
		return nil, errors.New("文件不可用或超过 128 MB")
	}
	path := f.route("download")
	if preview {
		path = f.route("content")
	}
	if grantID != "" {
		path = bunny + "artifact-links/" + url.PathEscape(grantID)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", c.origin+path+"?expectedVersion="+url.QueryEscape(f.Version), nil)
	if err != nil {
		return nil, err
	}
	res, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, &HTTPError{Status: res.StatusCode}
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, f.Size+1))
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(data)
	if res.Header.Get("X-Artifact-Version") != f.Version || int64(len(data)) != f.Size || hex.EncodeToString(digest[:8]) != f.Version {
		return nil, errors.New("文件内容与版本不一致")
	}
	return data, nil
}
