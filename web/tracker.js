let authClient;
let currentItems = [];
let autoRefreshTimer = null;
let authMode = "sign-in";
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
  if (!imageUrl) return makeElement("div", "artwork-fallback", label.slice(0, 1).toUpperCase());
  const image = document.createElement("img");
  image.className = "music-artwork";
  image.src = imageUrl;
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.addEventListener("error", () => {
    image.replaceWith(makeElement("div", "artwork-fallback", label.slice(0, 1).toUpperCase()));
  }, { once: true });
  return image;
}

async function bearerToken() {
  const { data, error } = await authClient.getSession();
  if (error || !data?.session?.token) throw new Error("Your session expired. Please sign in again.");
  return data.session.token;
}

async function trackerRequest(path, options = {}) {
  const token = await bearerToken();
  const response = await fetch(path, {
    ...options,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "The tracker request failed.");
  return body;
}

function showAuthenticatedApp(user) {
  $("#authPanel").hidden = true;
  $("#trackerWorkspace").hidden = false;
  $("#signedInAs").textContent = user?.email ? `Signed in as ${user.email}` : "Signed in";
  setStatus("Connected to your private tracker", "online");
  if (autoRefreshTimer) clearInterval(autoRefreshTimer);
  loadItems();
}

function showSignedOut(message = "") {
  $("#authPanel").hidden = false;
  $("#trackerWorkspace").hidden = true;
  $("#signedInAs").textContent = "";
  currentItems = [];
  $("#trackedItems").replaceChildren();
  $("#searchResults").replaceChildren();
  $("#historyView").replaceChildren();
  if (autoRefreshTimer) clearInterval(autoRefreshTimer);
  setStatus(message || "Sign in to load your saved tracks", "");
}

function setAuthMode(mode) {
  authMode = mode;
  const isSignUp = mode === "sign-up";
  $("#authNameField").hidden = !isSignUp;
  $("#authSubmit").textContent = isSignUp ? "Create account" : "Sign in";
  $("#authSwitch").textContent = isSignUp ? "Already have an account? Sign in" : "New here? Create an account";
  $("#authMessage").textContent = "";
  $("#authName").required = isSignUp;
}

async function refreshSession() {
  try {
    const { data, error } = await authClient.getSession();
    if (error) throw error;
    if (data?.session && data.user) showAuthenticatedApp(data.user);
    else showSignedOut();
  } catch {
    showSignedOut("Could not confirm your session. Try signing in again.");
  }
}

function formatTime(value) {
  if (!value) return "Not refreshed yet";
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
    if (latest.isrc) parts.push(`ISRC ${latest.isrc}`);
    if (latest.genres?.length) parts.push(latest.genres.slice(0, 2).join(" · "));
  } else {
    if (latest.origin) parts.push(latest.origin);
    if (latest.latest_release?.name) parts.push(`Latest release: ${latest.latest_release.name}`);
    if (latest.genres?.length) parts.push(latest.genres.slice(0, 2).join(" · "));
  }
  return parts.length ? parts.join(" · ") : "Catalog details saved";
}

function actionButton(label, className, onClick, accessibleLabel) {
  const button = makeElement("button", className, label);
  button.type = "button";
  if (accessibleLabel) button.setAttribute("aria-label", accessibleLabel);
  button.addEventListener("click", onClick);
  return button;
}

function renderItem(item) {
  const card = makeElement("article", "tracked-card");
  const artwork = makeArtwork(item.artwork_url, item.name);
  const content = makeElement("div", "tracked-copy");
  const meta = makeElement("div", "tracked-meta");
  meta.append(makeElement("span", "kind-tag", item.kind), makeElement("span", "storefront-tag", item.storefront.toUpperCase()));
  const title = makeElement("h3", "tracked-title", item.name);
  const subtitle = makeElement("p", "tracked-subtitle", item.kind === "song" ? item.artist_name || "Unknown artist" : "Artist profile");
  const summary = makeElement("p", "tracked-summary", itemSummary(item));
  const updated = makeElement("p", "tracked-updated", `Last checked ${formatTime(item.latest_captured_at)}`);
  content.append(meta, title, subtitle, summary, updated);

  const actions = makeElement("div", "tracked-actions");
  const refresh = actionButton("Refresh", "text-button", () => refreshItem(item.id, refresh), `Refresh ${item.name}`);
  const history = actionButton("History", "text-button", () => loadHistory(item), `View history for ${item.name}`);
  const remove = actionButton("Remove", "text-button danger-button", () => removeItem(item), `Remove ${item.name} from tracker`);
  actions.append(refresh, history, remove);
  card.append(artwork, content, actions);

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
    root.append(makeElement("p", "empty-state", "Your list is empty. Search for a song or artist above to start your first history.") );
    return;
  }
  currentItems.forEach((item) => root.append(renderItem(item)));
}

async function loadItems() {
  try {
    const result = await trackerRequest("/tracker/items");
    currentItems = result.items || [];
    renderItems();
  } catch (error) {
    setStatus(error.message, "error");
  }
}

function resultArtwork(result) {
  return result.artwork?.link || result.artwork_url || "";
}

function renderSearchResults(results, kind, storefront) {
  const root = $("#searchResults");
  root.replaceChildren();
  if (!results.length) {
    root.append(makeElement("p", "empty-state", "No matching results. Try another search."));
    return;
  }
  results.forEach((result) => {
    const card = makeElement("article", "search-result");
    const image = makeArtwork(resultArtwork(result), result.name || "Music");
    const info = makeElement("div", "search-result-copy");
    info.append(
      makeElement("span", "kind-tag", kind),
      makeElement("h3", "search-result-title", result.name || "Untitled"),
      makeElement("p", "tracked-subtitle", kind === "song" ? result.artist_name || "Unknown artist" : (result.genres || []).slice(0, 2).join(" · ")),
    );
    const saved = currentItems.some((item) => item.kind === kind && item.catalog_id === String(result.id) && item.storefront === storefront);
    const add = actionButton(saved ? "Saved" : "Track", "run-button compact-button", async () => {
      add.disabled = true;
      add.textContent = "Saving…";
      try {
        await trackerRequest("/tracker/items", {
          method: "POST",
          body: JSON.stringify({ kind, catalog_id: String(result.id), storefront }),
        });
        await loadItems();
        add.textContent = "Saved";
      } catch (error) {
        setStatus(error.message, "error");
        add.disabled = false;
        add.textContent = "Track";
      }
    }, `Track ${result.name || kind}`);
    if (saved) add.disabled = true;
    card.append(image, info, add);
    root.append(card);
  });
}

async function searchCatalog(event) {
  event.preventDefault();
  const query = $("#trackerSearch").value.trim();
  if (!query) return;
  const kind = $("#trackerKind").value;
  const storefront = $("#trackerStorefront").value;
  const button = $("#searchButton");
  button.disabled = true;
  button.textContent = "Searching…";
  $("#searchResults").replaceChildren(makeElement("p", "empty-state", "Searching Apple Music…"));
  try {
    const params = new URLSearchParams({ query, country: storefront, limit: "10" });
    const response = await fetch(`/search/${kind === "song" ? "songs" : "artists"}?${params}`, {
      headers: { Accept: "application/json" },
    });
    const body = await response.json();
    if (!response.ok) throw new Error("Apple Music search is unavailable. Please try again.");
    const list = body[kind === "song" ? "songs" : "artists"] || [];
    renderSearchResults(list, kind, storefront);
    setStatus(`${list.length} results for “${query}”`, "online");
  } catch (error) {
    $("#searchResults").replaceChildren(makeElement("p", "empty-state", error.message || "Search failed."));
    setStatus(error.message || "Search failed.", "error");
  } finally {
    button.disabled = false;
    button.textContent = "Search";
  }
}

async function refreshItem(itemId, button) {
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "Refreshing…";
  try {
    await trackerRequest(`/tracker/items/${encodeURIComponent(itemId)}/refresh`, { method: "POST" });
    await loadItems();
    setStatus("Latest catalog snapshot saved", "online");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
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
  heading.append(makeElement("time", "history-time", formatTime(snapshot.captured_at)));
  const payload = snapshot.payload || {};
  const facts = makeElement("p", "history-facts", item.kind === "song"
    ? [payload.album_name, payload.release_date, payload.isrc].filter(Boolean).join(" · ") || "Song catalog snapshot"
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
    const result = await trackerRequest(`/tracker/items/${encodeURIComponent(item.id)}/history?limit=30`);
    root.replaceChildren();
    if (!result.snapshots?.length) root.append(makeElement("p", "empty-state", "No snapshots saved yet."));
    else result.snapshots.forEach((snapshot) => root.append(renderSnapshot(snapshot, item)));
  } catch (error) {
    root.replaceChildren(makeElement("p", "empty-state", error.message));
  }
  $("#historyPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function removeItem(item) {
  if (!window.confirm(`Remove ${item.name} and its saved history?`)) return;
  try {
    await trackerRequest(`/tracker/items/${encodeURIComponent(item.id)}`, { method: "DELETE" });
    currentItems = currentItems.filter((entry) => entry.id !== item.id);
    renderItems();
    $("#historyPanel").hidden = true;
    setStatus("Item and history removed", "online");
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function refreshAll() {
  if (!currentItems.length) return;
  const button = $("#refreshAll");
  button.disabled = true;
  const originalText = button.textContent;
  try {
    for (let index = 0; index < currentItems.length; index += 1) {
      const item = currentItems[index];
      button.textContent = `Refreshing ${index + 1}/${currentItems.length}…`;
      await trackerRequest(`/tracker/items/${encodeURIComponent(item.id)}/refresh`, { method: "POST" });
    }
    await loadItems();
    setStatus("All selected items refreshed; snapshots saved", "online");
  } catch (error) {
    await loadItems();
    setStatus(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

function setAutoRefresh(enabled) {
  if (autoRefreshTimer) clearInterval(autoRefreshTimer);
  autoRefreshTimer = enabled ? setInterval(refreshAll, 30 * 60 * 1000) : null;
}

async function initialize() {
  try {
    const configResponse = await fetch("/tracker/auth-config", { headers: { Accept: "application/json" } });
    const config = await configResponse.json();
    if (!configResponse.ok || !config.auth_url) throw new Error("Sign-in is not configured for this app.");
    const { createAuthClient } = await import("https://esm.sh/@neon/auth@0.10.1?bundle");
    authClient = createAuthClient(config.auth_url);
    $("#authForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = $("#authSubmit");
      submit.disabled = true;
      $("#authMessage").textContent = "";
      try {
        const email = $("#authEmail").value.trim();
        const password = $("#authPassword").value;
        const result = authMode === "sign-up"
          ? await authClient.signUp.email({ email, password, name: $("#authName").value.trim() })
          : await authClient.signIn.email({ email, password });
        if (result.error) throw result.error;
        await refreshSession();
      } catch {
        $("#authMessage").textContent = "Could not sign in with those details. Check your email and password, or try again.";
      } finally {
        submit.disabled = false;
      }
    });
    $("#authSwitch").addEventListener("click", () => setAuthMode(authMode === "sign-in" ? "sign-up" : "sign-in"));
    $("#signOut").addEventListener("click", async () => {
      try { await authClient.signOut(); } finally { showSignedOut("You are signed out."); }
    });
    $("#searchForm").addEventListener("submit", searchCatalog);
    $("#refreshAll").addEventListener("click", refreshAll);
    $("#autoRefresh").addEventListener("change", (event) => setAutoRefresh(event.target.checked));
    $("#closeHistory").addEventListener("click", () => { $("#historyPanel").hidden = true; });
    setAuthMode("sign-in");
    await refreshSession();
  } catch {
    showSignedOut("Neon Auth could not be loaded. Refresh the page and try again.");
    $("#authSubmit").disabled = true;
  }
}

initialize();
