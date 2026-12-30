/** After a failed check the first wrong field is ready to be corrected, and a screen reader says what is wrong with it. */
export function focusFirstError(form: HTMLElement | null) {
  // The next frame: by then the fields carry their messages.
  requestAnimationFrame(() => form?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] button')?.focus());
}
