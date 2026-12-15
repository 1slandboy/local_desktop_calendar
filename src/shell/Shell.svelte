<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { calendar, startCalendar } from '../calendar/state.svelte';
  import { api, type ShellInfo } from '../lib/api';
  import { listenForNoteFlush } from '../lib/note/session';
  import ThemeRoot from '../lib/ui/ThemeRoot.svelte';
  import Pill from './Pill.svelte';
  import Widget from './Widget.svelte';

  let info = $state<ShellInfo>({
    state: 'widget',
    glass: 'off',
    glassDetail: '',
    cornerRadius: 8,
    theme: 'glass',
  });

  // Nothing is drawn until the core has said what to draw: a guessed view could be seen for a frame.
  let ready = $state(false);

  /** A hidden window keeps the view it had: the picture it last drew is what would be shown first next time. */
  function apply(next: ShellInfo) {
    info = next.state === 'hidden' && ready ? { ...next, state: info.state } : next;
    calendar.theme = next.theme;
    ready = true;
  }

  // Events, settings and today's date live as long as the page, also while the pill shows.
  $effect(() => untrack(startCalendar));

  // The core asks for the note to be saved at shutdown, sign-out and Quit; answered here, not in the Tasks column,
  // because the page must answer also while it shows the pill.
  $effect(() => {
    let stop: (() => void) | undefined;
    let closed = false;
    listenForNoteFlush().then((unlisten) => {
      if (closed) unlisten();
      else stop = unlisten;
    });
    return () => {
      closed = true;
      stop?.();
    };
  });

  // The Rust core owns the window state; the page only draws it.
  $effect(() => {
    let stop: (() => void) | undefined;
    let closed = false;
    api.shellState().then((i) => {
      if (!closed && !ready) apply(i);
    });
    api
      .onShellChanged(async (i) => {
        apply(i);
        const id = i.transition;
        if (id) {
          // The window is invisible while it changes size: report once this view has really been painted
          // (two frames after the DOM changed), and the core fades the window back in.
          await tick();
          requestAnimationFrame(() => requestAnimationFrame(() => void api.transitionReady(id)));
        }
      })
      .then((unlisten) => {
        if (closed) unlisten();
        else stop = unlisten;
      });
    return () => {
      closed = true;
      stop?.();
    };
  });
</script>

<ThemeRoot
  theme={info.theme}
  accent={calendar.accent}
  glass={info.glass}
  radius={info.cornerRadius}
  toasts={info.state !== 'pill'}
>
  {#if !ready}
    <!-- waiting for the core -->
  {:else if info.state === 'pill'}
    <Pill />
  {:else}
    <Widget build={info.build} />
  {/if}
</ThemeRoot>
