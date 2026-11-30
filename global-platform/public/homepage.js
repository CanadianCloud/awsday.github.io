const directory = document.querySelector("#city-directory");

function cityCard(city, href) {
  const card = document.createElement("a");
  card.className = "city-card city-card-new";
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
  use.setAttribute("href", "#chevron");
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
  const examples = new Map(Array.from(directory.children, (card) => [card.dataset.city, card]));
  const isProduction = location.hostname === "awsday.org";

  for (const city of data) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(city.slug) || !city.name) continue;
    const href = isProduction ? `https://${city.slug}.awsday.org/` : `/city/${city.slug}`;
    const example = examples.get(city.slug);
    if (example) {
      example.href = href;
    } else {
      directory.append(cityCard(city, href));
    }
  }
}

// Existing event links remain available if the directory service is unavailable.
updateDirectory().catch(() => {});
