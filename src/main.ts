import { debounce, MarkdownView, Notice, Plugin, TFile, type TAbstractFile } from 'obsidian';
import { localNow } from './date';
import { RestTaskApi } from './rest-api';
import { TaskImporter } from './importer';
import { makeBatch } from './daily-note';
import { countOpenTasks } from './parser';
import {
  loadSettings,
  pathForToday,
  SuperProductivitySettingsTab,
  type PluginSettings,
} from './settings';

/** Obsidian lifecycle, command entry points, and user-visible import progress. */
export default class SuperProductivityPlugin extends Plugin {
  declare settings: PluginSettings;
  syncing = false;
  connectionStatus = 'Not checked';
  /** Unchecked tasks in today's note; undefined when the note is missing or unreadable. */
  todoCount?: number;
  settingsStatus?: (status: string) => void;
  // Connection checks and imports share one cancellable client per operation.
  private activeApi?: RestTaskApi;
  private unloaded = false;
  private statusEl?: HTMLElement;
  // The note path the current count belongs to, and a counter that discards stale reads.
  private countedPath?: string;
  private countRequest = 0;
  // Typing fires many editor events; count once the note has been quiet briefly.
  private readonly scheduleTodoCount = debounce(
    () => {
      void this.refreshTodoCount();
    },
    300,
    true,
  );

  /** Register UI affordances; no network access occurs until the user requests it. */
  async onload(): Promise<void> {
    this.settings = loadSettings(await this.loadData());
    // Persist identity before importing so restarts retain the same duplicate keys.
    await this.saveSettings();
    this.statusEl = this.addStatusBarItem();
    this.statusEl.setAttribute('data-tooltip-position', 'top');
    this.addSettingTab(new SuperProductivitySettingsTab(this.app, this));
    this.addCommand({
      id: 'sync-today',
      name: 'Sync today’s tasks to Super Productivity',
      callback: () => {
        void this.syncToday();
      },
    });
    this.addRibbonIcon('list-checks', 'Sync today’s tasks to Super Productivity', () => {
      void this.syncToday();
    });
    this.connectionSettingsChanged();
    this.watchTodayNote();
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  todayPath(): string {
    return pathForToday(this.settings);
  }

  notify(message: string): void {
    new Notice(`Super Productivity: ${message}`, 8000);
  }

  errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'An unexpected error occurred.';
  }

  /** A changed token invalidates the last result; status is not a live health check. */
  connectionSettingsChanged(): void {
    this.setStatus(this.settings.apiToken ? 'Not checked' : 'Access token needed');
  }

  /** A changed folder or filename format points the todo count at a different note. */
  dailyNoteSettingsChanged(): void {
    void this.refreshTodoCount();
  }

  /** Verify authentication without creating tasks or overlapping an active import. */
  async testConnection(): Promise<void> {
    if (this.unloaded) {
      return;
    }
    if (this.activeApi || this.syncing) {
      this.notify('Wait for the current request to finish.');
      return;
    }
    const api = new RestTaskApi(this.settings.apiToken);
    this.activeApi = api;
    this.setStatus('Checking…');
    try {
      await api.checkConnection();
      this.setStatus('Connection verified');
      if (!this.unloaded) {
        this.notify('Connection verified. You can import today’s tasks.');
      }
    } catch (error) {
      this.setStatus('Connection check failed');
      if (!this.unloaded) {
        this.notify(this.errorMessage(error));
      }
    } finally {
      api.close();
      this.activeApi = undefined;
    }
  }

  /** Update the status bar and the currently open settings tab together. */
  private setStatus(status: string): void {
    if (this.unloaded) {
      return;
    }
    this.connectionStatus = status;
    this.renderStatusBar();
    this.settingsStatus?.(status);
  }

  /** Show today's todo count next to the last connection or import result. */
  private renderStatusBar(): void {
    if (this.unloaded || !this.statusEl) {
      return;
    }
    const count = this.todoCount;
    const todos = count === undefined ? '' : `${count} ${count === 1 ? 'todo' : 'todos'} · `;
    this.statusEl.setText(`SP: ${todos}${this.connectionStatus}`);
    this.statusEl.setAttribute(
      'aria-label',
      `${
        count === undefined
          ? 'Today’s daily note was not found.'
          : `${count} unchecked ${count === 1 ? 'task' : 'tasks'} in today’s daily note.`
      } Super Productivity: ${this.connectionStatus}.`,
    );
  }

  /** Keep the count current while today's note is edited, saved, created, moved or deleted. */
  private watchTodayNote(): void {
    // Count after the workspace restores open editors, so unsaved editor text is used.
    this.app.workspace.onLayoutReady(() => {
      void this.refreshTodoCount();
    });
    const onFileChange = (file: TAbstractFile, oldPath?: string): void => {
      if (this.countedPath && (file.path === this.countedPath || oldPath === this.countedPath)) {
        this.scheduleTodoCount();
      }
    };
    this.registerEvent(this.app.vault.on('modify', onFileChange));
    this.registerEvent(this.app.vault.on('create', onFileChange));
    this.registerEvent(this.app.vault.on('delete', onFileChange));
    this.registerEvent(this.app.vault.on('rename', onFileChange));
    this.registerEvent(
      this.app.workspace.on('editor-change', (_editor, info) => {
        if (this.countedPath && info.file?.path === this.countedPath) {
          this.scheduleTodoCount();
        }
      }),
    );
    // Today's note changes at midnight; recount only when the path does.
    this.registerInterval(
      window.setInterval(() => {
        let path: string | undefined;
        try {
          path = this.todayPath();
        } catch {
          path = undefined;
        }
        if (path !== this.countedPath) {
          void this.refreshTodoCount();
        }
      }, 60_000),
    );
  }

  /** Count unchecked tasks in today's note. Reads that one note only; never the network. */
  async refreshTodoCount(): Promise<void> {
    if (this.unloaded) {
      return;
    }
    const request = ++this.countRequest;
    let count: number | undefined;
    try {
      const path = this.todayPath();
      this.countedPath = path;
      const markdown = await this.readNote(path, true);
      count = markdown === undefined ? undefined : countOpenTasks(markdown);
    } catch {
      // An invalid filename format has no note to count; settings explain the problem.
      if (request === this.countRequest) {
        this.countedPath = undefined;
      }
      count = undefined;
    }
    // A newer count or unload makes this result obsolete.
    if (this.unloaded || request !== this.countRequest) {
      return;
    }
    this.todoCount = count;
    this.renderStatusBar();
  }

  /**
   * Read a note, preferring an open editor, which can be newer than the file on disk.
   * Returns undefined when no file exists at the path.
   */
  private async readNote(path: string, cached: boolean): Promise<string | undefined> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      return undefined;
    }
    const view = this.app.workspace
      .getLeavesOfType('markdown')
      .map((leaf) => leaf.view)
      .find(
        (candidate): candidate is MarkdownView =>
          candidate instanceof MarkdownView && candidate.file?.path === path,
      );
    if (view) {
      return view.editor.getValue();
    }
    return cached ? this.app.vault.cachedRead(file) : this.app.vault.read(file);
  }

  /** Read today's note, build its import batch, and report completed or partial work. */
  async syncToday(): Promise<void> {
    if (this.unloaded) {
      return;
    }
    if (this.syncing || this.activeApi) {
      this.notify('A request is already running.');
      return;
    }
    // Take the lock before any asynchronous vault read can let another command run.
    this.syncing = true;
    try {
      // Capture the date once so the note path and scheduled day cannot cross midnight.
      const today = localNow();
      const path = pathForToday(this.settings, today);
      const markdown = await this.readNote(path, false);
      if (markdown === undefined) {
        throw new Error(
          `Daily note not found: ${path}. Check the folder and filename format in settings.`,
        );
      }
      // The plugin may have been disabled while the vault read was pending.
      if (this.unloaded) {
        return;
      }
      const batch = makeBatch(
        markdown,
        this.settings.vaultId,
        this.app.vault.getName(),
        path,
        // API dates require ASCII digits, even when note names use a localized calendar format.
        today.clone().locale('en').format('YYYY-MM-DD'),
      );
      if (!batch.tasks.length) {
        this.notify('No unchecked tasks with a title in today’s note.');
        return;
      }

      // Validation and empty-note handling happen before opening a network request.
      const api = new RestTaskApi(this.settings.apiToken);
      this.activeApi = api;
      this.setStatus('Importing…');
      this.notify(`Importing ${batch.tasks.length} task${batch.tasks.length === 1 ? '' : 's'}…`);
      const result = await new TaskImporter(api).import(batch, api.signal);
      if (this.unloaded) {
        return;
      }

      // Keep successful counts visible even when a later task failed or was cancelled.
      this.setStatus(result.error ? 'Import stopped' : 'Last import succeeded');
      const unmatched = result.unmatchedTags.length
        ? ` ${result.unmatchedTags.length} unmatched hashtag(s) kept as title text.`
        : '';
      this.notify(
        `Imported ${result.created}; already imported ${result.skipped}.${unmatched}${result.error ? ` ${result.error} Sync again to resume.` : ''}`,
      );
    } catch (error) {
      if (!this.unloaded) {
        this.notify(this.errorMessage(error));
      }
    } finally {
      // Also release the lock after missing notes, empty batches, and failed requests.
      this.activeApi?.close();
      this.activeApi = undefined;
      this.syncing = false;
    }
  }

  /** Cancel pending I/O and prevent late callbacks from updating a disabled plugin. */
  onunload(): void {
    this.unloaded = true;
    this.scheduleTodoCount.cancel();
    this.activeApi?.close();
    this.settingsStatus = undefined;
  }
}
