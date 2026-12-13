/** A key that belongs to the input method (Korean, Japanese, Chinese): Esc and Enter end its composition. */
export const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
