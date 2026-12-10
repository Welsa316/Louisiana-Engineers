/**
 * Whether a page is rendering inside the signed-in app shell. The directory
 * and profile pages render in either shell (visitors get the public one,
 * signed-in members keep their rail and tab bar), and drop the public page
 * gutters when the app shell already provides them.
 */

import { createContext, useContext } from "react";

export const InAppShell = createContext(false);

export function useInAppShell(): boolean {
  return useContext(InAppShell);
}
