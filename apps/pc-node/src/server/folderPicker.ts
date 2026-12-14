import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface FolderPickOptions {
  title?: string;
  initialPath?: string;
}

export interface FolderPickResult {
  cancelled: boolean;
  path?: string;
}

export type NativeFolderPicker = (
  options?: FolderPickOptions,
) => Promise<FolderPickResult>;

function sanitizeDialogTitle(raw?: string): string {
  return (raw ?? 'Chọn thư mục cho InkDrop')
    .replace(/['"`$\r\n]/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Opens the native OS Folder Browser dialog (Windows STA WinForms dialog with topmost owner
 * so it appears cleanly in front of the browser). Outputs UTF-8 Base64 to preserve Unicode/Vietnamese paths.
 */
export const defaultNativeFolderPicker: NativeFolderPicker = async (
  options: FolderPickOptions = {},
): Promise<FolderPickResult> => {
  if (process.platform !== 'win32') {
    throw new Error('Native folder picker is currently supported on Windows');
  }

  const safeTitle = sanitizeDialogTitle(options.title);
  let safeInitial = '';
  if (options.initialPath && options.initialPath.trim()) {
    const resolved = path.resolve(options.initialPath.trim());
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      safeInitial = resolved;
    }
  }
  const initialB64 = Buffer.from(safeInitial, 'utf8').toString('base64');

  const script = [
    'Add-Type -AssemblyName System.Windows.Forms;',
    '[System.Windows.Forms.Application]::EnableVisualStyles();',
    '$owner = New-Object System.Windows.Forms.Form;',
    '$owner.TopMost = $true;',
    '$owner.StartPosition = "Manual";',
    '$owner.Location = New-Object System.Drawing.Point(-2000, -2000);',
    '$owner.Size = New-Object System.Drawing.Size(1, 1);',
    '$owner.ShowInTaskbar = $false;',
    '$owner.Show();',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog;',
    `$dialog.Description = '${safeTitle}';`,
    '$dialog.UseDescriptionForTitle = $true;',
    '$dialog.ShowNewFolderButton = $true;',
    `$initPath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${initialB64}'));`,
    'if ($initPath -and (Test-Path -LiteralPath $initPath)) { $dialog.SelectedPath = $initPath };',
    '$res = $dialog.ShowDialog($owner);',
    '$owner.Close();',
    '$owner.Dispose();',
    'if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) {',
    '  [Console]::Out.Write([System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($dialog.SelectedPath)));',
    '}',
  ].join(' ');

  return new Promise<FolderPickResult>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-Command', script],
      { timeout: 120_000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          reject(new Error(`Không thể mở hộp thoại chọn thư mục: ${err.message}`));
          return;
        }
        const b64 = (stdout ?? '').trim();
        if (!b64) {
          resolve({ cancelled: true });
          return;
        }
        const selectedPath = Buffer.from(b64, 'base64').toString('utf8').trim();
        if (!selectedPath) {
          resolve({ cancelled: true });
          return;
        }
        resolve({ cancelled: false, path: selectedPath });
      },
    );
  });
};
