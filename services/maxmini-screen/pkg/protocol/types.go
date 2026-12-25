package protocol

import (
	"encoding/binary"
	"errors"
	"strings"
)

// BinaryFrameMagic is the 4-byte magic prefix for Maxmini Screen Frame (MXSF) binary payloads.
var BinaryFrameMagic = [4]byte{'M', 'X', 'S', 'F'}

const (
	BinaryFrameVersion    uint8 = 1
	BinaryFrameHeaderSize       = 28

	FrameFlagKeyframe      uint8 = 1 << 0
	FrameFlagCursorHidden  uint8 = 1 << 1
	FrameFlagSecureDesktop uint8 = 1 << 2

	CodecCodeJPEG uint8 = 1
	CodecCodeH264 uint8 = 2
	CodecCodeH265 uint8 = 3
)

// TargetDescriptor identifies either a physical display or a single top-level window.
type TargetDescriptor struct {
	Kind    string `json:"kind"` // "display" | "window"
	ID      int64  `json:"id"`
	AppName string `json:"appName,omitempty"`
	Title   string `json:"title,omitempty"`
}

// SourceSize describes the pixel dimensions and DPI scale of the captured surface.
type SourceSize struct {
	W     int     `json:"w"`
	H     int     `json:"h"`
	Scale float64 `json:"scale"`
}

// StatusFrame mirrors protocol/screen-ws.schema.json#/$defs/StatusFrame with forward-compatible telemetry.
type StatusFrame struct {
	Type                 string           `json:"type"`
	EpochID              uint64           `json:"epochId"`
	Target               TargetDescriptor `json:"target"`
	SourceSize           SourceSize       `json:"sourceSize"`
	SecureDesktop        bool             `json:"secureDesktop"`
	CursorHiddenInStream bool             `json:"cursorHiddenInStream"`
	Codecs               []string         `json:"codecs"`
	CurtainActive        bool             `json:"curtainActive,omitempty"`
	Transport            string           `json:"transport,omitempty"`
	FPS                  int              `json:"fps,omitempty"`
	Quality              int              `json:"quality,omitempty"`
	RTTMs                int64            `json:"rttMs,omitempty"`
	SecdeskReady         bool             `json:"secdeskReady,omitempty"`
}

// PointerInput mirrors protocol/screen-ws.schema.json#/$defs/PointerInput.
type PointerInput struct {
	Type         string  `json:"type"`
	Seq          uint64  `json:"seq"`
	EpochID      uint64  `json:"epochId"`
	Action       string  `json:"action"` // move|down|up|click|double_click|right_click|scroll
	X            float64 `json:"x"`
	Y            float64 `json:"y"`
	DX           float64 `json:"dx,omitempty"`
	DY           float64 `json:"dy,omitempty"`
	Coalesceable bool    `json:"coalesceable,omitempty"`
}

// TextCommitInput mirrors protocol/screen-ws.schema.json#/$defs/TextCommitInput.
type TextCommitInput struct {
	Type    string `json:"type"`
	Seq     uint64 `json:"seq"`
	EpochID uint64 `json:"epochId"`
	Text    string `json:"text"`
}

// KeyChordInput mirrors protocol/screen-ws.schema.json#/$defs/KeyChordInput.
type KeyChordInput struct {
	Type    string   `json:"type"`
	Seq     uint64   `json:"seq"`
	EpochID uint64   `json:"epochId"`
	Key     string   `json:"key"`
	Mods    []string `json:"mods"`
	Chord   string   `json:"chord,omitempty"` // legacy compatibility field (e.g. "Ctrl+C")
}

// NormalizedKeyChord resolves either structured key+mods or legacy chord string into canonical key and mods.
func (k KeyChordInput) Normalized() (string, []string) {
	if strings.TrimSpace(k.Key) != "" {
		mods := make([]string, 0, len(k.Mods))
		for _, m := range k.Mods {
			if nm := normalizeMod(m); nm != "" {
				mods = append(mods, nm)
			}
		}
		return strings.TrimSpace(k.Key), mods
	}
	if strings.TrimSpace(k.Chord) == "" {
		return "", nil
	}
	parts := strings.Split(k.Chord, "+")
	if len(parts) == 1 {
		return strings.TrimSpace(parts[0]), nil
	}
	mods := make([]string, 0, len(parts)-1)
	for _, p := range parts[:len(parts)-1] {
		if nm := normalizeMod(p); nm != "" {
			mods = append(mods, nm)
		}
	}
	return strings.TrimSpace(parts[len(parts)-1]), mods
}

func normalizeMod(m string) string {
	switch strings.ToLower(strings.TrimSpace(m)) {
	case "cmd", "win", "super", "meta":
		return "cmd"
	case "ctrl", "control":
		return "ctrl"
	case "alt", "option", "opt":
		return "alt"
	case "shift":
		return "shift"
	default:
		return ""
	}
}

// InputAck mirrors protocol/screen-ws.schema.json#/$defs/InputAck.
type InputAck struct {
	Type           string `json:"type"`
	Seq            uint64 `json:"seq"`
	OK             bool   `json:"ok"`
	Dropped        string `json:"dropped,omitempty"` // epoch_mismatch | secure_desktop_blocked | timeout
	CurrentEpochID uint64 `json:"currentEpochId,omitempty"`
}

// Heartbeat mirrors protocol/screen-ws.schema.json#/$defs/Heartbeat.
type Heartbeat struct {
	Type string `json:"type"` // "ping" | "pong"
	T    int64  `json:"t"`
}

// SelectTargetRequest switches capture source between displays and individual windows.
type SelectTargetRequest struct {
	Type string `json:"type"` // "select_target"
	Kind string `json:"kind"` // "display" | "window"
	ID   int64  `json:"id"`
}

// SetCurtainRequest toggles the Windows privacy curtain.
type SetCurtainRequest struct {
	Type    string `json:"type"` // "set_curtain"
	Enabled bool   `json:"enabled"`
}

// WebRTCOfferRequest negotiates optional WebRTC H.264/H.265 media channel upgrade.
type WebRTCOfferRequest struct {
	Type   string   `json:"type"` // "webrtc_offer"
	SDP    string   `json:"sdp"`
	Codecs []string `json:"codecs,omitempty"`
}

// WebRTCAnswerResponse returns WebRTC negotiation state or clean JPEG fallback.
type WebRTCAnswerResponse struct {
	Type      string `json:"type"` // "webrtc_answer"
	Accepted  bool   `json:"accepted"`
	Codec     string `json:"codec"`
	Fallback  string `json:"fallback"`
	SDP       string `json:"sdp,omitempty"`
	Reason    string `json:"reason,omitempty"`
	EpochID   uint64 `json:"epochId"`
}

// TargetsListFrame lists available displays and windows.
type TargetsListFrame struct {
	Type     string             `json:"type"` // "targets"
	Displays []TargetDescriptor `json:"displays"`
	Windows  []TargetDescriptor `json:"windows"`
}

// BinaryFrameHeader holds the parsed 28-byte MXSF header.
type BinaryFrameHeader struct {
	Version     uint8
	Flags       uint8
	Codec       uint8
	EpochID     uint32
	FrameSeq    uint32
	Width       uint16
	Height      uint16
	TimestampMs uint64
}

// EncodeBinaryFrame prepends the 28-byte MXSF header to an encoded frame payload.
func EncodeBinaryFrame(h BinaryFrameHeader, payload []byte) []byte {
	out := make([]byte, BinaryFrameHeaderSize+len(payload))
	copy(out[0:4], BinaryFrameMagic[:])
	v := h.Version
	if v == 0 {
		v = BinaryFrameVersion
	}
	out[4] = v
	out[5] = h.Flags
	out[6] = h.Codec
	out[7] = 0
	binary.BigEndian.PutUint32(out[8:12], h.EpochID)
	binary.BigEndian.PutUint32(out[12:16], h.FrameSeq)
	binary.BigEndian.PutUint16(out[16:18], h.Width)
	binary.BigEndian.PutUint16(out[18:20], h.Height)
	binary.BigEndian.PutUint64(out[20:28], h.TimestampMs)
	copy(out[BinaryFrameHeaderSize:], payload)
	return out
}

// DecodeBinaryFrame parses an MXSF frame and returns its header and raw payload slice.
func DecodeBinaryFrame(frame []byte) (BinaryFrameHeader, []byte, error) {
	if len(frame) < BinaryFrameHeaderSize {
		return BinaryFrameHeader{}, nil, errors.New("frame shorter than MXSF header")
	}
	if frame[0] != BinaryFrameMagic[0] || frame[1] != BinaryFrameMagic[1] ||
		frame[2] != BinaryFrameMagic[2] || frame[3] != BinaryFrameMagic[3] {
		return BinaryFrameHeader{}, nil, errors.New("invalid MXSF magic")
	}
	h := BinaryFrameHeader{
		Version:     frame[4],
		Flags:       frame[5],
		Codec:       frame[6],
		EpochID:     binary.BigEndian.Uint32(frame[8:12]),
		FrameSeq:    binary.BigEndian.Uint32(frame[12:16]),
		Width:       binary.BigEndian.Uint16(frame[16:18]),
		Height:      binary.BigEndian.Uint16(frame[18:20]),
		TimestampMs: binary.BigEndian.Uint64(frame[20:28]),
	}
	return h, frame[BinaryFrameHeaderSize:], nil
}
