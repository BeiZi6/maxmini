//go:build windows

package input

import (
	"encoding/binary"
	"errors"
	"math"
	"syscall"
	"unsafe"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
)

var (
	user32Input   = syscall.NewLazyDLL("user32.dll")
	procSendInput = user32Input.NewProc("SendInput")
)

const (
	inputMouse    uint32 = 0
	inputKeyboard uint32 = 1

	mouseEventfMove        uint32 = 0x0001
	mouseEventfLeftDown    uint32 = 0x0002
	mouseEventfLeftUp      uint32 = 0x0004
	mouseEventfRightDown   uint32 = 0x0008
	mouseEventfRightUp     uint32 = 0x0010
	mouseEventfWheel       uint32 = 0x0800
	mouseEventfHWheel      uint32 = 0x1000
	mouseEventfVirtualDesk uint32 = 0x4000
	mouseEventfAbsolute    uint32 = 0x8000

	keyEventfExtendedKey uint32 = 0x0001
	keyEventfKeyUp       uint32 = 0x0002
	keyEventfUnicode     uint32 = 0x0004
)

// winInput matches Win32 INPUT on 64-bit Windows (40 bytes: 4-byte Type + 4-byte pad + 32-byte union).
type winInput struct {
	Type uint32
	_    uint32
	Data [32]byte
}

func makeMouseInput(dx, dy int32, mouseData, flags uint32) winInput {
	var in winInput
	in.Type = inputMouse
	binary.LittleEndian.PutUint32(in.Data[0:4], uint32(dx))
	binary.LittleEndian.PutUint32(in.Data[4:8], uint32(dy))
	binary.LittleEndian.PutUint32(in.Data[8:12], mouseData)
	binary.LittleEndian.PutUint32(in.Data[12:16], flags)
	return in
}

func makeKeyboardInput(ev EncodedKeyEvent) winInput {
	var in winInput
	in.Type = inputKeyboard
	var flags uint32
	if ev.IsUnicode {
		flags |= keyEventfUnicode
	}
	if ev.KeyUp {
		flags |= keyEventfKeyUp
	}
	if ev.Extended {
		flags |= keyEventfExtendedKey
	}
	binary.LittleEndian.PutUint16(in.Data[0:2], ev.VK)
	binary.LittleEndian.PutUint16(in.Data[2:4], ev.Scan)
	binary.LittleEndian.PutUint32(in.Data[4:8], flags)
	return in
}

func sendWinInputs(inputs []winInput) error {
	if len(inputs) == 0 {
		return nil
	}
	sent, _, err := procSendInput.Call(
		uintptr(len(inputs)),
		uintptr(unsafe.Pointer(&inputs[0])),
		unsafe.Sizeof(inputs[0]),
	)
	if sent == 0 {
		if err != nil {
			return err
		}
		return errors.New("SendInput injected 0 events (UIPI or secure desktop block)")
	}
	return nil
}

// WindowsInjector executes real Win32 SendInput operations.
type WindowsInjector struct{}

// NewDefaultInjector returns the Windows SendInput injector.
func NewDefaultInjector() Injector {
	return &WindowsInjector{}
}

func (w *WindowsInjector) InjectPointer(ev protocol.PointerInput, targetBounds capture.Rect, virtualBounds capture.Rect) error {
	ax, ay := NormalizedToSendInputAbsolute(ev.X, ev.Y, targetBounds, virtualBounds)
	moveFlags := mouseEventfMove | mouseEventfAbsolute | mouseEventfVirtualDesk

	var batch []winInput
	switch ev.Action {
	case "move":
		batch = []winInput{makeMouseInput(ax, ay, 0, moveFlags)}
	case "down":
		batch = []winInput{
			makeMouseInput(ax, ay, 0, moveFlags),
			makeMouseInput(ax, ay, 0, mouseEventfLeftDown),
		}
	case "up":
		batch = []winInput{
			makeMouseInput(ax, ay, 0, moveFlags),
			makeMouseInput(ax, ay, 0, mouseEventfLeftUp),
		}
	case "click":
		batch = []winInput{
			makeMouseInput(ax, ay, 0, moveFlags),
			makeMouseInput(ax, ay, 0, mouseEventfLeftDown),
			makeMouseInput(ax, ay, 0, mouseEventfLeftUp),
		}
	case "double_click":
		batch = []winInput{
			makeMouseInput(ax, ay, 0, moveFlags),
			makeMouseInput(ax, ay, 0, mouseEventfLeftDown),
			makeMouseInput(ax, ay, 0, mouseEventfLeftUp),
			makeMouseInput(ax, ay, 0, mouseEventfLeftDown),
			makeMouseInput(ax, ay, 0, mouseEventfLeftUp),
		}
	case "right_click":
		batch = []winInput{
			makeMouseInput(ax, ay, 0, moveFlags),
			makeMouseInput(ax, ay, 0, mouseEventfRightDown),
			makeMouseInput(ax, ay, 0, mouseEventfRightUp),
		}
	case "scroll":
		batch = append(batch, makeMouseInput(ax, ay, 0, moveFlags))
		if ev.DY != 0 {
			delta := int32(math.Round(ev.DY * 120.0))
			batch = append(batch, makeMouseInput(0, 0, uint32(delta), mouseEventfWheel))
		}
		if ev.DX != 0 {
			delta := int32(math.Round(ev.DX * 120.0))
			batch = append(batch, makeMouseInput(0, 0, uint32(delta), mouseEventfHWheel))
		}
	default:
		return errors.New("unsupported pointer action: " + ev.Action)
	}
	return sendWinInputs(batch)
}

func (w *WindowsInjector) InjectTextCommit(text string) error {
	encoded := EncodeUnicodeTextEvents(text)
	if len(encoded) == 0 {
		return nil
	}
	batch := make([]winInput, 0, len(encoded))
	for _, ev := range encoded {
		batch = append(batch, makeKeyboardInput(ev))
	}
	return sendWinInputs(batch)
}

func (w *WindowsInjector) InjectKeyChord(key string, mods []string) error {
	encoded, err := EncodeKeyChordEvents(key, mods)
	if err != nil {
		return err
	}
	batch := make([]winInput, 0, len(encoded))
	for _, ev := range encoded {
		batch = append(batch, makeKeyboardInput(ev))
	}
	return sendWinInputs(batch)
}
