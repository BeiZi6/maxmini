package qr

import (
	"errors"
	"image"
	"image/color"
)

type Matrix struct {
	Size    int
	Modules []bool
}

func (m *Matrix) At(x, y int) bool {
	if x < 0 || y < 0 || x >= m.Size || y >= m.Size {
		return false
	}
	return m.Modules[y*m.Size+x]
}

func (m *Matrix) RenderImage(scale, quiet int, dark, light color.RGBA) *image.RGBA {
	if scale <= 0 {
		scale = 4
	}
	if quiet < 2 {
		quiet = 4
	}
	dim := (m.Size + 2*quiet) * scale
	img := image.NewRGBA(image.Rect(0, 0, dim, dim))
	for y := 0; y < dim; y++ {
		for x := 0; x < dim; x++ {
			img.SetRGBA(x, y, light)
		}
	}
	for my := 0; my < m.Size; my++ {
		for mx := 0; mx < m.Size; mx++ {
			if !m.At(mx, my) {
				continue
			}
			x0 := (mx + quiet) * scale
			y0 := (my + quiet) * scale
			for dy := 0; dy < scale; dy++ {
				for dx := 0; dx < scale; dx++ {
					img.SetRGBA(x0+dx, y0+dy, dark)
				}
			}
		}
	}
	return img
}

type versionSpec struct {
	version       int
	totalCodeword int
	ecPerBlock    int
	g1Blocks      int
	g1Data        int
	g2Blocks      int
	g2Data        int
	align         []int
}

var specsM = []versionSpec{
	{1, 26, 10, 1, 16, 0, 0, nil},
	{2, 44, 16, 1, 28, 0, 0, []int{6, 18}},
	{3, 70, 26, 1, 44, 0, 0, []int{6, 22}},
	{4, 100, 18, 2, 32, 0, 0, []int{6, 26}},
	{5, 134, 24, 2, 43, 0, 0, []int{6, 30}},
	{6, 172, 16, 4, 27, 0, 0, []int{6, 34}},
	{7, 196, 18, 4, 31, 0, 0, []int{6, 22, 38}},
	{8, 242, 22, 2, 38, 2, 39, []int{6, 24, 42}},
	{9, 292, 22, 3, 36, 2, 37, []int{6, 26, 46}},
	{10, 346, 26, 4, 43, 1, 44, []int{6, 28, 50}},
}

func Encode(text string) (*Matrix, error) {
	data := []byte(text)
	if len(data) == 0 {
		return nil, errors.New("qr: empty payload")
	}
	var spec *versionSpec
	for i := range specsM {
		s := &specsM[i]
		capBytes := s.g1Blocks*s.g1Data + s.g2Blocks*s.g2Data
		headerBits := 4 + 8
		if s.version >= 10 {
			headerBits = 4 + 16
		}
		availBytes := (capBytes*8 - headerBits) / 8
		if len(data) <= availBytes {
			spec = s
			break
		}
	}
	if spec == nil {
		return nil, errors.New("qr: payload exceeds version 10 level-M capacity")
	}

	totalDataBytes := spec.g1Blocks*spec.g1Data + spec.g2Blocks*spec.g2Data
	bits := make([]byte, 0, totalDataBytes*8)
	appendBits := func(val, n int) {
		for i := n - 1; i >= 0; i-- {
			bits = append(bits, byte((val>>i)&1))
		}
	}
	appendBits(0b0100, 4)
	if spec.version >= 10 {
		appendBits(len(data), 16)
	} else {
		appendBits(len(data), 8)
	}
	for _, b := range data {
		appendBits(int(b), 8)
	}
	for i := 0; i < 4 && len(bits) < totalDataBytes*8; i++ {
		bits = append(bits, 0)
	}
	for len(bits)%8 != 0 {
		bits = append(bits, 0)
	}
	dataCW := make([]byte, 0, totalDataBytes)
	for i := 0; i < len(bits); i += 8 {
		var v byte
		for j := 0; j < 8; j++ {
			v = (v << 1) | bits[i+j]
		}
		dataCW = append(dataCW, v)
	}
	padBytes := []byte{0xEC, 0x11}
	for p := 0; len(dataCW) < totalDataBytes; p++ {
		dataCW = append(dataCW, padBytes[p%2])
	}

	var dataBlocks [][]byte
	var ecBlocks [][]byte
	pos := 0
	for b := 0; b < spec.g1Blocks; b++ {
		blk := dataCW[pos : pos+spec.g1Data]
		pos += spec.g1Data
		dataBlocks = append(dataBlocks, blk)
		ecBlocks = append(ecBlocks, rsEncode(blk, spec.ecPerBlock))
	}
	for b := 0; b < spec.g2Blocks; b++ {
		blk := dataCW[pos : pos+spec.g2Data]
		pos += spec.g2Data
		dataBlocks = append(dataBlocks, blk)
		ecBlocks = append(ecBlocks, rsEncode(blk, spec.ecPerBlock))
	}

	codewords := make([]byte, 0, spec.totalCodeword)
	maxData := spec.g1Data
	if spec.g2Data > maxData {
		maxData = spec.g2Data
	}
	for i := 0; i < maxData; i++ {
		for _, blk := range dataBlocks {
			if i < len(blk) {
				codewords = append(codewords, blk[i])
			}
		}
	}
	for i := 0; i < spec.ecPerBlock; i++ {
		for _, ec := range ecBlocks {
			codewords = append(codewords, ec[i])
		}
	}

	size := spec.version*4 + 17
	mods := make([]bool, size*size)
	isFunc := make([]bool, size*size)
	set := func(x, y int, dark, fn bool) {
		if x >= 0 && y >= 0 && x < size && y < size {
			mods[y*size+x] = dark
			if fn {
				isFunc[y*size+x] = true
			}
		}
	}

	drawFinder := func(cx, cy int) {
		for dy := -4; dy <= 4; dy++ {
			for dx := -4; dx <= 4; dx++ {
				x, y := cx+dx, cy+dy
				if x < 0 || y < 0 || x >= size || y >= size {
					continue
				}
				adx, ady := dx, dy
				if adx < 0 {
					adx = -adx
				}
				if ady < 0 {
					ady = -ady
				}
				dist := adx
				if ady > dist {
					dist = ady
				}
				dark := dist != 2 && dist != 4
				set(x, y, dark, true)
			}
		}
	}
	drawFinder(3, 3)
	drawFinder(size-4, 3)
	drawFinder(3, size-4)

	for i := 8; i < size-8; i++ {
		set(i, 6, i%2 == 0, true)
		set(6, i, i%2 == 0, true)
	}

	for _, ay := range spec.align {
		for _, ax := range spec.align {
			if isFunc[ay*size+ax] {
				continue
			}
			for dy := -2; dy <= 2; dy++ {
				for dx := -2; dx <= 2; dx++ {
					adx, ady := dx, dy
					if adx < 0 {
						adx = -adx
					}
					if ady < 0 {
						ady = -ady
					}
					dist := adx
					if ady > dist {
						dist = ady
					}
					set(ax+dx, ay+dy, dist != 1, true)
				}
			}
		}
	}

	set(8, size-8, true, true)
	for i := 0; i < 9; i++ {
		if i != 6 {
			isFunc[8*size+i] = true
			isFunc[i*size+8] = true
		}
	}
	for i := 0; i < 8; i++ {
		isFunc[8*size+(size-1-i)] = true
		isFunc[(size-1-i)*size+8] = true
	}

	if spec.version >= 7 {
		vbits := versionInfoBits(spec.version)
		for i := 0; i < 18; i++ {
			dark := ((vbits >> i) & 1) != 0
			a := size - 11 + i%3
			b := i / 3
			set(a, b, dark, true)
			set(b, a, dark, true)
		}
	}

	bitIdx := 0
	totalBits := len(codewords) * 8
	upward := true
	for right := size - 1; right >= 1; right -= 2 {
		if right == 6 {
			right = 5
		}
		for vert := 0; vert < size; vert++ {
			y := vert
			if upward {
				y = size - 1 - vert
			}
			for j := 0; j < 2; j++ {
				x := right - j
				if isFunc[y*size+x] {
					continue
				}
				dark := false
				if bitIdx < totalBits {
					dark = ((codewords[bitIdx/8] >> (7 - bitIdx%8)) & 1) != 0
					bitIdx++
				}
				if (x+y)%2 == 0 {
					dark = !dark
				}
				mods[y*size+x] = dark
			}
		}
		upward = !upward
	}

	const fmtBitsM0 = 0x5412
	for i := 0; i <= 5; i++ {
		set(8, i, ((fmtBitsM0>>i)&1) != 0, true)
	}
	set(8, 7, ((fmtBitsM0>>6)&1) != 0, true)
	set(8, 8, ((fmtBitsM0>>7)&1) != 0, true)
	set(7, 8, ((fmtBitsM0>>8)&1) != 0, true)
	for i := 9; i < 15; i++ {
		set(14-i, 8, ((fmtBitsM0>>i)&1) != 0, true)
	}
	for i := 0; i < 8; i++ {
		set(size-1-i, 8, ((fmtBitsM0>>i)&1) != 0, true)
	}
	for i := 8; i < 15; i++ {
		set(8, size-15+i, ((fmtBitsM0>>i)&1) != 0, true)
	}

	return &Matrix{Size: size, Modules: mods}, nil
}

func versionInfoBits(v int) int {
	rem := v
	for i := 0; i < 12; i++ {
		rem = (rem << 1) ^ ((rem >> 11) * 0x1F25)
	}
	return (v << 12) | rem
}

func gfMul(x, y byte) byte {
	var z byte
	for i := 7; i >= 0; i-- {
		if z&0x80 != 0 {
			z = (z << 1) ^ 0x1D
		} else {
			z <<= 1
		}
		if (y>>i)&1 != 0 {
			z ^= x
		}
	}
	return z
}

func rsEncode(data []byte, degree int) []byte {
	gen := make([]byte, degree)
	gen[degree-1] = 1
	var root byte = 1
	for i := 0; i < degree; i++ {
		for j := 0; j < degree; j++ {
			gen[j] = gfMul(gen[j], root)
			if j+1 < degree {
				gen[j] ^= gen[j+1]
			}
		}
		root = gfMul(root, 0x02)
	}
	res := make([]byte, degree)
	for _, b := range data {
		factor := b ^ res[0]
		copy(res, res[1:])
		res[degree-1] = 0
		for i := 0; i < degree; i++ {
			res[i] ^= gfMul(gen[i], factor)
		}
	}
	return res
}
