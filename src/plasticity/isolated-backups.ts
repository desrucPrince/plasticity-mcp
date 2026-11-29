/**
 * Isolated Plasticity instances share the user's ~/.plasticity settings, so their rotating document backups
 * (<doc>_autosave, _prevN, _hourN, _dayN, _weekN) land in the user's Backup.path, which is often an iCloud folder.
 * This renderer function (called with `this` = Plasticity's editor) gives only the document saver a view of the
 * settings whose Backup.path is a private directory. editor.settings itself is not changed, so nothing new can be
 * written back to the user's settings file. A later reassignment of saver.settings is kept behind the same view.
 */
export function isolatedBackupRedirectFunction(directory: string): string {
  return `function () {
    const directory = ${JSON.stringify(directory)};
    const saver = this.saver;
    if (!saver || !this.settings || !this.settings.Backup) throw new Error('Plasticity document saver or Backup settings not found');
    let base = saver.settings || this.settings;
    const view = () => new Proxy(base, { get(target, key) { return key === 'Backup' ? Object.assign({}, target.Backup, { path: directory }) : target[key]; } });
    Object.defineProperty(saver, 'settings', { configurable: true, enumerable: true, get() { return view(); }, set(value) { base = value; } });
    return { saverBackupPath: saver.settings.Backup.path, userBackupPath: this.settings.Backup.path };
  }`;
}
