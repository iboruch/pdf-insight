import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { App } from './App';

afterEach(cleanup);

describe('App', () => {
  it('renders the Polish heading', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'PDF Insight' })).toBeDefined();
  });
});
