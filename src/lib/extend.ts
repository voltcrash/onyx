/** Adds members that `target` does not have yet, keeping their getters and setters live. */
export function extend<Target extends object, Members extends object>(
  target: Target,
  members: Members & (keyof Members & keyof Target extends never ? unknown : never),
): Target & Members {
  return Object.defineProperties(target, Object.getOwnPropertyDescriptors(members)) as Target &
    Members;
}
