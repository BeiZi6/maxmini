package frameflow

import (
	"sync"
	"time"
)

// TransportMode represents the active media transport channel.
type TransportMode string

const (
	TransportJPEGWS     TransportMode = "jpeg-ws"
	TransportWebRTCH264 TransportMode = "webrtc-h264"
	TransportWebRTCH265 TransportMode = "webrtc-h265"
)

// Profile contains the current adaptive capture/encode parameters.
type Profile struct {
	FPS             int           `json:"fps"`
	JPEGQuality     int           `json:"jpegQuality"`
	TargetBitrateKb int           `json:"targetBitrateKb"`
	Transport       TransportMode `json:"transport"`
	RTTMs           int64         `json:"rttMs"`
	KeyframeNeeded  bool          `json:"keyframeNeeded"`
}

// WebRTCUpgrader defines the pluggable interface for upgrading a live JPEG stream
// to hardware-accelerated WebRTC H.264/H.265 without black-screen interruption.
type WebRTCUpgrader interface {
	SupportedCodecs() []string
	HandleOffer(sdp string, preferredCodecs []string) (accepted bool, codec string, answerSDP string, reason string)
}

// Controller implements adaptive FrameFlow bitrate/FPS/JPEG quality control and
// zero-black-screen WebRTC upgrade / freeze-fallback state transitions.
type Controller struct {
	mu              sync.Mutex
	minFPS          int
	maxFPS          int
	curFPS          int
	curQuality      int
	bitrateKb       int
	rttMs           int64
	throughputKbps  float64
	transport       TransportMode
	firstFrameSent  bool
	keyframePending bool
	lastFrameAt     time.Time
	freezeThreshold time.Duration
	upgrader        WebRTCUpgrader
}

// NewController creates a FrameFlow controller tuned for crisp fast first-frame delivery.
func NewController(upgrader WebRTCUpgrader) *Controller {
	return &Controller{
		minFPS:          4,
		maxFPS:          30,
		curFPS:          15,
		curQuality:      74,
		bitrateKb:       4000,
		transport:       TransportJPEGWS,
		keyframePending: true,
		freezeThreshold: 2500 * time.Millisecond,
		upgrader:        upgrader,
	}
}

// ObserveRTT feeds heartbeat RTT measurements into the adaptive controller.
func (c *Controller) ObserveRTT(rtt time.Duration) Profile {
	c.mu.Lock()
	defer c.mu.Unlock()
	ms := rtt.Milliseconds()
	if ms < 0 {
		ms = 0
	}
	if c.rttMs == 0 {
		c.rttMs = ms
	} else {
		// EWMA smoothing
		c.rttMs = (c.rttMs*3 + ms) / 4
	}
	c.recomputeLocked()
	return c.profileLocked()
}

// ObserveFrameSent records frame size and encode/write duration for throughput estimation.
func (c *Controller) ObserveFrameSent(bytesSent int, writeDuration time.Duration) Profile {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.firstFrameSent = true
	c.keyframePending = false
	c.lastFrameAt = time.Now()
	if writeDuration <= 0 {
		writeDuration = time.Millisecond
	}
	instantKbps := float64(bytesSent*8) / (writeDuration.Seconds() * 1000.0)
	if instantKbps > 200000 {
		instantKbps = 200000
	}
	if c.throughputKbps == 0 {
		c.throughputKbps = instantKbps
	} else {
		c.throughputKbps = c.throughputKbps*0.7 + instantKbps*0.3
	}
	if writeDuration > 180*time.Millisecond {
		// Congestion backpressure: step down quality & FPS quickly
		if c.curFPS > c.minFPS {
			c.curFPS -= 2
			if c.curFPS < c.minFPS {
				c.curFPS = c.minFPS
			}
		}
		if c.curQuality > 45 {
			c.curQuality -= 6
		}
	} else {
		c.recomputeLocked()
	}
	return c.profileLocked()
}

// RequestKeyframe marks an immediate keyframe / fast JPEG refresh needed.
func (c *Controller) RequestKeyframe() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.keyframePending = true
}

// NegotiateWebRTC evaluates an incoming WebRTC offer and guarantees fallback to jpeg-ws
// with an immediate keyframe if hardware WebRTC is unavailable (zero-black-screen contract).
func (c *Controller) NegotiateWebRTC(sdp string, preferred []string) (accepted bool, codec string, answerSDP string, fallback string, reason string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.upgrader != nil {
		ok, chosen, ans, why := c.upgrader.HandleOffer(sdp, preferred)
		if ok {
			switch chosen {
			case "video/H265":
				c.transport = TransportWebRTCH265
			default:
				c.transport = TransportWebRTCH264
			}
			return true, chosen, ans, string(TransportJPEGWS), why
		}
		c.transport = TransportJPEGWS
		c.keyframePending = true
		return false, "image/jpeg", "", string(TransportJPEGWS), why
	}
	c.transport = TransportJPEGWS
	c.keyframePending = true
	return false, "image/jpeg", "", string(TransportJPEGWS), "webrtc_media_engine_standby_using_adaptive_jpeg_ws"
}

// FallbackToJPEG switches immediately back to jpeg-ws (e.g. ScreenFreezeWatch > 2.5s).
func (c *Controller) FallbackToJPEG() Profile {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.transport = TransportJPEGWS
	c.keyframePending = true
	return c.profileLocked()
}

// FrameInterval returns the target capture interval for the current adaptive profile.
func (c *Controller) FrameInterval() time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.firstFrameSent || c.keyframePending {
		return 15 * time.Millisecond
	}
	fps := c.curFPS
	if fps < c.minFPS {
		fps = c.minFPS
	}
	return time.Second / time.Duration(fps)
}

// CurrentProfile returns a snapshot of the active FrameFlow profile.
func (c *Controller) CurrentProfile() Profile {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.profileLocked()
}

// SupportedCodecs advertises codecs in priority order.
func (c *Controller) SupportedCodecs() []string {
	if c.upgrader != nil {
		list := c.upgrader.SupportedCodecs()
		if len(list) > 0 {
			return list
		}
	}
	return []string{"video/H265", "video/H264", "image/jpeg"}
}

func (c *Controller) recomputeLocked() {
	switch {
	case c.rttMs <= 25:
		c.curFPS = 24
		c.curQuality = 80
		c.bitrateKb = 8000
	case c.rttMs <= 80:
		c.curFPS = 18
		c.curQuality = 72
		c.bitrateKb = 4500
	case c.rttMs <= 180:
		c.curFPS = 12
		c.curQuality = 60
		c.bitrateKb = 2200
	default:
		c.curFPS = 6
		c.curQuality = 48
		c.bitrateKb = 1000
	}
	if c.throughputKbps > 0 && c.throughputKbps < 1500 && c.curFPS > 8 {
		c.curFPS = 8
		if c.curQuality > 54 {
			c.curQuality = 54
		}
	}
	if c.curFPS < c.minFPS {
		c.curFPS = c.minFPS
	}
	if c.curFPS > c.maxFPS {
		c.curFPS = c.maxFPS
	}
}

func (c *Controller) profileLocked() Profile {
	return Profile{
		FPS:             c.curFPS,
		JPEGQuality:     c.curQuality,
		TargetBitrateKb: c.bitrateKb,
		Transport:       c.transport,
		RTTMs:           c.rttMs,
		KeyframeNeeded:  c.keyframePending,
	}
}
