const directory = document.querySelector("#city-directory");
const cityLinks = new Map(Array.from(directory.children, card => [card.dataset.city, card]));
const menu = document.querySelector(".menu-toggle");
const header = document.querySelector(".site-header");
const slides = document.querySelectorAll(".hero-art img");
const locationLink = document.querySelector(".location");
const search = document.querySelector(".city-search input");
const statusText = document.querySelector(".search-status");
const citySuggestion = document.querySelector(".city-suggestion");
let current = 0;

function closeMenu() {
  menu.setAttribute("aria-expanded", "false");
}

menu.hidden = false;
menu.addEventListener("click", () => {
  menu.setAttribute("aria-expanded", String(menu.getAttribute("aria-expanded") !== "true"));
});
document.addEventListener("click", event => {
  if (!menu.contains(event.target)) closeMenu();
});
header.addEventListener("keydown", event => {
  if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
    closeMenu();
    menu.focus();
  }
});
header.addEventListener("focusout", event => {
  if (!header.contains(event.relatedTarget)) closeMenu();
});

function showCity(index) {
  current = (index + slides.length) % slides.length;
  slides.forEach((image, i) => { image.hidden = i !== current; });
  const card = cityLinks.get(slides[current].dataset.city);
  locationLink.href = card.href;
  locationLink.querySelector("span").textContent = [
    card.querySelector("h3").textContent, card.querySelector("p").textContent,
  ].join(", ");
}

document.querySelectorAll(".gallery-controls button").forEach((button, index) => {
  button.hidden = false;
  button.addEventListener("click", () => showCity(current + (index ? 1 : -1)));
});

function searchable(text) {
  return text.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function filterCities() {
  const query = searchable(search.value);
  let matches = 0;
  for (const card of cityLinks.values()) {
    const text = Array.from(card.querySelectorAll("h3, p"), item => item.textContent).join(" ");
    card.hidden = !searchable(text).includes(query);
    if (!card.hidden) matches++;
  }
  statusText.textContent = !query ? "" : matches
    ? `${matches} city ${matches === 1 ? "site" : "sites"} found`
    : "No city sites found.";
  citySuggestion.hidden = !query || matches !== 0;
}

search.parentElement.hidden = false;
search.addEventListener("input", filterCities);
window.addEventListener("pageshow", filterCities);

function cityCard(city, href) {
  const card = document.createElement("a");
  card.className = "city-card city-card-new";
  card.dataset.city = city.slug;
  card.href = href;
  const content = document.createElement("div");
  content.className = "city-card-content";
  const name = document.createElement("div");
  const title = document.createElement("h3");
  title.textContent = city.name;
  name.append(title);
  if (city.country) {
    const country = document.createElement("p");
    country.textContent = city.country;
    name.append(country);
  }
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.classList.add("icon");
  icon.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#visit");
  icon.append(use);
  content.append(name, icon);
  card.append(content);
  return card;
}

async function updateDirectory() {
  const response = await fetch("/api/cities");
  if (!response.ok) return;
  const { data } = await response.json();
  if (!Array.isArray(data)) return;
  const isProduction = location.hostname === "awsday.org";

  for (const city of data) {
    if (typeof city?.slug !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(city.slug) || !city.name) continue;
    const href = isProduction ? `https://${city.slug}.awsday.org/` : `/city/${city.slug}`;
    const example = cityLinks.get(city.slug);
    if (example) {
      example.href = href;
    } else {
      const card = cityCard(city, href);
      cityLinks.set(city.slug, card);
      directory.append(card);
    }
  }
  showCity(current);
  filterCities();
}

// Existing event links remain available if the directory service is unavailable.
updateDirectory().catch(() => {});
