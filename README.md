# Desktop Glass Calendar

A free, open-source (MIT) Windows desktop calendar widget: a translucent glass panel that stays on
your desktop. Everything is local. There are no accounts, no cloud and no telemetry.

Status: under construction (v1). Created by [1slandboy](https://github.com/1slandboy). See [BUILD_V1.md](BUILD_V1.md) for the build plan.

## Development

Requirements: Windows 11 (the supported target), Node.js, pnpm, Rust (MSVC toolchain), WebView2.

```
pnpm install
pnpm tauri dev      # run the app
pnpm check          # svelte-check
pnpm lint           # eslint + prettier
pnpm test           # vitest
pnpm test:e2e       # playwright
```

## Windows versions

v1 officially targets **Windows 11**. On Windows 10 the app should still run, with square window corners and an
opaque (non-blurred) theme tint instead of the glass effect, but that path is **unverified**: it has not been tested
on a real Windows 10 machine.

## License

[MIT](LICENSE)
