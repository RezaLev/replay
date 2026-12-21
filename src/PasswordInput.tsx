import React, { useState } from 'react';
import { Icon } from './icons.tsx';

/** Password field with a show/hide toggle. Takes the same props as <input>. */
export default function PasswordInput({ className = 'ui-input', ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  return (
    <span className="ui-pw">
      <input {...props} className={`${className} ui-pw-input`} type={shown ? 'text' : 'password'} />
      <button type="button" className="ui-pw-toggle" onClick={() => setShown((v) => !v)} aria-label={shown ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'} aria-pressed={shown}>
        <Icon name={shown ? 'eye-off' : 'eye'} size={16} />
      </button>
    </span>
  );
}
