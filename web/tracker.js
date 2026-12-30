let currentItems = [];
const $ = (selector) => document.querySelector(selector);

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}

function setStatus(message, kind = "") {
  const status = $("#trackerStatus");
  status.textContent = message;
  status.dataset.kind = kind;
}

function safeImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function makeArtwork(url, label) {
  const imageUrl = safeImageUrl(url);
  if (!imageUrl) return makeElement("div", "artwork-fallback", (label || "Music").slice(0, 1).toUpperCase());
  const image = document.createElement("img");
  image.className = "music-artwork";
  image.src = imageUrl;
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.addEventListener("error", () => {
    image.replaceWith(makeElement("div", "artwork-fallback", (label || "Music").slice(0, 1).toUpperCase()));
  }, { once: true });
  return image;
}

function formatTime(value) {
  if (!value) return "No snapshots yet";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function itemSummary(item) {
  const latest = item.latest || {};
  const parts = [];
  if (item.kind === "song") {
    if (latest.album_name) parts.push(`Album: ${latest.album_name}`);
    if (latest.release_date) parts.push(`Released ${latest.release_date}`);
    if (latest.genres?.length) parts.push(latest.genres.slice(0, 2).join(" · "));
  } else {
    if (latest.origin) parts.push(latest.origin);
    if (latest.latest_release?.name) parts.push(`Latest release: ${latest.latest_release.name}`);
    if (latest.genres?.length) parts.push(latest.genres.slice(0, 2).join(" · "));
  }
  return parts.length ? parts.join(" · ") : "Catalog details saved";
}

function actionButton(label, onClick, accessibleLabel) {
  const button = makeElement("button", "text-button", label);
  button.type = "button";
  button.setAttribute("aria-label", accessibleLabel);
  button.addEventListener("click", onClick);
  return button;
}

function renderItem(item) {
  const card = makeElement("article", "tracked-card");
  const content = makeElement("div", "tracked-copy");
  const meta = makeElement("div", "tracked-meta");
  meta.append(makeElement("span", "kind-tag", item.kind), makeElement("span", "storefront-tag", item.storefront.toUpperCase()));
  const title = makeElement("h3", "tracked-title", item.name);
  const subtitle = makeElement("p", "tracked-subtitle", item.kind === "song" ? item.artist_name || "Unknown artist" : "Artist profile");
  const summary = makeElement("p", "tracked-summary", itemSummary(item));
  const updated = makeElement("p", "tracked-updated", `Last snapshot ${formatTime(item.latest_captured_at)}`);
  content.append(meta, title, subtitle, summary, updated);

  const actions = makeElement("div", "tracked-actions");
  actions.append(actionButton("History", () => loadHistory(item), `View history for ${item.name}`));
  card.append(makeArtwork(item.artwork_url, item.name), content, actions);

  if (item.kind === "artist" && item.latest?.top_songs?.length) {
    const topSongs = makeElement("ol", "top-songs-list");
    item.latest.top_songs.slice(0, 5).forEach((song, index) => {
      topSongs.append(makeElement("li", "top-song", `${index + 1}. ${song.name}`));
    });
    card.append(topSongs);
  }
  return card;
}

function renderItems() {
  const root = $("#trackedItems");
  root.replaceChildren();
  $("#trackedCount").textContent = `${currentItems.length} ${currentItems.length === 1 ? "item" : "items"}`;
  if (!currentItems.length) {
    root.append(makeElement("p", "empty-state", "The shared list is empty for now. Send the site owner the songs and artists you want tracked, and they can add them here."));
    return;
  }
  currentItems.forEach((item) => root.append(renderItem(item)));
}

function renderChanges(changes) {
  const list = makeElement("ul", "history-changes");
  if (changes.baseline) {
    list.append(makeElement("li", "", "Initial snapshot"));
    return list;
  }
  (changes.fields || []).forEach((change) => {
    list.append(makeElement("li", "", `${change.field.replaceAll("_", " ")} changed`));
  });
  if (changes.top_songs) {
    const added = changes.top_songs.added || [];
    const removed = changes.top_songs.removed || [];
    const reordered = changes.top_songs.reordered || [];
    if (added.length) list.append(makeElement("li", "", `Top songs added: ${added.join(", ")}`));
    if (removed.length) list.append(makeElement("li", "", `Top songs removed: ${removed.join(", ")}`));
    if (reordered.length) list.append(makeElement("li", "", `${reordered.length} top song position${reordered.length === 1 ? "" : "s"} changed`));
  }
  if (!list.childElementCount) list.append(makeElement("li", "", "No catalog changes detected"));
  return list;
}

function renderSnapshot(snapshot, item) {
  const entry = makeElement("article", "history-entry");
  const heading = makeElement("div", "history-entry-head");
  const time = document.createElement("time");
  time.className = "history-time";
  time.dateTime = snapshot.captured_at;
  time.textContent = formatTime(snapshot.captured_at);
  heading.append(time);
  const payload = snapshot.payload || {};
  const facts = makeElement("p", "history-facts", item.kind === "song"
    ? [payload.album_name, payload.release_date].filter(Boolean).join(" · ") || "Song catalog snapshot"
    : [payload.origin, payload.latest_release?.name].filter(Boolean).join(" · ") || "Artist catalog snapshot");
  entry.append(heading, renderChanges(snapshot.notable_changes || {}), facts);
  return entry;
}

async function loadHistory(item) {
  const root = $("#historyView");
  root.replaceChildren(makeElement("p", "empty-state", "Loading saved snapshots…"));
  $("#historyTitle").textContent = `${item.name} history`;
  $("#historyPanel").hidden = false;
  try {
    const response = await fetch(`/tracker/public/items/${encodeURIComponent(item.id)}/history?limit=30`, {
      headers: { Accept: "application/json" },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `History request failed (${response.status}).`);
    root.replaceChildren();
    if (!result.snapshots?.length) root.append(makeElement("p", "empty-state", "No snapshots saved yet."));
    else result.snapshots.forEach((snapshot) => root.append(renderSnapshot(snapshot, item)));
  } catch (error) {
    root.replaceChildren(makeElement("p", "empty-state", error.message || "History could not be loaded."));
  }
  $("#historyPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function loadItems() {
  try {
    const response = await fetch("/tracker/public/items", { headers: { Accept: "application/json" } });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Shared tracker request failed (${response.status}).`);
    currentItems = result.items || [];
    renderItems();
    setStatus("Public shared list · no sign-in required", "online");
  } catch (error) {
    setStatus(error.message || "The shared tracker could not be loaded.", "error");
    $("#trackedItems").replaceChildren(makeElement("p", "empty-state", "The shared tracker could not be loaded. Please try again later."));
  }
}

$("#closeHistory").addEventListener("click", () => { $("#historyPanel").hidden = true; });
loadItems();
