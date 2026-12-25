import { useCallback, useState, type ChangeEvent } from "react";

/**
 * State for a text field in a form the server renders (Issue #614).
 *
 * The text has to be state: React resets a form's uncontrolled fields once its
 * action finishes, refused or not. But React never hears about text typed
 * before it hydrated, so state alone still holds the initial value, and the
 * next re-render puts that back over what was typed. The ref runs as React
 * attaches to the field, before any re-render, and takes what's there. On a
 * client-only mount that's the initial value, so it changes nothing.
 *
 * Spread `inputProps` onto the `<Input>`, and give it the `name`: a hidden copy
 * of the value posts empty if the form is submitted before it hydrates (Issue
 * #625). A `CurrencyInput` also takes `setValue` as its `onChange`, after the
 * spread.
 */
export function useTextInput(initialValue: string) {
  const [value, setValue] = useState(initialValue);
  const ref = useCallback((input: HTMLInputElement | null) => {
    if (input) setValue(input.value);
  }, []);
  const onChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => setValue(event.target.value),
    []
  );
  return { inputProps: { ref, value, onChange }, setValue };
}
