# services/maxmini-screen

Modular, embeddable Go remote-desktop service for Maxmini (Windows 11 primary target, cross-platform buildable on macOS/Linux).

## Embedding in `mygo` Desktop App

All core functionality lives under `pkg/*` with zero external runtime dependencies:

```go
srv := screenserver.New(screenserver.Config{
    ListenAddr: "127.0.0.1:18789",
    AuthToken:  localToken,
})
// Option A: Mount directly onto an existing HTTP mux (in-process embedding)
srv.Mount(mux)
// Option B: Start standalone listener
addr, err := srv.Start(ctx)
```

## CLI Subcommands

- `maxmini-screen --listen 127.0.0.1:18789` (or `maxmini-screen serve ...`)
- `maxmini-screen probe`
- `maxmini-screen service status`
- `maxmini-screen service install` (requires elevated Windows Administrator token)
- `maxmini-screen service uninstall` (requires elevated Windows Administrator token)
