package wsconn

import (
	"bufio"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	OpcodeContinuation = 0x0
	OpcodeText         = 0x1
	OpcodeBinary       = 0x2
	OpcodeClose        = 0x8
	OpcodePing         = 0x9
	OpcodePong         = 0xA

	maxFramePayload = 16 * 1024 * 1024
	wsGUID          = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
)

// Conn is a minimal, zero-dependency RFC 6455 WebSocket connection compatible with
// Node.js ws and Apple URLSessionWebSocketTask.
type Conn struct {
	rw       net.Conn
	br       *bufio.Reader
	isClient bool
	wmu      sync.Mutex
	closed   bool
}

// Upgrade hijacks an HTTP connection and completes the RFC 6455 server handshake.
func Upgrade(w http.ResponseWriter, r *http.Request) (*Conn, error) {
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		http.Error(w, "websocket upgrade required", http.StatusUpgradeRequired)
		return nil, errors.New("missing websocket upgrade header")
	}
	key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
	if key == "" {
		http.Error(w, "missing Sec-WebSocket-Key", http.StatusBadRequest)
		return nil, errors.New("missing Sec-WebSocket-Key")
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "hijack unsupported", http.StatusInternalServerError)
		return nil, errors.New("http.Hijacker unsupported")
	}
	netConn, bufRW, err := hj.Hijack()
	if err != nil {
		return nil, err
	}

	accept := computeAcceptKey(key)
	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := netConn.Write([]byte(resp)); err != nil {
		_ = netConn.Close()
		return nil, err
	}
	return &Conn{
		rw:       netConn,
		br:       bufRW.Reader,
		isClient: false,
	}, nil
}

// Dial opens a client WebSocket connection (used by integration tests and loopback probes).
func Dial(rawURL string, headers http.Header) (*Conn, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	host := u.Host
	if !strings.Contains(host, ":") {
		if u.Scheme == "wss" {
			host += ":443"
		} else {
			host += ":80"
		}
	}
	netConn, err := net.DialTimeout("tcp", host, 5*time.Second)
	if err != nil {
		return nil, err
	}
	var keyBytes [16]byte
	if _, err := io.ReadFull(rand.Reader, keyBytes[:]); err != nil {
		_ = netConn.Close()
		return nil, err
	}
	key := base64.StdEncoding.EncodeToString(keyBytes[:])
	path := u.RequestURI()
	if path == "" {
		path = "/"
	}
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("GET %s HTTP/1.1\r\n", path))
	sb.WriteString(fmt.Sprintf("Host: %s\r\n", u.Host))
	sb.WriteString("Upgrade: websocket\r\n")
	sb.WriteString("Connection: Upgrade\r\n")
	sb.WriteString(fmt.Sprintf("Sec-WebSocket-Key: %s\r\n", key))
	sb.WriteString("Sec-WebSocket-Version: 13\r\n")
	for k, vals := range headers {
		for _, v := range vals {
			sb.WriteString(fmt.Sprintf("%s: %s\r\n", k, v))
		}
	}
	sb.WriteString("\r\n")
	if _, err := netConn.Write([]byte(sb.String())); err != nil {
		_ = netConn.Close()
		return nil, err
	}
	br := bufio.NewReader(netConn)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodGet})
	if err != nil {
		_ = netConn.Close()
		return nil, err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		_ = netConn.Close()
		return nil, fmt.Errorf("websocket handshake failed: status %d", resp.StatusCode)
	}
	expected := computeAcceptKey(key)
	if resp.Header.Get("Sec-WebSocket-Accept") != expected {
		_ = netConn.Close()
		return nil, errors.New("invalid Sec-WebSocket-Accept")
	}
	return &Conn{
		rw:       netConn,
		br:       br,
		isClient: true,
	}, nil
}

func computeAcceptKey(key string) string {
	h := sha1.New()
	_, _ = h.Write([]byte(key + wsGUID))
	return base64.StdEncoding.EncodeToString(h.Sum(nil))
}

// SetReadDeadline sets the read deadline on the underlying connection.
func (c *Conn) SetReadDeadline(t time.Time) error {
	return c.rw.SetReadDeadline(t)
}

// ReadMessage reads a complete (possibly fragmented) data message, automatically replying to Pings.
func (c *Conn) ReadMessage() (byte, []byte, error) {
	var msgOpcode byte
	var assembled []byte
	for {
		fin, opcode, payload, err := c.readFrame()
		if err != nil {
			return 0, nil, err
		}
		switch opcode {
		case OpcodePing:
			_ = c.WriteFrame(OpcodePong, payload)
			continue
		case OpcodePong:
			continue
		case OpcodeClose:
			_ = c.Close()
			return OpcodeClose, payload, io.EOF
		case OpcodeText, OpcodeBinary:
			msgOpcode = opcode
			assembled = append(assembled[:0], payload...)
		case OpcodeContinuation:
			assembled = append(assembled, payload...)
		default:
			continue
		}
		if fin {
			return msgOpcode, assembled, nil
		}
	}
}

func (c *Conn) readFrame() (bool, byte, []byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(c.br, hdr[:]); err != nil {
		return false, 0, nil, err
	}
	fin := (hdr[0] & 0x80) != 0
	opcode := hdr[0] & 0x0F
	masked := (hdr[1] & 0x80) != 0
	length := uint64(hdr[1] & 0x7F)

	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(c.br, ext[:]); err != nil {
			return false, 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(c.br, ext[:]); err != nil {
			return false, 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	if length > maxFramePayload {
		return false, 0, nil, errors.New("websocket payload exceeds limit")
	}

	var maskKey [4]byte
	if masked {
		if _, err := io.ReadFull(c.br, maskKey[:]); err != nil {
			return false, 0, nil, err
		}
	}
	payload := make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(c.br, payload); err != nil {
			return false, 0, nil, err
		}
		if masked {
			for i := range payload {
				payload[i] ^= maskKey[i%4]
			}
		}
	}
	return fin, opcode, payload, nil
}

// WriteText writes a UTF-8 text WebSocket frame safely under mutex.
func (c *Conn) WriteText(data []byte) error {
	return c.WriteFrame(OpcodeText, data)
}

// WriteBinary writes a binary WebSocket frame safely under mutex.
func (c *Conn) WriteBinary(data []byte) error {
	return c.WriteFrame(OpcodeBinary, data)
}

// WriteFrame writes a single FIN WebSocket frame.
func (c *Conn) WriteFrame(opcode byte, payload []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if c.closed {
		return net.ErrClosed
	}

	var hdr [14]byte
	hdr[0] = 0x80 | (opcode & 0x0F)
	n := len(payload)
	hdrLen := 2
	maskBit := byte(0)
	if c.isClient {
		maskBit = 0x80
	}
	switch {
	case n < 126:
		hdr[1] = maskBit | byte(n)
	case n <= 65535:
		hdr[1] = maskBit | 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
		hdrLen = 4
	default:
		hdr[1] = maskBit | 127
		binary.BigEndian.PutUint64(hdr[2:10], uint64(n))
		hdrLen = 10
	}

	var body []byte
	if c.isClient {
		var maskKey [4]byte
		_, _ = io.ReadFull(rand.Reader, maskKey[:])
		copy(hdr[hdrLen:hdrLen+4], maskKey[:])
		hdrLen += 4
		body = make([]byte, n)
		for i := 0; i < n; i++ {
			body[i] = payload[i] ^ maskKey[i%4]
		}
	} else {
		body = payload
	}

	_ = c.rw.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err := c.rw.Write(hdr[:hdrLen]); err != nil {
		return err
	}
	if len(body) > 0 {
		if _, err := c.rw.Write(body); err != nil {
			return err
		}
	}
	return nil
}

// Close sends a close frame (best effort) and closes the underlying TCP connection.
func (c *Conn) Close() error {
	c.wmu.Lock()
	if c.closed {
		c.wmu.Unlock()
		return nil
	}
	c.closed = true
	_ = c.rw.SetWriteDeadline(time.Now().Add(200 * time.Millisecond))
	_, _ = c.rw.Write([]byte{0x88, 0x00})
	err := c.rw.Close()
	c.wmu.Unlock()
	return err
}
