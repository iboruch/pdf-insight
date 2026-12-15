import { useId, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';

type FileDropzoneProps = {
  onFileSelected: (file: File) => void;
  disabled?: boolean;
  error?: string | null;
};

export function FileDropzone({ onFileSelected, disabled = false, error }: FileDropzoneProps) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const pick = (files: FileList | null) => {
    const file = files?.[0];
    if (file && !disabled) onFileSelected(file);
  };

  // Browsers disagree on whether Enter opens a file input; handling both keys
  // ourselves gives the same behaviour everywhere.
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      inputRef.current?.click();
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    // Without preventDefault the browser refuses the drop and opens the file.
    event.preventDefault();
    if (!disabled) setIsDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    // dragleave also fires when moving over child elements; only reset when
    // the pointer actually leaves the zone.
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    pick(event.dataTransfer.files);
  };

  const className = [
    'dropzone',
    isDragging ? 'dropzone--active' : '',
    disabled ? 'dropzone--disabled' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={className}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      data-testid="dropzone"
    >
      <p className="dropzone__title">Przeciągnij i upuść plik PDF tutaj</p>
      <p className="dropzone__or">lub</p>
      <input
        ref={inputRef}
        id={inputId}
        className="visually-hidden"
        type="file"
        accept="application/pdf,.pdf"
        disabled={disabled}
        aria-describedby={error ? `${hintId} ${errorId}` : hintId}
        aria-invalid={error ? true : undefined}
        onKeyDown={handleKeyDown}
        onChange={(event) => {
          pick(event.target.files);
          // Clear so choosing the same file again (e.g. after an error) still fires change.
          event.target.value = '';
        }}
      />
      <label htmlFor={inputId} className="button" aria-disabled={disabled || undefined}>
        Wybierz plik
      </label>
      <p id={hintId} className="dropzone__hint">
        PDF do 10 MB
      </p>
      {error ? (
        <p id={errorId} role="alert" className="dropzone__error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
