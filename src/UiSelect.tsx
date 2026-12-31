import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from './icons.tsx';
import { focusPressed, useFloating } from './useFloating.ts';

export interface SelectOption {
  value: string;
  label: string;
}

interface UiSelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  /** Visible label: renders the whole field. Without it, pass aria-label. */
  label?: string;
  'aria-label'?: string;
  /** Shown while no option has the current value. */
  placeholder?: string;
  /** Extra line under the field. */
  hint?: ReactNode;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  /** Class of the field around it, for forms with their own label style. */
  fieldClassName?: string;
}

const TYPEAHEAD_MS = 700;

/** Select with our own list (ARIA select-only combobox): focus stays on the button, the list is steered from there. */
export default function UiSelect({ value, options, onChange, label, 'aria-label': ariaLabel, placeholder = 'Pilih', hint, disabled, autoFocus, className = '', fieldClassName = 'ui-field' }: UiSelectProps) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const selected = options.findIndex((o) => o.value === value);
  const shown = open && !disabled && options.length > 0;
  const close = () => setOpen(false);
  useFloating(shown, button, list, close, 280);

  useEffect(() => {
    if (shown) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [shown, active]);

  function show(index = Math.max(0, selected)) {
    setActive(index);
    setOpen(true);
  }

  function choose(index: number) {
    close();
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Tab') return close();
    if (e.ctrlKey || e.metaKey) return;
    const last = options.length - 1;
    const now = Date.now();
    const typing = typed.current.text !== '' && now - typed.current.at < TYPEAHEAD_MS;
    if (e.key === 'Escape') {
      if (!shown) return;
      e.preventDefault(); // closes the list, not the dialog
      return close();
    }
    if (e.key === 'Enter' || (e.key === ' ' && !typing)) {
      e.preventDefault();
      return shown ? choose(active) : show();
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'Home') return show(0);
      if (e.key === 'End') return show(last);
      if (!shown) return show();
      return setActive((i) => Math.max(0, Math.min(last, i + (e.key === 'ArrowDown' ? 1 : -1))));
    }
    if (e.key.length !== 1 || e.altKey) return;
    // Typing jumps to the option that starts with it; the same letter again goes to the next one.
    e.preventDefault();
    const key = e.key.toLowerCase();
    const text = typing && typed.current.text !== key ? typed.current.text + key : key;
    typed.current = { text, at: now };
    const from = (shown ? active : Math.max(0, selected)) + (text.length === 1 ? 1 : 0);
    const hit = options.map((_, i) => (from + i) % options.length).find((i) => options[i].label.toLowerCase().startsWith(text));
    if (hit !== undefined) show(hit);
  }

  const control = (
    <>
      <button
        ref={button}
        type="button"
        role="combobox"
        className={`ui-input ui-select${selected < 0 ? ' is-empty' : ''}${className ? ` ${className}` : ''}`}
        aria-haspopup="listbox"
        aria-expanded={shown}
        aria-controls={shown ? `${id}-list` : undefined}
        aria-activedescendant={shown ? `${id}-${active}` : undefined}
        aria-labelledby={label ? `${id}-label` : undefined}
        aria-label={label ? undefined : ariaLabel}
        aria-describedby={hint ? `${id}-hint` : undefined}
        disabled={disabled}
        autoFocus={autoFocus}
        onMouseDown={focusPressed}
        onClick={(e) => { e.currentTarget.focus(); if (shown) close(); else show(); }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => e.key === ' ' && e.preventDefault()}
        onBlur={close}
      >
        <span>{options[selected]?.label ?? placeholder}</span>
        <Icon name="chevron" size={14} />
      </button>
      {shown && (
        <ul ref={list} id={`${id}-list`} role="listbox" popover="manual" className="ui-pop ui-options" aria-labelledby={label ? `${id}-label` : undefined} aria-label={label ? undefined : ariaLabel} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
          {options.map((o, i) => (
            <li key={o.value} id={`${id}-${i}`} role="option" aria-selected={i === selected} className={i === active ? 'is-active' : undefined} onPointerMove={() => i !== active && setActive(i)} onClick={() => choose(i)}>
              <span>{o.label}</span>
              {i === selected && <Icon name="check" size={15} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
  if (!label) return control;
  return (
    <div className={fieldClassName}>
      <span id={`${id}-label`} onClick={() => button.current?.focus()}>{label}</span>
      {control}
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  );
}
