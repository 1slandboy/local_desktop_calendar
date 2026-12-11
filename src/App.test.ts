import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import App from './App.svelte';

describe('App placeholder', () => {
  it('renders the step-0 panel', () => {
    render(App);
    expect(screen.getByText('Desktop Glass Calendar')).toBeTruthy();
  });
});
