import { useState, type Dispatch, type SetStateAction } from "react";

/**
 * State that starts from what the server sent and takes its new value whenever that changes (compared
 * by content), without remounting. The sidebar reloads for every new part; a panel keyed on the
 * reload lost a teammate's half-finished edit each time (phase 10 K4 made that routine: copilot's
 * title arrives seconds after a conversation does). React's "adjusting state when a prop changes".
 */
export function useSynced<T>(given: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState(given);
  const now = JSON.stringify(given);
  const [seen, setSeen] = useState(now);
  if (now !== seen) {
    setSeen(now);
    setValue(given);
  }
  return [value, setValue];
}
