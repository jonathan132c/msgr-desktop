export function windowPreferences() {
  return { sandbox: true, contextIsolation: true, nodeIntegration: false,
    webSecurity: true, allowRunningInsecureContent: false, webviewTag: false } as const;
}
export function mayNavigate(target: string, entrypoint: string): boolean {
  return target === entrypoint;
}
