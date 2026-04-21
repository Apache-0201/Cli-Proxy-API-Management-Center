export const DEFAULT_PANEL_RELEASE_URL =
  'https://a1.dxycdn.com/gitrepo/ai-proxy-management/dist/index.html';

type PanelYamlDocument = {
  setIn(path: readonly (string | number)[], value: unknown): void;
  deleteIn(path: readonly (string | number)[]): void;
};

export function getRemoteManagementPanelReleaseURL(
  remoteManagement: Record<string, unknown> | null | undefined
): string {
  const value = remoteManagement?.['panel-release-url'];
  return typeof value === 'string' ? value : '';
}

export function setRemoteManagementPanelReleaseURLInDoc(
  doc: PanelYamlDocument,
  value: string
): void {
  const trimmed = value.trim();
  if (trimmed) {
    doc.setIn(['remote-management', 'panel-release-url'], value);
  } else {
    doc.deleteIn(['remote-management', 'panel-release-url']);
  }
  doc.deleteIn(['remote-management', 'panel-github-repository']);
  doc.deleteIn(['remote-management', 'panel-repo']);
}
