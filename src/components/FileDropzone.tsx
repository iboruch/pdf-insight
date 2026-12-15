import { forwardRef, useId, useImperativeHandle, useRef, useState, type DragEvent } from 'react';

type FileDropzoneProps = {
  onFileSelected: (file: File) => void;
  disabled?: boolean;
  error?: string | null;
};

export type FileDropzoneHandle = {
  /** Opens the system file dialog (ignored while disabled). */
  open: () => void;
  focus: () => void;
};

export const FileDropzone = forwardRef<FileDropzoneHandle, FileDropzoneProps>(function FileDropzone(
  { onFileSelected, disabled = false, error },
  ref,
) {
  const hintId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const open = () => {
    if (!disabled) inputRef.current?.click();
  };

  useImperativeHandle(ref, () => ({ open, focus: () => buttonRef.current?.focus() }));

  const pick = (files: FileList | null) => {
    const file = files?.[0];
    if (file && !disabled) onFileSelected(file);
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
      {/* A native button gets Enter/Space activation from the browser exactly once,
            and aria-disabled (not disabled) keeps it focusable while a file is processed,
            so keyboard users do not lose their place. */}
      <button
        ref={buttonRef}
        type="button"
        className="button"
        aria-disabled={disabled || undefined}
        aria-describedby={error ? `${hintId} ${errorId}` : hintId}
        onClick={open}
      >
        Wybierz plik
      </button>
      {/* The real input is out of the tab order; the button above stands in for it. */}
      <input
        ref={inputRef}
        className="visually-hidden"
        type="file"
        accept="application/pdf,.pdf"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="file-input"
        onChange={(event) => {
          pick(event.target.files);
          // Clear so choosing the same file again (e.g. after an error) still fires change.
          event.target.value = '';
        }}
      />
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
});
