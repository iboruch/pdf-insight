import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FileDropzone } from './FileDropzone';

afterEach(cleanup);

const pdf = () => new File(['%PDF-1.7'], 'umowa.pdf', { type: 'application/pdf' });

describe('FileDropzone', () => {
  it('exposes a labelled file input described by the size hint', () => {
    render(<FileDropzone onFileSelected={() => undefined} />);
    const input = screen.getByLabelText('Wybierz plik');
    expect(input.getAttribute('type')).toBe('file');
    expect(input.getAttribute('accept')).toBe('application/pdf,.pdf');
    const hintId = input.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(hintId)?.textContent).toBe('PDF do 10 MB');
  });

  it('passes a picked file to the callback', () => {
    const onFileSelected = vi.fn();
    render(<FileDropzone onFileSelected={onFileSelected} />);
    const file = pdf();
    fireEvent.change(screen.getByLabelText('Wybierz plik'), { target: { files: [file] } });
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

  it('opens the picker on Enter and Space', () => {
    render(<FileDropzone onFileSelected={() => undefined} />);
    const input = screen.getByLabelText('Wybierz plik');
    const click = vi.spyOn(input, 'click').mockImplementation(() => undefined);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: ' ' });
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('ignores files while disabled', () => {
    const onFileSelected = vi.fn();
    render(<FileDropzone onFileSelected={onFileSelected} disabled />);
    expect((screen.getByLabelText('Wybierz plik') as HTMLInputElement).disabled).toBe(true);
    fireEvent.drop(screen.getByTestId('dropzone'), { dataTransfer: { files: [pdf()] } });
    expect(onFileSelected).not.toHaveBeenCalled();
  });

  it('announces the error in an alert linked to the input', () => {
    render(
      <FileDropzone onFileSelected={() => undefined} error="Obsługiwane są tylko pliki PDF." />,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Obsługiwane są tylko pliki PDF.');
    expect(screen.getByLabelText('Wybierz plik').getAttribute('aria-describedby')).toContain(
      alert.id,
    );
  });
});
