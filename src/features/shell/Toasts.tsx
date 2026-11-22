import { dismissNotice } from '../../store/actions';
import { useApp } from '../../store/store';
import { Toasts as ToastList } from '../../ui/Toasts';

export function Toasts() {
  const notices = useApp((s) => s.notices);
  return <ToastList notices={notices} onDismiss={dismissNotice} />;
}
