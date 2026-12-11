import { mount } from 'svelte';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import App from './App.svelte';

// The component gallery is a dev tool: open /#gallery with `pnpm dev`. It is not part of the app bundle.
async function start() {
  const target = document.getElementById('app')!;
  if (import.meta.env.DEV && location.hash === '#gallery') {
    const { default: Gallery } = await import('./gallery/Gallery.svelte');
    return mount(Gallery, { target });
  }
  return mount(App, { target });
}

export default start();
