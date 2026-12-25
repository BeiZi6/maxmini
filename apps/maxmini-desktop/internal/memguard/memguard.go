package memguard

import (
	"container/list"
	"runtime"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo/ui"
)

const (
	ActiveLimitBytes             int64  = 128 << 20
	TrayIdleLimitBytes           int64  = 64 << 20
	FreeOSThresholdBytes         uint64 = 16 << 20
	DefaultBitmapCacheMaxEntries        = 24
	DefaultBitmapCacheMaxBytes   int64  = 16 << 20
)

type Mode int32

const (
	ModeActive Mode = iota
	ModeTrayIdle
)

type Guard struct {
	mu           sync.Mutex
	mode         atomic.Int32
	currentLimit atomic.Int64
	stopCh       chan struct{}
	stopped      bool
	decodeSem    chan struct{}
}

func New() *Guard {
	g := &Guard{
		stopCh:    make(chan struct{}),
		decodeSem: make(chan struct{}, 2),
	}
	g.SetMode(ModeActive)
	go g.idleLoop()
	return g
}

func (g *Guard) SetMode(m Mode) {
	g.mode.Store(int32(m))
	g.rebalance()
}

func (g *Guard) Mode() Mode {
	return Mode(g.mode.Load())
}

func (g *Guard) CurrentLimit() int64 {
	return g.currentLimit.Load()
}

func (g *Guard) ReclaimNow() {
	runtime.GC()
	debug.FreeOSMemory()
	g.rebalance()
}

func (g *Guard) AcquireDecodeSlot() {
	g.decodeSem <- struct{}{}
}

func (g *Guard) ReleaseDecodeSlot() {
	<-g.decodeSem
}

func (g *Guard) Close() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.stopped {
		g.stopped = true
		close(g.stopCh)
	}
}

func (g *Guard) rebalance() {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)

	floor := ActiveLimitBytes
	if g.Mode() == ModeTrayIdle {
		floor = TrayIdleLimitBytes
	}
	adaptive := int64(ms.HeapAlloc) * 2
	if adaptive < floor {
		adaptive = floor
	}
	const maxBurst int64 = 512 << 20
	if adaptive > maxBurst {
		adaptive = maxBurst
	}
	debug.SetMemoryLimit(adaptive)
	g.currentLimit.Store(adaptive)
}

func (g *Guard) idleLoop() {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-g.stopCh:
			return
		case <-ticker.C:
			var ms runtime.MemStats
			runtime.ReadMemStats(&ms)
			var reclaimable uint64
			if ms.HeapIdle > ms.HeapReleased {
				reclaimable = ms.HeapIdle - ms.HeapReleased
			}
			if reclaimable > FreeOSThresholdBytes {
				debug.FreeOSMemory()
			}
			g.rebalance()
		}
	}
}

type BitmapCache struct {
	mu         sync.Mutex
	maxEntries int
	maxBytes   int64
	usedBytes  int64
	ll         *list.List
	items      map[string]*list.Element
}

type bitmapEntry struct {
	key   string
	bm    *ui.Bitmap
	bytes int64
}

func NewBitmapCache(maxEntries int, maxBytes int64) *BitmapCache {
	if maxEntries <= 0 {
		maxEntries = DefaultBitmapCacheMaxEntries
	}
	if maxBytes <= 0 {
		maxBytes = DefaultBitmapCacheMaxBytes
	}
	return &BitmapCache{
		maxEntries: maxEntries,
		maxBytes:   maxBytes,
		ll:         list.New(),
		items:      make(map[string]*list.Element, maxEntries),
	}
}

func (c *BitmapCache) Get(key string) (*ui.Bitmap, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok {
		c.ll.MoveToFront(el)
		return el.Value.(*bitmapEntry).bm, true
	}
	return nil, false
}

func (c *BitmapCache) Put(key string, bm *ui.Bitmap) {
	if bm == nil {
		return
	}
	bm.ReleasePixelsOnUpload()
	w, h := bm.Size()
	est := int64(w) * int64(h) * 4
	if est < 1024 {
		est = 1024
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	if el, ok := c.items[key]; ok {
		old := el.Value.(*bitmapEntry)
		c.usedBytes -= old.bytes
		if old.bm != nil && old.bm != bm {
			old.bm.ReleasePixels()
		}
		old.bm = bm
		old.bytes = est
		c.usedBytes += est
		c.ll.MoveToFront(el)
		c.evictLocked()
		return
	}

	el := c.ll.PushFront(&bitmapEntry{key: key, bm: bm, bytes: est})
	c.items[key] = el
	c.usedBytes += est
	c.evictLocked()
}

func (c *BitmapCache) Clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for el := c.ll.Front(); el != nil; el = el.Next() {
		ent := el.Value.(*bitmapEntry)
		if ent.bm != nil {
			ent.bm.ReleasePixels()
		}
	}
	c.ll.Init()
	clear(c.items)
	c.usedBytes = 0
}

func (c *BitmapCache) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ll.Len()
}

func (c *BitmapCache) UsedBytes() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.usedBytes
}

func (c *BitmapCache) evictLocked() {
	for c.ll.Len() > c.maxEntries || (c.ll.Len() > 1 && c.usedBytes > c.maxBytes) {
		back := c.ll.Back()
		if back == nil {
			break
		}
		ent := back.Value.(*bitmapEntry)
		c.ll.Remove(back)
		delete(c.items, ent.key)
		c.usedBytes -= ent.bytes
		if ent.bm != nil {
			ent.bm.ReleasePixels()
		}
	}
}
