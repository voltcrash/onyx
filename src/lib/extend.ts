/** Adds members to `target`, keeping their getters and setters live. */
export function extend<Target extends object, Members extends object>(
  target: Target,
  members: Members,
): Target & Members {
  return Object.defineProperties(target, Object.getOwnPropertyDescriptors(members)) as Target &
    Members;
}
