package hostclient

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

type EventStream struct {
	// BeforeConnect reconciles a fresh snapshot before requesting its replay tail.
	BeforeConnect func(context.Context) (int64, string, error)
	origin  string
	lastSeq atomic.Int64
	onFrame func(EventFrame)
	onState func(connected bool)
}

func NewEventStream(origin string, onFrame func(EventFrame), onState func(connected bool)) *EventStream {
	return &EventStream{
		origin:  strings.TrimRight(origin, "/"),
		onFrame: onFrame,
		onState: onState,
	}
}

func (s *EventStream) LastSeq() int64 { return s.lastSeq.Load() }

func (s *EventStream) Run(ctx context.Context) {
	backoff := 250 * time.Millisecond
	for {
		if ctx.Err() != nil {
			return
		}
		err := s.connectOnce(ctx)
		if s.onState != nil {
			s.onState(false)
		}
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < 3*time.Second {
				backoff *= 2
			}
		} else {
			backoff = 250 * time.Millisecond
		}
	}
}

func (s *EventStream) connectOnce(ctx context.Context) error {
	var epoch string
	if s.BeforeConnect != nil {
		seq,serverEpoch,err := s.BeforeConnect(ctx)
		epoch=serverEpoch
		if err != nil { return err }
		s.lastSeq.Store(seq)
	}
	u, err := url.Parse(s.origin)
	if err != nil {
		return err
	}
	host := u.Host
	if !strings.Contains(host, ":") {
		host += ":80"
	}
	var dialer net.Dialer
	dialer.Timeout = 4 * time.Second
	conn, err := dialer.DialContext(ctx, "tcp", host)
	if err != nil {
		return err
	}
	defer conn.Close()

	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	_ = conn.SetDeadline(time.Now().Add(8 * time.Second))

	keyBytes := make([]byte, 16)
	_, _ = rand.Read(keyBytes)
	wsKey := base64.StdEncoding.EncodeToString(keyBytes)

	path := "/ws/bunny/events?afterSeq=" + strconv.FormatInt(s.lastSeq.Load(), 10)
	if epoch!="" {path+="&serverEpoch="+url.QueryEscape(epoch)}
	reqStr := fmt.Sprintf(
		"GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n",
		path, host, wsKey,
	)
	if _, err := io.WriteString(conn, reqStr); err != nil {
		return err
	}

	br := bufio.NewReaderSize(conn, 8192)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		return fmt.Errorf("ws upgrade status %d", resp.StatusCode)
	}
	h := sha1.Sum([]byte(wsKey + wsGUID))
	expectedAccept := base64.StdEncoding.EncodeToString(h[:])
	if resp.Header.Get("Sec-WebSocket-Accept") != expectedAccept {
		return errors.New("ws invalid Sec-WebSocket-Accept")
	}

	_ = conn.SetDeadline(time.Time{})
	if s.onState != nil {
		s.onState(true)
	}

	for {
		op, payload, err := readWSFrame(br)
		if err != nil {
			return err
		}
		switch op {
		case 0x1:
			var frame EventFrame
			if err := json.Unmarshal(payload, &frame); err != nil { return err }
			if frame.Type == "bunny.seq_expired" || frame.Type == "bunny.seqExpired" || frame.Seq > s.lastSeq.Load()+1 {
				s.lastSeq.Store(0)
				return errors.New("事件游标已过期")
			}
			if frame.Seq <= s.lastSeq.Load() { continue }
			if s.onFrame != nil { s.onFrame(frame) }
			s.lastSeq.Store(frame.Seq)
		case 0x8:
			return io.EOF
		case 0x9:
			_ = writeMaskedControl(conn, 0xA, payload)
		}
	}
}

func readWSFrame(r *bufio.Reader) (byte, []byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	op := hdr[0] & 0x0F
	masked := (hdr[1] & 0x80) != 0
	length := uint64(hdr[1] & 0x7F)
	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	if length > 16<<20 {
		return 0, nil, errors.New("ws frame exceeds 16 MiB limit")
	}
	var maskKey [4]byte
	if masked {
		if _, err := io.ReadFull(r, maskKey[:]); err != nil {
			return 0, nil, err
		}
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= maskKey[i%4]
		}
	}
	return op, payload, nil
}

func writeMaskedControl(w io.Writer, opcode byte, payload []byte) error {
	if len(payload) > 125 {
		payload = payload[:125]
	}
	var mask [4]byte
	_, _ = rand.Read(mask[:])
	buf := make([]byte, 2+4+len(payload))
	buf[0] = 0x80 | (opcode & 0x0F)
	buf[1] = 0x80 | byte(len(payload))
	copy(buf[2:6], mask[:])
	for i := range payload {
		buf[6+i] = payload[i] ^ mask[i%4]
	}
	_, err := w.Write(buf)
	return err
}
