import { randomUUID } from 'node:crypto';
import {
  PluginSettingTab,
  Setting,
  TFile,
  type App,
  type SettingDefinition,
  type SettingDefinitionItem,
} from 'obsidian';
import { localNow } from './date';
import { isRecord } from './import-types';
import { dailyNotePath } from './daily-note';
import type SuperProductivityPlugin from './main';

/** Vault-local data saved by Obsidian; vaultId keeps import identities stable. */
export interface PluginSettings {
  dailyNoteFolder: string;
  dailyNoteFormat: string;
  apiToken: string;
  vaultId: string;
}

/** Settings edited through declarative controls; other values use custom rows. */
type ControlKey = 'dailyNoteFolder' | 'dailyNoteFormat';

/** Store the vault root as an empty folder; the folder picker may return "/". */
export function normalizeFolder(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/** Recover usable settings from old or incomplete data without reusing pairing tokens. */
export function loadSettings(value: unknown): PluginSettings {
  const data = isRecord(value) ? value : {};
  return {
    dailyNoteFolder:
      typeof data.dailyNoteFolder === 'string' ? normalizeFolder(data.dailyNoteFolder) : '',
    dailyNoteFormat:
      typeof data.dailyNoteFormat === 'string' && data.dailyNoteFormat.trim()
        ? data.dailyNoteFormat
        : 'YYYY-MM-DD',
    // Old bridge pairing keys are unrelated to the desktop REST access token.
    apiToken: typeof data.apiToken === 'string' ? data.apiToken.trim() : '',
    // Generate a new identity only when the saved value cannot be reused.
    vaultId:
      typeof data.vaultId === 'string' && /^[a-f0-9-]{36}$/.test(data.vaultId)
        ? data.vaultId
        : randomUUID(),
  };
}

/** Format with the host's locale, then validate and normalize the vault-relative path. */
export function pathForToday(settings: PluginSettings, date = localNow()): string {
  if (!settings.dailyNoteFormat.trim()) {
    throw new Error('Enter a daily note filename format in settings.');
  }
  return dailyNotePath(settings.dailyNoteFolder, date.format(settings.dailyNoteFormat));
}

/** Return why a candidate folder or format cannot locate today's note, if it cannot. */
export function settingError(
  settings: PluginSettings,
  key: ControlKey,
  value: string,
): string | undefined {
  const candidate =
    key === 'dailyNoteFolder'
      ? { ...settings, dailyNoteFolder: normalizeFolder(value) }
      : { ...settings, dailyNoteFormat: value };
  try {
    pathForToday(candidate);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : 'Invalid daily note setting.';
  }
}

/**
 * Settings defined once and rendered two ways: declaratively on Obsidian 1.13+
 * (which also indexes them for settings search) and through display() on older versions.
 */
export class SuperProductivitySettingsTab extends PluginSettingTab {
  // The rendered path preview, if the settings page is open.
  private previewEl?: HTMLElement;
  // Cleanup callbacks for rows rendered by the display() fallback.
  private cleanups: Array<() => void> = [];

  constructor(
    app: App,
    private readonly plugin: SuperProductivityPlugin,
  ) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        type: 'group',
        heading: 'Daily note',
        items: [
          {
            name: 'Daily note folder',
            desc: 'Folder containing your daily notes. Leave empty for the vault root.',
            aliases: ['daily notes', 'folder', 'location'],
            control: {
              type: 'folder',
              key: 'dailyNoteFolder',
              placeholder: 'Vault root',
              includeRoot: true,
              validate: (value) => this.validate('dailyNoteFolder', value),
            },
          },
          {
            name: 'Daily note filename format',
            desc: 'Use the same Moment format as Daily notes, for example YYYY-MM-DD or YYYY/MM/YYYY-MM-DD. Use [brackets] for literal text.',
            aliases: ['date format', 'moment', 'daily notes'],
            control: {
              type: 'text',
              key: 'dailyNoteFormat',
              placeholder: 'YYYY-MM-DD',
              validate: (value) => this.validate('dailyNoteFormat', value),
            },
          },
          {
            name: 'Today’s note',
            desc: 'The note that the sync command reads today.',
            render: (setting) => {
              const previewEl = setting.descEl;
              previewEl.addClass('super-productivity-preview');
              this.previewEl = previewEl;
              this.refreshPreview();
              return () => {
                if (this.previewEl === previewEl) {
                  this.previewEl = undefined;
                }
              };
            },
          },
        ],
      },
      {
        type: 'group',
        heading: 'Connection',
        items: [
          {
            // Status reflects the last explicit operation, not background polling.
            name: 'Connection status',
            desc: this.plugin.connectionStatus,
            searchable: false,
            render: (setting) => {
              setting.setDesc(this.plugin.connectionStatus);
              const update = (value: string): void => {
                setting.setDesc(value);
              };
              this.plugin.settingsStatus = update;
              return () => {
                if (this.plugin.settingsStatus === update) {
                  this.plugin.settingsStatus = undefined;
                }
              };
            },
          },
          {
            name: 'Access token',
            desc: 'In Super Productivity desktop, open Settings → General → Misc Settings, enable the local REST API, and copy its Access Token. Saved locally in this vault’s plugin settings.',
            aliases: ['token', 'REST API', 'password', 'Super Productivity'],
            render: (setting) => {
              setting.addText((input) => {
                // Mask the display only; persistence still uses the vault's ordinary plugin data.
                input.inputEl.type = 'password';
                input.inputEl.autocomplete = 'off';
                input.inputEl.spellcheck = false;
                input
                  .setPlaceholder('Paste the access token')
                  .setValue(this.plugin.settings.apiToken)
                  .onChange((value) => {
                    void this.saveToken(value);
                  });
              });
            },
          },
          // Both buttons use the plugin's operation lock to avoid overlapping API requests.
          {
            name: 'Test connection',
            desc: 'Check the token and local API while Super Productivity is running. No tasks are imported.',
            aliases: ['check connection', 'REST API'],
            render: (setting) => {
              setting.addButton((button) =>
                button.setButtonText('Test connection').onClick(() => {
                  void this.plugin.testConnection();
                }),
              );
            },
          },
          {
            name: 'Import today',
            desc: 'Hashtags match existing tags. Unmatched hashtags stay in task titles. Existing imports are skipped; the daily note stays unchanged.',
            aliases: ['sync', 'import tasks'],
            render: (setting) => {
              setting.addButton((button) =>
                button
                  .setButtonText('Sync to Super Productivity')
                  .setCta()
                  .onClick(() => {
                    void this.plugin.syncToday();
                  }),
              );
            },
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    return isControlKey(key) ? this.plugin.settings[key] : undefined;
  }

  /** Persist a validated note setting, then refresh everything derived from today's path. */
  async setControlValue(key: string, value: unknown): Promise<void> {
    if (!isControlKey(key) || typeof value !== 'string') {
      return;
    }
    this.plugin.settings[key] = key === 'dailyNoteFolder' ? normalizeFolder(value) : value;
    await this.plugin.saveSettings();
    this.refreshPreview();
    this.plugin.dailyNoteSettingsChanged();
  }

  /**
   * Fallback for Obsidian versions before 1.13.0, which do not read setting definitions.
   * Later versions render the definitions above and never call this method.
   */
  display(): void {
    // Obsidian can call display repeatedly; rebuild instead of retaining stale controls.
    this.runCleanups();
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass('super-productivity-settings');
    containerEl.createEl('p', {
      text: 'Send today’s unchecked tasks to Super Productivity with one command.',
    });
    for (const item of this.getSettingDefinitions()) {
      if (!('type' in item)) {
        this.renderFallback(item);
      } else if (item.type !== 'page') {
        // This tab defines groups of rows only; it has no sub-pages.
        if (item.heading) {
          new Setting(containerEl).setName(item.heading).setHeading();
        }
        for (const definition of item.items ?? []) {
          if (!('type' in definition)) {
            this.renderFallback(definition);
          }
        }
      }
    }
  }

  hide(): void {
    // Obsidian 1.13+ tears down declarative rows (and runs their cleanups) in the base class.
    super.hide();
    // Release callbacks into this tab's DOM when Obsidian hides the settings page.
    this.runCleanups();
    this.previewEl = undefined;
  }

  /** Show today's path, or why it cannot be built, under the preview row. */
  refreshPreview(): void {
    if (!this.previewEl) {
      return;
    }
    try {
      const path = this.plugin.todayPath();
      // A single path lookup; the plugin never lists vault files.
      const exists = this.app.vault.getAbstractFileByPath(path) instanceof TFile;
      this.previewEl.setText(`Today: ${path}${exists ? '' : ' (not created yet)'}`);
    } catch (error) {
      this.previewEl.setText(this.plugin.errorMessage(error));
    }
  }

  private validate(key: ControlKey, value: string): string | undefined {
    return settingError(this.plugin.settings, key, value);
  }

  private async saveToken(value: string): Promise<void> {
    this.plugin.settings.apiToken = value.trim();
    await this.plugin.saveSettings();
    this.plugin.connectionSettingsChanged();
  }

  /** Render one definition imperatively with the controls available before 1.13.0. */
  private renderFallback(definition: SettingDefinition): void {
    const setting = new Setting(this.containerEl).setName(definition.name);
    if (definition.desc) {
      setting.setDesc(definition.desc);
    }
    if (definition.render) {
      const cleanup = definition.render(setting, undefined as never);
      if (cleanup) {
        this.cleanups.push(cleanup);
      }
      return;
    }
    const control = definition.control;
    if (control?.type !== 'text' && control?.type !== 'folder') {
      return;
    }
    const key = control.key;
    if (!isControlKey(key)) {
      return;
    }
    // Plain text inputs need no folder listing; invalid values are explained, not saved.
    setting.addText((input) => {
      if (control.placeholder) {
        input.setPlaceholder(control.placeholder);
      }
      input.setValue(this.plugin.settings[key]).onChange((value) => {
        const error = this.validate(key, value);
        if (error) {
          this.previewEl?.setText(error);
        } else {
          void this.setControlValue(key, value);
        }
      });
    });
  }

  private runCleanups(): void {
    for (const cleanup of this.cleanups.splice(0)) {
      cleanup();
    }
  }
}

function isControlKey(key: string): key is ControlKey {
  return key === 'dailyNoteFolder' || key === 'dailyNoteFormat';
}
