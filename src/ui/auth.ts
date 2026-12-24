import { Vault } from '../store/vault.ts';
import { button, card, field, h, input, toast } from './dom.ts';
import { dbName, session } from './session.ts';

export async function authView(root: HTMLElement, enter: () => void) {
  const open = (vault: Vault) => {
    session.vault = vault;
    void navigator.storage?.persist?.();
    enter();
  };
  const pass = input({ type: 'password', autocomplete: 'current-password' });

  if (!(await Vault.exists(dbName))) {
    const again = input({ type: 'password', autocomplete: 'new-password' });
    root.replaceChildren(card('Set up Money manage',
      h('p', {}, 'Your data is encrypted on this device. Choose a long passphrase (10+ characters). It cannot be reset.'),
      field('Passphrase', pass), field('Repeat passphrase', again),
      button('Create', async () => {
        if (pass.value !== again.value) throw new Error('passphrases do not match');
        toast('Deriving key…');
        const { vault, recovery } = await Vault.create(pass.value, dbName);
        const check = input({ placeholder: 'Last 4 characters of the key' });
        root.replaceChildren(card('Recovery key',
          h('p', {}, 'Write this down and keep it offline. It is shown only once, and it is the only way in if you forget the passphrase.'),
          h('p', { class: 'recovery' }, recovery),
          field('Confirm you saved it', check),
          button('Continue', () => {
            if (check.value.trim().toUpperCase() !== recovery.slice(-4)) throw new Error('that does not match the end of the key');
            open(vault);
          }, 'primary')));
      }, 'primary')));
    return;
  }

  const unlock = async () => {
    toast('Unlocking…');
    open(await Vault.unlock({ passphrase: pass.value }, dbName));
  };
  const key = input({ placeholder: 'XXXX-XXXX-…' });
  const next = input({ type: 'password', autocomplete: 'new-password' });
  root.replaceChildren(
    h('form', { onsubmit: (e: Event) => { e.preventDefault(); unlock().catch((x) => toast(x.message)); } },
      card('Money manage is locked', field('Passphrase', pass), h('button', { type: 'submit', class: 'primary' }, 'Unlock'))),
    h('details', { class: 'card' }, h('summary', {}, 'Forgot passphrase'),
      field('Recovery key', key), field('New passphrase', next),
      button('Recover', async () => {
        const vault = await Vault.unlock({ recovery: key.value }, dbName);
        await vault.changePassphrase({ recovery: key.value }, next.value);
        open(vault);
      })));
  pass.focus();
}
