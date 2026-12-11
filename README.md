# Desktop Glass Calendar

A free, open-source (MIT) Windows desktop calendar widget: a translucent glass panel that stays on
your desktop. Everything is local. There are no accounts, no cloud and no telemetry.

Status: under construction (v1). Created by [1slandboy](https://github.com/1slandboy). See [BUILD_V1.md](BUILD_V1.md) for the build plan.

## Development

Requirements: Windows 10/11, Node.js, pnpm, Rust (MSVC toolchain), WebView2.

```
pnpm install
pnpm tauri dev      # run the app
pnpm check          # svelte-check
pnpm lint           # eslint + prettier
pnpm test           # vitest
pnpm test:e2e       # playwright
```

## License

[MIT](LICENSE)
