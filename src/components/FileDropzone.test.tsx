import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FileDropzone } from './FileDropzone';

afterEach(cleanup);

const pdf = () => new File(['%PDF-1.7'], 'umowa.pdf', { type: 'application/pdf' });
const button = () => screen.getByRole('button', { name: 'Wybierz plik' });
const input = () => screen.getByTestId('file-input') as HTMLInputElement;

describe('FileDropzone', () => {
  it('offers a PDF-only picker button described by the size hint', () => {
    render(<FileDropzone onFileSelected={() => undefined} />);
    expect(input().getAttribute('type')).toBe('file');
    expect(input().getAttribute('accept')).toBe('application/pdf,.pdf');
    const hintId = button().getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(hintId)?.textContent).toBe('PDF do 10 MB');
  });

  it('passes a picked file to the callback', () => {
    const onFileSelected = vi.fn();
    render(<FileDropzone onFileSelected={onFileSelected} />);
    const file = pdf();
    fireEvent.change(input(), { target: { files: [file] } });
    expect(onFileSelected).toHaveBeenCalledWith(file);
  });

  it('accepts a dropped file and highlights the zone while dragging', () => {
    const onFileSelected = vi.fn();
    render(<FileDropzone onFileSelected={onFileSelected} />);
    const zone = screen.getByTestId('dropzone');
    fireEvent.dragOver(zone, { dataTransfer: { files: [] } });
    expect(zone.className).toContain('dropzone--active');
    const file = pdf();
    fireEvent.drop(zone, { dataTransfer: { files: [file] } });
    expect(onFileSelected).toHaveBeenCalledWith(file);
    expect(zone.className).not.toContain('dropzone--active');
  });

  it('opens the file dialog exactly once per activation', () => {
    render(<FileDropzone onFileSelected={() => undefined} />);
    const click = vi.spyOn(input(), 'click').mockImplementation(() => undefined);
    // Keyboard Enter/Space on a native button is delivered as this single click.
    fireEvent.click(button());
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('stays focusable but ignores files while disabled', () => {
    const onFileSelected = vi.fn();
    render(<FileDropzone onFileSelected={onFileSelected} disabled />);
    button().focus();
    expect(document.activeElement).toBe(button());
    expect(button().getAttribute('aria-disabled')).toBe('true');

    const click = vi.spyOn(input(), 'click').mockImplementation(() => undefined);
    fireEvent.click(button());
    expect(click).not.toHaveBeenCalled();
    fireEvent.drop(screen.getByTestId('dropzone'), { dataTransfer: { files: [pdf()] } });
    fireEvent.change(input(), { target: { files: [pdf()] } });
    expect(onFileSelected).not.toHaveBeenCalled();
  });

  it('announces the error in an alert linked to the button', () => {
    render(
      <FileDropzone onFileSelected={() => undefined} error="Obsługiwane są tylko pliki PDF." />,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Obsługiwane są tylko pliki PDF.');
    expect(button().getAttribute('aria-describedby')).toContain(alert.id);
  });
});
