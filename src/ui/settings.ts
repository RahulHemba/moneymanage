// Backup, restore, export, legacy import, passphrase.
import { localDate } from '../core/dates.ts';
import { exportCsv } from '../core/files.ts';
import { importLegacy, isLegacy } from '../core/legacy.ts';
import { LIMITS } from '../core/limits.ts';
import { formatPaise, parsePaise } from '../core/money.ts';
import type { Op, Settings, State } from '../core/types.ts';
import { defaultKdf } from '../crypto/index.ts';
import { Vault } from '../store/vault.ts';
import { button, card, download, field, h, input, pickFile, toast } from './dom.ts';
import { commit, demo, session, state } from './session.ts';

const settings = (): Settings => state().settings.get('settings') ?? { id: 'settings', expectedIncome: {}, txnsSinceBackup: 0 };
let lastBackupClick = 0;

function cooldown(since: number, ms: number) {
  const left = since + ms - Date.now();
  if (left > 0) throw new Error(`please wait ${Math.ceil(left / 1000)} s`);
}

async function backupNow(passphrase: string, suffix = '') {
  if (passphrase.length < 10) throw new Error('backup passphrase needs 10+ characters');
  const text = await session.vault.backup(passphrase, defaultKdf());
  download(`money-${localDate()}${suffix}.mmbk.txt`, text);
  await session.vault.commit([{ t: 'settings', id: 'settings', v: { ...settings(), lastBackup: Date.now(), txnsSinceBackup: 0 } }], 'backup', false);
}

export function settingsView() {
  const s = settings();
  const backupPass = input({ type: 'password', autocomplete: 'new-password' });
  const restorePass = input({ type: 'password' });
  const restoreOut = h('div', {});
  const current = input({ type: 'password', autocomplete: 'current-password' });
  const next = input({ type: 'password', autocomplete: 'new-password' });
  const expected = input({ inputMode: 'decimal', value: s.expectedIncome[session.month] ? String(s.expectedIncome[session.month]! / 100) : '' });

  const chooseRestore = async () => {
    cooldown(settings().lastRestore ?? 0, LIMITS.restoreCooldownMs);
    const file = await pickFile('.txt,.mmbk', 100 * 1024 * 1024);
    const data: State = await Vault.readBackup(file.text, restorePass.value);
    const confirm = input({ placeholder: 'type REPLACE' });
    const done = async (mode: 'merge' | 'replace') => {
      if (mode === 'replace') {
        if (confirm.value !== 'REPLACE') throw new Error('type REPLACE to overwrite everything');
        await backupNow(restorePass.value, '-before-restore');
      }
      const changed = await session.vault.restore(data, mode);
      await session.vault.commit([{ t: 'settings', id: 'settings', v: { ...settings(), lastRestore: Date.now() } }], 'restore time', false);
      toast(`Restored: ${changed} records changed`);
      session.render();
    };
    restoreOut.replaceChildren(
      h('p', {}, `Backup holds ${data.txn.size} entries, ${data.account.size} accounts, ${data.rule.size} rules. This device has ${state().txn.size} entries.`),
      button('Add what is missing', () => done('merge'), 'primary'),
      field('To overwrite instead', confirm), button('Replace everything', () => done('replace'), 'danger'));
  };

  const legacy = async () => {
    const data = JSON.parse((await pickFile('.json,application/json', LIMITS.fileBytes)).text);
    if (!isLegacy(data)) throw new Error('this is not the old app’s Backup JSON');
    const r = importLegacy(data);
    const ops: Op[] = [...r.ops, { t: 'settings', id: 'settings', v: { ...settings(), expectedIncome: { ...settings().expectedIncome, ...r.income } } }];
    await commit(ops, 'old app import', `${r.count} entries imported`);
    toast(Object.entries(r.totals).map(([m, v]) => `${m}: ${formatPaise(v)}`).join(' · ') + ' spent. Compare with the old app.');
  };

  return [
    card('Back up',
      h('p', { class: 'muted' }, `Last backup: ${s.lastBackup ? new Date(s.lastBackup).toLocaleString('en-IN') : 'never'}. Save the file somewhere off this phone.`),
      field('Backup passphrase', backupPass),
      button('Download encrypted backup', async () => {
        cooldown(lastBackupClick, LIMITS.backupCooldownMs);
        await backupNow(backupPass.value);
        lastBackupClick = Date.now();
        session.render();
      }, 'primary')),
    card('Restore', field('Backup passphrase', restorePass), button('Choose backup file', chooseRestore), restoreOut),
    card('Import / export',
      button('Import old app Backup JSON', legacy),
      button('Export CSV (not encrypted)', () => download(`money-${localDate()}.csv`, exportCsv(state()), 'text/csv'))),
    card(`Expected income for ${session.month}`, field('₹', expected), button('Save', () => {
      const v = parsePaise(expected.value || '0');
      if (v === undefined || v < 0) throw new Error('not a number');
      return commit([{ t: 'settings', id: 'settings', v: { ...settings(), expectedIncome: { ...settings().expectedIncome, [session.month]: v } } }], 'income');
    })),
    card('Passphrase', field('Current', current), field('New', next), button('Change', async () => {
      await session.vault.changePassphrase({ passphrase: current.value }, next.value);
      current.value = next.value = '';
      toast('Passphrase changed. Your recovery key still works.');
    })),
    card('More',
      h('div', { class: 'actions' },
        h('a', { class: 'btn', href: '#manage' }, 'Accounts, budgets & rules'),
        h('a', { class: 'btn', href: '#import' }, 'Import messages & files'),
        button('Print month report', () => { location.hash = 'home'; setTimeout(() => print(), 300); })),
      demo && button('Exit demo & wipe', demo.wipe, 'danger full'))
  ];
}
