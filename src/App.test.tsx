import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from './App';

afterEach(cleanup);

describe('App', () => {
  it('renders the Polish heading', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'PDF Insight' })).toBeDefined();
  });

  it('shows a Polish validation error for a non-PDF file', async () => {
    render(<App />);
    const file = new File(['hello'], 'notatka.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('Wybierz plik'), { target: { files: [file] } });
    expect((await screen.findByRole('alert')).textContent).toBe('Obsługiwane są tylko pliki PDF.');
  });
});
