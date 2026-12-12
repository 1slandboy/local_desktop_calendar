<script lang="ts">
  import { toasts } from './toast.svelte';
  import Icon from './Icon.svelte';
</script>

<div class="stack" aria-live="polite">
  {#each toasts.items as toast (toast.id)}
    <div class="toast" role="status">
      <span class="mark {toast.tone}">
        <Icon
          name={toast.tone === 'success' ? 'check' : toast.tone === 'error' ? 'alert' : 'info'}
          size={16}
          stroke={2.6}
        />
      </span>
      <span class="message">{toast.message}</span>
    </div>
  {/each}
</div>

<style>
  .stack {
    position: absolute;
    width: max-content;
    max-width: calc(100% - 32px);
    left: 50%;
    bottom: 78px;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: center;
    pointer-events: none;
  }
  .toast {
    max-width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 18px;
    border-radius: 24px;
    background: var(--panel);
    color: var(--fg);
    backdrop-filter: blur(30px);
    -webkit-backdrop-filter: blur(30px);
    border: 1px solid rgba(var(--ink), 0.25);
    font-size: 13.5px;
    font-weight: 500;
    white-space: nowrap;
    animation: toastIn 0.5s cubic-bezier(0.2, 0.9, 0.25, 1) both;
  }
  .mark {
    flex: none;
    display: flex;
  }
  .success {
    color: var(--ok);
  }
  .error {
    color: var(--danger);
  }
  .message {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
