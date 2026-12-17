import { Icon } from './icons.tsx';

export interface ToastMessage {
  id: number;
  text: string;
  tone?: 'ok' | 'error';
}

export default function Toast({ toast }: { toast: ToastMessage | null }) {
  if (!toast) return null;
  return (
    <div className={`toast-pill${toast.tone === 'error' ? ' error' : ''}`} role="status" aria-live="polite">
      <Icon name={toast.tone === 'error' ? 'close' : 'check'} size={15} />
      <span>{toast.text}</span>
    </div>
  );
}
