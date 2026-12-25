import { extend } from "#lib/extend.ts";
import { errorMessage } from "#lib/errors.ts";
import { createBackupKey, unlockBackupKey, type BackupEncryption } from "#lib/backup-crypto.ts";
import type { ConfirmationOptions, ConfirmationRequest } from "./confirmation.svelte.ts";
import type {
  BackupState,
  GithubState,
  RestoreState,
  SaveState,
} from "#lib/components/app-types.ts";
import type { SettingsSection } from "#lib/components/settings-types.ts";
import { suggestedRepositoryName, Vault, type VaultDescriptor } from "#lib/storage/index.ts";
import type { GithubBackupCommit, GithubBackupConflictError, GithubUser } from "#lib/github.ts";
import { githubTargetKey } from "#lib/storage/types.ts";
import type { GithubBackupState, NoteMetadata } from "#lib/storage/types.ts";
import { goto } from "$app/navigation";
import { page } from "$app/state";

const AUTO_BACKUP_DELAY_MS = 2 * 60_000;

interface ControllerHost {
  readonly disposed: boolean;
  readonly activeVaultId: string;
  readonly activeNoteId: string;
  readonly isOnline: boolean;
  loadGithubModule: () => Promise<typeof import("#lib/github.ts")>;
  readonly vault: Vault | undefined;
  settleDraft: () => Promise<boolean>;
  openSettings: (target?: SettingsSection) => Promise<void>;
  setSettingsSection: (section: SettingsSection) => void;
  pendingBackupCount: number;
  readonly workspaceOperation: string | undefined;
  confirmation: {
    readonly request: ConfirmationRequest | undefined;
    ask: (options: ConfirmationOptions) => Promise<boolean>;
    cancel: () => void;
  };
  readonly markdown: string;
  saveDraft: () => Promise<boolean>;
  readonly activeVault: VaultDescriptor;
  loadDialogStyles: () => Promise<void>;
  readonly draft: { status: SaveState; lastSavedMarkdown: string };
  resetSearch: () => void;
  searchQuery: string;
  loadNote: (id: string) => Promise<void>;
  resetActiveNote: () => void;
  refreshFileTree: () => Promise<NoteMetadata[]>;
}

class GithubBackup {
  githubUser = $state<GithubUser>();
  githubState = $state<GithubState>("disconnected");
  githubMessage = $state("");
  githubBackup = $state<GithubBackupState>();
  backupState = $state<BackupState>("idle");
  backupMessage = $state("");
  backupCommitUrl = $state("");
  autoBackupPaused = $state(false);
  restoreState = $state<RestoreState>("idle");
  restoreMessage = $state("");
  restoreCommits = $state<GithubBackupCommit[]>([]);
  selectedRestoreSha = $state("");
  restoreOwner = $state("");
  restoreRepository = $state("onyx-vault");
  restoreBranch = $state("main");
  restoreDirectory = $state("vault");
  restorePassphrase = $state("");
  mergeUnlock = $state(false);
}

export function createGithubController(host: ControllerHost) {
  const self = new GithubBackup();
  let authenticationRequest = 0;
  let authenticationCleanup: (() => void) | undefined;
  let restoreTimer: number | undefined;
  let backupSequence = 0;
  let autoBackupTimer: number | undefined;
  let restoreModalOpen = $state(false);
  let restoreSequence = 0;
  let restoreSource: { configuration: GithubBackupState; version: number } | undefined;
  let pendingUnlock:
    | { encryption: BackupEncryption; resolve: (passphrase: string | undefined) => void }
    | undefined;

  async function requestMergePassphrase(encryption: BackupEncryption): Promise<string | undefined> {
    await host.loadDialogStyles();
    self.restorePassphrase = "";
    self.restoreMessage = "Enter the passphrase for this backup to continue merging.";
    self.restoreState = "idle";
    self.mergeUnlock = true;
    restoreModalOpen = true;
    return new Promise((resolve) => {
      pendingUnlock = { encryption, resolve };
    });
  }

  async function submitMergeUnlock(): Promise<void> {
    const pending = pendingUnlock;
    if (!pending || self.restoreState === "restoring") return;
    self.restoreState = "restoring";
    const passphrase = self.restorePassphrase;
    self.restorePassphrase = "";
    try {
      await unlockBackupKey(pending.encryption, passphrase);
      pendingUnlock = undefined;
      self.mergeUnlock = false;
      restoreModalOpen = false;
      self.restoreState = "idle";
      pending.resolve(passphrase);
    } catch (error) {
      self.restoreState = "error";
      self.restoreMessage = errorMessage(error, "The backup could not be unlocked.");
    }
  }

  async function configureEncryption(passphrase: string, enabled = true): Promise<void> {
    const opened = host.vault,
      configuration = self.githubBackup;
    if (!opened || !configuration || self.backupState === "backing-up") return;
    await opened.runBackupExclusive(async () => {
      if (opened !== host.vault || configuration !== self.githubBackup) return;
      const current = await opened.getGithubBackupState();
      if (!current || githubTargetKey(current) !== githubTargetKey(configuration))
        throw new Error("The backup target changed. Configure encryption again.");
      const encryption = enabled
        ? (current.encryption ?? (await createBackupKey(passphrase)).encryption)
        : undefined;
      if (enabled && current.encryption) await unlockBackupKey(current.encryption, passphrase);
      if (opened !== host.vault || configuration !== self.githubBackup) return;
      await opened.saveGithubBackupState({ ...current, encryption });
      self.githubBackup = await opened.getGithubBackupState();
      self.backupMessage = enabled
        ? "Encrypted backups are enabled and unlocked for this session. Back up now to upload every file encrypted."
        : "The next backup will upload unencrypted files.";
    });
  }

  /** Restores the session after `delay`, or at once when returning from GitHub. */
  function scheduleRestore(delay: number): void {
    if (new URLSearchParams(location.search).has("github")) void restoreGitHub();
    else restoreTimer = window.setTimeout(() => void restoreGitHub(), delay);
  }

  /** Returns whether a restore was still waiting. */
  function cancelScheduledRestore(): boolean {
    const scheduled = restoreTimer !== undefined;
    clearTimeout(restoreTimer);
    restoreTimer = undefined;
    return scheduled;
  }

  async function restoreGitHub(): Promise<void> {
    if (host.disposed || self.githubState === "loading") return;
    const request = ++authenticationRequest;
    cancelScheduledRestore();
    const result = new URLSearchParams(location.search).get("github");
    if (result) {
      try {
        await goto(`${location.pathname}${location.hash}`, {
          shallow: true,
          replace: true,
          reset: false,
          state: {
            onyxVaultId: host.activeVaultId,
            onyxNoteId: page.state.onyxNoteId ?? host.activeNoteId,
          },
        });
      } catch {
        // History is best-effort; the callback can still be handled.
      }
    }
    if (result && result !== "connected") {
      self.githubMessage =
        result === "configuration"
          ? "GitHub authentication has not been configured for this deployment."
          : result === "denied"
            ? "GitHub authorization was cancelled."
            : result === "invalid"
              ? "The GitHub authorization response could not be verified. Please try again."
              : "GitHub authentication failed. Please try again.";
    }
    if (!host.isOnline) {
      self.githubState = self.githubUser ? "connected" : "disconnected";
      return;
    }
    self.githubState = "loading";
    try {
      const github = await host.loadGithubModule();
      if (host.disposed || request !== authenticationRequest) return;
      authenticationCleanup ??= github.subscribeGithubAuthentication((user) => {
        if (!host.disposed) {
          self.githubUser = user;
          self.githubState = user ? "connected" : "disconnected";
        }
      });
      const user = await github.restoreGithubSession();
      if (host.disposed || request !== authenticationRequest) return;
      self.githubUser = user;
      self.githubState = self.githubUser
        ? "connected"
        : self.githubMessage
          ? "error"
          : "disconnected";
    } catch (error) {
      if (host.disposed || request !== authenticationRequest) return;
      self.githubState = "error";
      self.githubMessage = errorMessage(error, "GitHub authentication failed.");
    }
  }

  async function disconnectGitHub(): Promise<void> {
    if (!host.isOnline) return;
    authenticationRequest += 1;
    try {
      await (await host.loadGithubModule()).disconnectGithub();
      self.githubUser = undefined;
      self.githubState = "disconnected";
      self.githubMessage = "";
    } catch (error) {
      self.githubState = "error";
      self.githubMessage = errorMessage(error, "GitHub could not be disconnected.");
    }
  }

  async function connectGitHub(): Promise<void> {
    if (!host.isOnline || self.githubState === "loading") return;
    self.githubState = "loading";
    self.githubMessage = "";
    try {
      await (await host.loadGithubModule()).connectGithub();
    } catch (error) {
      self.githubState = "error";
      self.githubMessage = errorMessage(error, "GitHub sign-in could not be started.");
    }
  }

  async function beginBackup(): Promise<void> {
    if (!host.isOnline || !host.vault || self.backupState === "backing-up") return;
    if (!(await host.settleDraft())) return;
    if (!self.githubBackup) {
      void host.openSettings("github").catch(() => undefined);
      return;
    }
    await runBackup(self.githubBackup);
  }

  async function selectBackupRepository(
    state: Omit<GithubBackupState, "updatedAt">,
  ): Promise<void> {
    if (!host.vault) return;
    try {
      await (
        await host.loadGithubModule()
      ).validateGithubBackupRepository({
        ...state,
        updatedAt: new Date().toISOString(),
      });
      const current = await host.vault.getGithubBackupState();
      const target = { ...state, updatedAt: new Date().toISOString() };
      await host.vault.saveGithubBackupState(
        current && githubTargetKey(current) === githubTargetKey(target)
          ? { ...current, ...state }
          : state,
      );
      self.githubBackup = await host.vault.getGithubBackupState();
      self.backupState = "idle";
      self.backupCommitUrl = "";
      self.backupMessage = `Backups now target ${state.owner}/${state.repository}.`;
      host.setSettingsSection("github");
    } catch (error) {
      showBackupError(error);
    }
  }

  async function forgetBackupRepository(): Promise<void> {
    if (!host.vault) return;
    try {
      await host.vault.clearGithubBackupState();
      self.githubBackup = undefined;
      self.backupCommitUrl = "";
      self.backupState = "idle";
      self.backupMessage = "Onyx is no longer backing up to a repository.";
    } catch (error) {
      showBackupError(error);
    }
  }

  async function runBackup(
    configuration: GithubBackupState,
    options: {
      replaceNewerBackup?: boolean;
      mergeNewerBackup?: boolean;
      reviewedHead?: string;
      automatic?: boolean;
    } = {},
  ): Promise<void> {
    if (host.disposed || !host.isOnline || !host.vault || self.backupState === "backing-up") return;
    const opened = host.vault;
    const sequence = ++backupSequence;
    const { automatic = false, ...backupOptions } = options;
    self.backupState = "backing-up";
    if (!automatic) {
      self.autoBackupPaused = false;
      self.backupMessage = "Preparing one GitHub commit…";
      self.backupCommitUrl = "";
    }
    let github: Awaited<ReturnType<typeof host.loadGithubModule>> | undefined;
    try {
      github = await host.loadGithubModule();
      const result = await github.backupVaultToGithub(opened, configuration, {
        ...backupOptions,
        requestPassphrase: requestMergePassphrase,
        onLocalMerge: () => refreshMergedWorkspace(opened),
      });
      const pending = await opened.countPendingBackupOperations();
      if (host.disposed || opened !== host.vault || sequence !== backupSequence) return;
      self.githubBackup = result.state;
      host.pendingBackupCount = pending;
      if (automatic) {
        self.backupState = "idle";
        return;
      }
      self.backupState = "success";
      self.backupCommitUrl = result.commitUrl ?? "";
      self.backupMessage = result.commitUrl
        ? `Backed up ${result.fileCount} ${result.fileCount === 1 ? "file" : "files"} in one commit.`
        : "Your GitHub backup is already up to date.";
    } catch (error) {
      if (host.disposed || opened !== host.vault || sequence !== backupSequence) return;
      if (automatic) {
        self.autoBackupPaused = true;
        self.backupState = "error";
        self.backupCommitUrl = "";
        self.backupMessage =
          github && error instanceof github.GithubBackupConflictError
            ? "Automatic backup paused because GitHub has a newer backup. Back up now to review the changes and choose how to continue."
            : `Automatic backup paused: ${errorMessage(error, "the GitHub backup failed.")} Back up now to try again.`;
        return;
      }
      if (github && error instanceof github.GithubBackupConflictError) {
        await resolveBackupConflict(configuration, error);
        return;
      }
      showBackupError(error);
    }
  }

  async function refreshMergedWorkspace(opened: Vault): Promise<void> {
    if (host.disposed || opened !== host.vault) return;
    self.githubBackup = await opened.getGithubBackupState();
    const notes = await host.refreshFileTree();
    const selected = notes.find((note) => note.id === host.activeNoteId) ?? notes[0];
    if (selected) await host.loadNote(selected.id);
    else host.resetActiveNote();
  }

  function resetForVaultSwitch(): void {
    self.githubBackup = undefined;
    self.autoBackupPaused = false;
    self.backupState = "idle";
    self.backupMessage = "";
    self.backupCommitUrl = "";
  }

  function dispose(): void {
    authenticationRequest += 1;
    authenticationCleanup?.();
    cancelScheduledRestore();
    clearTimeout(autoBackupTimer);
    self.mergeUnlock = false;
    pendingUnlock?.resolve(undefined);
    pendingUnlock = undefined;
  }

  function scheduleAutoBackup(due: boolean): void {
    window.clearTimeout(autoBackupTimer);
    autoBackupTimer = due
      ? window.setTimeout(() => void runAutoBackup(), AUTO_BACKUP_DELAY_MS)
      : undefined;
  }

  async function runAutoBackup(): Promise<void> {
    autoBackupTimer = undefined;
    const configuration = self.githubBackup;
    if (
      host.disposed ||
      !configuration?.autoBackup ||
      !host.vault ||
      !host.isOnline ||
      self.githubState !== "connected" ||
      self.autoBackupPaused ||
      host.workspaceOperation ||
      restoreModalOpen ||
      host.confirmation.request ||
      self.backupState === "backing-up"
    )
      return;
    if (host.markdown !== host.draft.lastSavedMarkdown && !(await host.saveDraft())) return;
    await runBackup(configuration, { automatic: true });
  }

  async function setAutoBackup(enabled: boolean): Promise<void> {
    if (!host.vault || !self.githubBackup) return;
    try {
      self.githubBackup = await host.vault.setAutoBackup(enabled);
      if (enabled) self.autoBackupPaused = false;
    } catch (error) {
      showBackupError(error);
    }
  }

  async function resolveBackupConflict(
    configuration: GithubBackupState,
    conflict: GithubBackupConflictError,
  ): Promise<void> {
    const opened = host.vault;
    self.backupState = "idle";
    self.backupMessage = "";
    let choice: "merge" | "restore" | undefined;
    const replace = await host.confirmation.ask({
      eyebrow: "Backup & sync",
      title: "GitHub has a newer backup",
      message: `Another device backed up to ${configuration.owner}/${configuration.repository} after this device last backed up or restored. Merge to combine both devices and preserve conflicts as sibling notes. Restore that backup to bring its notes here, which replaces the notes on this device. Or back up anyway to make this device's notes the latest backup; the other backup stays in the repository history.`,
      backupPreview: conflict.preview,
      alternatives: [
        {
          label: "Merge (recommended)",
          action: () => {
            choice = "merge";
            host.confirmation.cancel();
          },
        },
        {
          label: "Restore",
          action: () => {
            choice = "restore";
            host.confirmation.cancel();
          },
        },
      ],
      confirmLabel: "Back up anyway",
      danger: true,
    });
    if (
      host.disposed ||
      opened !== host.vault ||
      !self.githubBackup ||
      githubTargetKey(self.githubBackup) !== githubTargetKey(configuration)
    )
      return;
    if (choice === "merge") {
      await runBackup(configuration, {
        mergeNewerBackup: true,
        reviewedHead: conflict.remoteCommitSha,
      });
      return;
    }
    if (choice === "restore") {
      await openRestore();
      return;
    }
    if (replace) {
      await runBackup(configuration, {
        replaceNewerBackup: true,
        reviewedHead: conflict.remoteCommitSha,
      });
      return;
    }
    self.backupState = "error";
    self.backupMessage =
      "Backup paused because GitHub has a newer backup. Back up again to review the changes and choose how to continue.";
  }

  function showBackupError(error: unknown): void {
    self.backupState = "error";
    self.backupMessage =
      error instanceof Error && "status" in error && error.status === 422
        ? "GitHub could not update the backup branch. Check the repository and branch settings."
        : errorMessage(error, "The GitHub backup failed.");
  }

  async function openRestore(): Promise<void> {
    if (!host.isOnline || !self.githubUser || self.restoreState === "restoring") return;
    if (!(await host.settleDraft())) return;
    self.restorePassphrase = "";
    self.restoreOwner = self.githubBackup?.owner ?? self.githubUser.login;
    self.restoreRepository =
      self.githubBackup?.repository ?? suggestedRepositoryName(host.activeVault);
    self.restoreBranch = self.githubBackup?.branch ?? "main";
    self.restoreDirectory = self.githubBackup?.directory ?? "vault";
    self.restoreCommits = [];
    self.selectedRestoreSha = "";
    self.restoreMessage = "";
    await host.loadDialogStyles();
    restoreModalOpen = true;
    await loadRestoreCommits();
  }

  function restoreConfiguration(): GithubBackupState {
    if (!self.githubUser) throw new Error("Sign in with GitHub before restoring a backup");
    return {
      githubAccountId: self.githubUser.id,
      githubAccountLogin: self.githubUser.login,
      owner: self.restoreOwner.trim(),
      repository: self.restoreRepository.trim(),
      branch: self.restoreBranch.trim(),
      directory: self.restoreDirectory.trim().replace(/^\/+|\/+$/g, ""),
      updatedAt: new Date().toISOString(),
    };
  }

  function invalidateRestoreSource(): void {
    restoreSequence += 1;
    restoreSource = undefined;
    self.selectedRestoreSha = "";
    self.restoreCommits = [];
    self.restoreState = "idle";
  }

  async function loadRestoreCommits(): Promise<void> {
    if (
      !host.isOnline ||
      !host.vault ||
      self.restoreState === "restoring" ||
      !self.restoreOwner.trim() ||
      !self.restoreRepository.trim() ||
      !self.restoreBranch.trim()
    )
      return;
    const opened = host.vault;
    const sequence = ++restoreSequence;
    self.restoreState = "loading";
    self.restoreMessage = "";
    self.selectedRestoreSha = "";
    restoreSource = undefined;
    try {
      const configuration = restoreConfiguration();
      const commits = await (await host.loadGithubModule()).listGithubBackupCommits(configuration);
      const version = await opened.getVersion();
      if (host.disposed || sequence !== restoreSequence || opened !== host.vault) return;
      restoreSource = { configuration, version };
      self.restoreCommits = commits;
      self.selectedRestoreSha = commits[0]?.sha ?? "";
      self.restoreMessage = commits.length
        ? ""
        : "No backup commits were found in this repository and directory.";
      self.restoreState = "idle";
    } catch (error) {
      if (host.disposed || sequence !== restoreSequence || opened !== host.vault) return;
      self.restoreCommits = [];
      self.restoreState = "error";
      self.restoreMessage = errorMessage(error, "GitHub backups could not be loaded.");
    }
  }

  async function restoreSelectedCommit(): Promise<void> {
    if (
      !host.isOnline ||
      !host.vault ||
      !restoreSource ||
      !self.selectedRestoreSha ||
      self.restoreState === "restoring"
    )
      return;
    const opened = host.vault;
    const source = restoreSource;
    const sha = self.selectedRestoreSha;
    if (!(await host.settleDraft())) return;
    const previousSaveState = host.draft.status;
    host.resetSearch();
    host.draft.status = "loading";
    self.restoreState = "restoring";
    self.restoreMessage = "Downloading and rebuilding your local vault…";
    try {
      const passphrase = self.restorePassphrase || undefined;
      self.restorePassphrase = "";
      const result = await (
        await host.loadGithubModule()
      ).restoreVaultFromGithub(opened, source.configuration, sha, {
        expectedVersion: source.version,
        passphrase,
      });
      if (host.disposed || opened !== host.vault) return;
      self.githubBackup = result.state;
      host.searchQuery = "";
      const notes = await host.refreshFileTree();
      if (notes[0]) await host.loadNote(notes[0].id);
      else host.resetActiveNote();
      restoreModalOpen = false;
      self.restoreState = "idle";
      self.backupState = "success";
      self.backupMessage = `Restored ${result.noteCount} ${result.noteCount === 1 ? "note" : "notes"} and ${result.attachmentCount} ${result.attachmentCount === 1 ? "attachment" : "attachments"} from GitHub.`;
      self.backupCommitUrl = self.restoreCommits.find((commit) => commit.sha === sha)?.url ?? "";
    } catch (error) {
      host.draft.status = previousSaveState;
      self.restoreState = "error";
      self.restoreMessage = errorMessage(error, "The GitHub backup could not be restored.");
    }
  }
  return extend(self, {
    dispose,
    resetForVaultSwitch,
    submitMergeUnlock,
    configureEncryption,
    scheduleRestore,
    cancelScheduledRestore,
    restoreGitHub,
    disconnectGitHub,
    connectGitHub,
    beginBackup,
    selectBackupRepository,
    forgetBackupRepository,
    runBackup,
    scheduleAutoBackup,
    setAutoBackup,
    openRestore,
    loadRestoreCommits,
    restoreSelectedCommit,
    invalidateRestoreSource,
    get restoreModalOpen() {
      return restoreModalOpen;
    },
    set restoreModalOpen(value) {
      if (self.restoreState === "restoring") return;
      restoreModalOpen = value;
      if (!value) {
        invalidateRestoreSource();
        if (pendingUnlock) {
          pendingUnlock.resolve(undefined);
          pendingUnlock = undefined;
          self.mergeUnlock = false;
          self.restorePassphrase = "";
        }
      }
    },
  });
}
