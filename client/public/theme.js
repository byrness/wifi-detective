// Sets the theme before the page is first drawn: the saved choice, otherwise the system setting. It's a file of its own
// because the server doesn't let the page run scripts written into it.
(() => {
  const saved = localStorage.getItem("theme");
  const dark = saved ? saved === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
})();
