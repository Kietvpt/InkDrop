import { execFile } from 'node:child_process';

export type ToastNotifier = (title: string, body: string) => Promise<void>;

function escapeXmlText(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Fires a best-effort non-blocking Windows Toast Notification via PowerShell WinRT.
 * Never throws or blocks the InkDrop pipeline on non-Windows or headless machines.
 */
export const defaultWindowsToastNotifier: ToastNotifier = async (
  title: string,
  body: string,
): Promise<void> => {
  if (process.platform !== 'win32') return;
  const safeTitle = escapeXmlText(title.slice(0, 120));
  const safeBody = escapeXmlText(body.slice(0, 240));
  const script = [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null;',
    `$xml = New-Object Windows.Data.Xml.Dom.XmlDocument;`,
    `$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>${safeTitle}</text><text>${safeBody}</text></binding></visual></toast>');`,
    `$toast = New-Object Windows.UI.Notifications.ToastNotification $xml;`,
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('InkDrop').Show($toast);`,
  ].join(' ');

  await new Promise<void>((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
      { timeout: 5_000, windowsHide: true },
      () => resolve(),
    );
  });
};
