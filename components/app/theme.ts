/**
 * Puts a theme on the page: the one chosen in the menu, or else the one of the system. It goes into the head as text and runs
 * there before the first paint, so it leans on nothing outside of itself.
 */
export function setTheme() {
  const root = document.documentElement;
  try {
    const chosen = localStorage.getItem("frondsight-theme");
    root.dataset.theme = chosen === "dark" || chosen === "light" ? chosen : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch { root.dataset.theme = "light"; }
}
