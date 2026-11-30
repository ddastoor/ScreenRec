declare const __APP_VERSION__: string | undefined;

export const FALLBACK_APP_VERSION = '2.3.1';

export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim().length > 0
    ? __APP_VERSION__.trim()
    : FALLBACK_APP_VERSION;

export const GITHUB_REPO = 'ddastoor/ScreenRec';

export function toReleaseTag(version: string = APP_VERSION): string {
  return version.startsWith('v') ? version : `v${version}`;
}

export function getGitHubReleaseUrl(version: string = APP_VERSION): string {
  return `https://github.com/${GITHUB_REPO}/releases/tag/${toReleaseTag(version)}`;
}
