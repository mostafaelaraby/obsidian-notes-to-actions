import { vi } from 'vitest';

// Obsidian runs plugins in a browser window, so the plugin uses window.setTimeout and
// window.setInterval. Node has the same timer functions on its global object.
vi.stubGlobal('window', globalThis);
