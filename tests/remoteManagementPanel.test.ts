import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PANEL_RELEASE_URL,
  getRemoteManagementPanelReleaseURL,
  setRemoteManagementPanelReleaseURLInDoc,
} from '../src/hooks/remoteManagementPanel.ts';
import { parse, parseDocument } from 'yaml';

test('默认面板资源地址指向 DXY CDN HTML', () => {
  assert.equal(
    DEFAULT_PANEL_RELEASE_URL,
    'https://a1.dxycdn.com/gitrepo/ai-proxy-management/dist/index.html'
  );
});

test('只读取 panel-release-url，不继续读取 GitHub 仓库字段', () => {
  assert.equal(
    getRemoteManagementPanelReleaseURL({
      'panel-release-url': 'https://a1.dxycdn.com/gitrepo/ai-proxy-management/dist/index.html',
      'panel-github-repository': 'https://github.com/router-for-me/Cli-Proxy-API-Management-Center',
    }),
    'https://a1.dxycdn.com/gitrepo/ai-proxy-management/dist/index.html'
  );

  assert.equal(
    getRemoteManagementPanelReleaseURL({
      'panel-github-repository': 'https://github.com/router-for-me/Cli-Proxy-API-Management-Center',
    }),
    ''
  );
});

test('保存面板资源地址时写入 panel-release-url 并删除旧 GitHub 字段', () => {
  const doc = parseDocument(`remote-management:
  panel-github-repository: "https://github.com/router-for-me/Cli-Proxy-API-Management-Center"
  panel-repo: "legacy"
`);

  setRemoteManagementPanelReleaseURLInDoc(
    doc,
    'https://a1.dxycdn.com/gitrepo/ai-proxy-management/dist/index.html'
  );

  const parsed = parse(doc.toString()) as {
    'remote-management'?: Record<string, unknown>;
  };
  assert.equal(
    parsed['remote-management']?.['panel-release-url'],
    'https://a1.dxycdn.com/gitrepo/ai-proxy-management/dist/index.html'
  );
  assert.equal(parsed['remote-management']?.['panel-github-repository'], undefined);
  assert.equal(parsed['remote-management']?.['panel-repo'], undefined);
});
