// Opens the route section a #route-... link or URL hash points to
function sectionFor(hash) {
  return hash.startsWith("#route-") ? document.getElementById(hash.slice(1))?.querySelector("details") : null;
}

// Opened before the link's default scroll, so a click on the current hash still opens it
document.addEventListener("click", (e) => {
  const link = e.target.closest?.('a[href^="#route-"]');
  const details = link && sectionFor(link.getAttribute("href"));
  if (details) details.open = true;
});

function openFromHash() {
  const details = sectionFor(location.hash);
  if (!details) return;
  details.open = true;
  details.parentElement.scrollIntoView();
}
window.addEventListener("hashchange", openFromHash);
openFromHash();
