/** Pergunta de confirmação num <dialog>. */
import { t } from '../i18n';
import { byId } from './dom';

export function confirmDialog(title: string, body: string, okLabel: string): Promise<boolean> {
  const dialog = byId<HTMLDialogElement>('dlg-confirm');
  byId('confirm-title').textContent = title;
  byId('confirm-body').textContent = body;
  byId('confirm-ok').textContent = okLabel;
  byId('confirm-cancel').textContent = t('action.cancel');
  return new Promise((resolve) => {
    const onClose = () => {
      dialog.removeEventListener('close', onClose);
      resolve(dialog.returnValue === 'ok');
    };
    dialog.addEventListener('close', onClose);
    dialog.returnValue = 'cancel';
    dialog.showModal();
  });
}
