import { X } from 'lucide-react';
import { dismissNotice } from '../../store/actions';
import { useApp } from '../../store/store';

/** Short messages about things that did not go as asked. Errors stay longer than notes. */
export function Toasts() {
  const notices = useApp((s) => s.notices);
  if (notices.length === 0) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {notices.map((notice) => (
        <div key={notice.id} className="toast" data-kind={notice.kind}>
          <span className="flex-1">{notice.text}</span>
          <button type="button" className="icon-btn !h-6 !w-6 shrink-0" aria-label="Dismiss" onClick={() => dismissNotice(notice.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
