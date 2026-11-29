import assert from "node:assert/strict";
import { test } from "node:test";
import { isolatedBackupRedirectFunction } from "./isolated-backups.ts";

test("isolated backup redirect: the saver sees the private Backup.path, the user's settings stay as they were", () => {
  const settings = { Backup: { path: "/icloud/plasticity", maxRecentVersions: 1 }, Unit: { length: "millimeter" } };
  const editor = { settings, saver: { settings } as { settings: typeof settings } };
  const fn = new Function(`return (${isolatedBackupRedirectFunction("/private/backups")})`)() as (this: unknown) => { saverBackupPath: string; userBackupPath: string };
  const result = fn.call(editor);
  assert.deepEqual(result, { saverBackupPath: "/private/backups", userBackupPath: "/icloud/plasticity" });
  assert.equal(editor.saver.settings.Backup.maxRecentVersions, 1);
  assert.equal(editor.saver.settings.Unit.length, "millimeter");
  assert.equal(settings.Backup.path, "/icloud/plasticity");
  // A reassignment (settings reloaded) stays behind the private view.
  editor.saver.settings = { Backup: { path: "/icloud/other", maxRecentVersions: 2 }, Unit: { length: "inch" } };
  assert.equal(editor.saver.settings.Backup.path, "/private/backups");
  assert.equal(editor.saver.settings.Backup.maxRecentVersions, 2);
  assert.throws(() => fn.call({ settings }), /saver/);
});
