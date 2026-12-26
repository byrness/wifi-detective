import "../client/src/styles.css";

document.querySelector("#theme")?.addEventListener("click", () => {
  const dark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("theme", dark ? "dark" : "light");
});

// Marks the section being read in the sidebar, or in the tabs that replace it in a narrow window
const sections = [...document.querySelectorAll<HTMLElement>("main section[id]")];
const links = [...document.querySelectorAll<HTMLAnchorElement>("[data-nav] a")];
let current: string | undefined;

function markCurrent() {
  const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
  const reading = atEnd ? sections.at(-1) : sections.filter((s) => s.getBoundingClientRect().top < 200).at(-1);
  const id = (reading ?? sections[0])?.id;
  if (id === current) return;
  current = id;
  for (const link of links) {
    if (link.hash !== `#${id}`) {
      link.removeAttribute("aria-current");
      continue;
    }
    link.setAttribute("aria-current", "true");
    const bar = link.closest<HTMLElement>("[data-nav=tabs]");
    if (bar) bar.scrollLeft = link.offsetLeft - (bar.clientWidth - link.offsetWidth) / 2;
  }
}

addEventListener("scroll", markCurrent, { passive: true });
addEventListener("resize", markCurrent);
markCurrent();
