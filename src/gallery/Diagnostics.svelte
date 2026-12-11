<script lang="ts">
  // Dev-only: shows which engine renders the gallery (Chromium in a browser, WebView2 in Tauri),
  // so the two can be compared. Not part of the app bundle.
  let info = $state('');

  function describe() {
    const engine = navigator.userAgent.match(/(Edg|Chrome)\/([\d.]+)/);
    const inTauri = '__TAURI_INTERNALS__' in window;
    // A declared font loads lazily, only once some text uses it (the Japanese theme loads Noto Serif JP).
    const faces: Record<string, string[]> = {};
    for (const f of document.fonts) {
      (faces[f.family.replace(/["']/g, '')] ??= []).push(f.status);
    }
    const fonts = Object.entries(faces)
      .map(
        ([family, status]) =>
          `${family} ${status.includes('loaded') ? 'loaded' : status.includes('error') ? 'ERROR' : 'not used yet'}`,
      )
      .join(', ');
    const blur = CSS.supports('backdrop-filter', 'blur(1px)') ? 'yes' : 'NO';
    info =
      `${inTauri ? 'Tauri WebView2' : 'browser'} · ${engine ? `${engine[2]}` : 'unknown engine'} · ` +
      `DPR ${window.devicePixelRatio} · ${window.innerWidth}×${window.innerHeight} · ` +
      `fonts: ${fonts} · backdrop-filter: ${blur}`;
  }

  $effect(() => {
    describe();
    document.fonts.addEventListener('loadingdone', describe);
    window.addEventListener('resize', describe);
    return () => {
      document.fonts.removeEventListener('loadingdone', describe);
      window.removeEventListener('resize', describe);
    };
  });
</script>

<span class="diag" data-testid="diagnostics">{info}</span>

<style>
  .diag {
    font-size: 12px;
    opacity: 0.8;
  }
</style>
