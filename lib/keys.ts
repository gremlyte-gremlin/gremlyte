/** True when a key event should be left to a form control or dialog. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement &&
    (target.isContentEditable || !!target.closest('input, textarea, select, [role="textbox"], [role="dialog"]'));
}
