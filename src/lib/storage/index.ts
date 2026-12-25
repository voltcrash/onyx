export { listedSearchResult, Vault } from "./vault.js";
export { VaultConflictError } from "./types.js";
export {
  createVaultDescriptor,
  isDefaultVault,
  normalizeVaultName,
  loadVaultRegistry,
  suggestedRepositoryName,
  uniqueVaultName,
  vaultOptions,
  writeVaultRegistry,
  type VaultDescriptor,
} from "./registry.js";
export type {
  GithubBackupState,
  VaultBackupManifest,
  VaultChangeEvent,
  VaultRestoreFile,
  VaultSearchResult,
} from "./types.js";
