package main

import _ "embed"

//go:embed resources/avatar-128.png
var embeddedAvatarPNG []byte

//go:embed resources/tray@2x.png
var embeddedTrayPNG []byte
