module github.com/BeiZi6/maxmini/apps/maxmini-desktop

go 1.27.3

require (
	github.com/BeiZi6/maxmini/services/maxmini-screen v0.0.0-00010101000000-000000000000
	github.com/egoist/mygo v0.7.4
	golang.org/x/sys v0.48.0
)

require (
	github.com/ebitengine/purego v0.11.1 // indirect
	github.com/go-text/typesetting v0.3.5 // indirect
	golang.org/x/image v0.46.0 // indirect
	golang.org/x/net v0.59.0 // indirect
	golang.org/x/text v0.43.0 // indirect
)

tool github.com/egoist/mygo/cmd/mygo

replace github.com/egoist/mygo => ./third_party/mygo

replace github.com/BeiZi6/maxmini/services/maxmini-screen => ../../services/maxmini-screen
