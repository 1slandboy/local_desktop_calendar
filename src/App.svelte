<script lang="ts">
  import ThemeRoot from './lib/ui/ThemeRoot.svelte';
</script>

<!-- Temporary step-0/1 placeholder panel. Replaced by the real widget in step 2. -->
<ThemeRoot theme="glass">
  <div class="root">
    <div class="panel">
      <h1>Desktop Glass Calendar</h1>
      <p>Step 0 placeholder window</p>
    </div>
  </div>
</ThemeRoot>

<style>
  .root {
    display: grid;
    place-items: center;
    height: 100%;
    background: linear-gradient(135deg, #3a4fa8, #7a4dff);
  }
  .panel {
    padding: 28px 40px;
    border-radius: 30px;
    background: var(--glass);
    border: 1px solid rgba(var(--ink), 0.28);
    text-align: center;
  }
  h1 {
    margin: 0 0 6px;
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.6px;
  }
  p {
    margin: 0;
    font-size: 13px;
    color: rgba(var(--ink), 0.8);
  }
</style>
