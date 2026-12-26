package main

import _ "embed"

//go:embed resources/avatar-128.png
var embeddedAvatarPNG []byte

//go:embed resources/tray@2x.png
var embeddedTrayPNG []byte

//go:embed resources/sunny-nav-dark-active.png
var embeddedSunnyNavDarkActivePNG []byte

//go:embed resources/sunny-nav-dark-inactive.png
var embeddedSunnyNavDarkInactivePNG []byte

//go:embed resources/sunny-nav-light-active.png
var embeddedSunnyNavLightActivePNG []byte

//go:embed resources/sunny-nav-light-inactive.png
var embeddedSunnyNavLightInactivePNG []byte
