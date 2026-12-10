// Obsidian's npm package contains types only. Host tests replace this module
// with a small runtime double using vi.mock; production builds externalize it.
// Pure parser tests use this normalization subset without starting the desktop host.
export const normalizePath = (path: string): string =>
  path
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/|\/$/g, '')
    .replace(/\u00a0/g, ' ')
    .normalize();

// Host tests check which events trigger work, not timing, so the stub runs callbacks at once.
export const debounce = <T extends unknown[]>(callback: (...args: T) => unknown) =>
  Object.assign((...args: T) => void callback(...args), { cancel: () => {}, run: () => {} });
