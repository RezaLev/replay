import React, { useEffect, useRef } from 'react';

type Props = Omit<React.DialogHTMLAttributes<HTMLDialogElement>, 'onClose' | 'onCancel' | 'open'> & {
  onClose: () => void;
  /** Controlled mode for always-mounted dialogs; defaults to true (modal opens on mount). */
  open?: boolean;
};

/** Native <dialog> shown modally; Esc and backdrop-dismiss both route to onClose. */
export default function UiDialog({ onClose, open = true, children, ...rest }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return <dialog ref={ref} {...rest} onClose={onClose} onCancel={onClose}>{children}</dialog>;
}
