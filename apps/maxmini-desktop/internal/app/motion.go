package app

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// Isomorphic second-order spring physics ladder matching iOS MotionTokens.
// Uses mygo's native paint-only AnimatePose / AnimateTo / AnimateColor / ElementTransition
// channels with zero idle timers and 0.0% CPU when settled.
var (
	MotionMicroSpring   = ui.Animation{Spring: ui.SpringOptions{Duration: 200 * time.Millisecond, Bounce: 0.10}}
	MotionSnappySpring  = ui.Animation{Spring: ui.SpringOptions{Duration: 280 * time.Millisecond, Bounce: 0.16}}
	MotionTactileSpring = ui.Animation{Spring: ui.SpringOptions{Duration: 320 * time.Millisecond, Bounce: 0.20}}
	MotionMorphSpring   = ui.Animation{Spring: ui.SpringOptions{Duration: 400 * time.Millisecond, Bounce: 0.10}}
	MotionSettleSpring  = ui.Animation{Spring: ui.SpringOptions{Duration: 460 * time.Millisecond, Bounce: 0.06}}
	MotionColorFade     = ui.Animation{Duration: 160 * time.Millisecond, Ease: ui.EaseOut}
	MotionExitFast      = ui.Animation{Duration: 170 * time.Millisecond, Ease: ui.EaseOut}
)

type navActivePillMatch struct{}

func applyTactileButtonPose(el ui.Element, disabled bool, pressScale float32) {
	if disabled {
		return
	}
	scale := float32(1.0)
	y := float32(0.0)
	if el.Pressed() {
		scale = pressScale
		y = 0.5
	}
	el.AnimatePose(ui.Pose{Y: y, Scale: scale}, MotionMicroSpring)
}
