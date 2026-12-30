let authClient;
let chartMatches = [];
let activeFilter = "all";
const $ = (selector) => document.querySelector(selector);

function setStatus(message, kind = "") {
  const status = $("#scanStatus");
  status.dataset.kind = kind;
  status.replaceChildren(document.createTextNode(message));
}

function showLoading() {
  const status = $("#scanStatus");
  status.dataset.kind = "";
  status.replaceChildren();
  const spinner = document.createElement("span");
  spinner.className = "spinner";
  spinner.setAttribute("aria-hidden", "true");
  status.append(spinner, document.createTextNode("Checking every available regional Daily Top 100. This may take a little while…"));
}

function safeImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function matchKind(match, trackedItem) {
  return trackedItem.kind === "artist" ? "artist" : "song";
}

function makeMatchCard(match) {
  const card = document.createElement("article");
  card.className = "match-card";
  const image = document.createElement("img");
  image.className = "artwork";
  image.alt = "";
  image.loading = "lazy";
  const artworkUrl = safeImageUrl(match.song?.artwork_url);
  if (artworkUrl) image.src = artworkUrl;
  const copy = document.createElement("div");
  copy.className = "match-copy";
  const title = document.createElement(match.song?.link ? "a" : "span");
  title.className = "song-title";
  title.textContent = match.song?.name || "Unknown song";
  if (match.song?.link && /^https:\/\//.test(match.song.link)) {
    title.href = match.song.link;
    title.target = "_blank";
    title.rel = "noreferrer";
  }
  const artist = document.createElement("span");
  artist.className = "song-artist";
  artist.textContent = match.song?.artist_name || "Unknown artist";
  const trackedNames = [...new Set((match.matched_items || []).map((item) => `${item.kind}: ${item.name}`))];
  const tracked = document.createElement("span");
  tracked.className = "tracked-as";
  tracked.textContent = `Matched your ${trackedNames.join(" · ")}`;
  copy.append(title, artist, tracked);
  const region = document.createElement("div");
  region.className = "region-badge";
  const rank = document.createElement("span");
  rank.className = "rank";
  rank.textContent = match.rank ? `#${match.rank}` : "Charted";
  const regionName = document.createElement("span");
  regionName.className = "region";
  regionName.textContent = match.country_code === "global" ? "GLOBAL" : `${match.country_code} · ${match.region}`;
  region.append(rank, regionName);
  card.append(image, copy, region);
  card.dataset.kinds = [...new Set((match.matched_items || []).map(matchKind))].join(" ");
  return card;
}

function renderMatches() {
  const list = $("#matchList");
  list.replaceChildren();
  const visible = chartMatches.filter((match) => activeFilter === "all" ||
    (match.matched_items || []).some((item) => matchKind(match, item) === activeFilter));
  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "status";
    empty.textContent = chartMatches.length
      ? "No matches in this filter. Try All matches."
      : "No tracked songs or artists appeared in the scanned regional charts.";
    list.append(empty);
    return;
  }
  visible.forEach((match) => list.append(makeMatchCard(match)));
}

async function runScan() {
  const button = $("#scanButton");
  button.disabled = true;
  $("#results").hidden = true;
  $("#authNote").hidden = true;
  showLoading();
  try {
    const { data, error } = await authClient.getSession();
    if (error || !data?.session?.token) {
      $("#authNote").hidden = false;
      setStatus("Sign in to scan your tracked music.");
      return;
    }
    const response = await fetch("/tracker/live-filter", {
      headers: { Accept: "application/json", Authorization: `Bearer ${data.session.token}` },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "The regional chart scan failed.");
    chartMatches = body.matches || [];
    activeFilter = "all";
    document.querySelectorAll(".filter-button").forEach((filterButton) => {
      filterButton.setAttribute("aria-pressed", String(filterButton.dataset.filter === activeFilter));
    });
    $("#summaryTitle").textContent = `${chartMatches.length} chart ${chartMatches.length === 1 ? "match" : "matches"}`;
    $("#summaryDetail").textContent = `${body.scanned_regions} of ${body.total_regions} regions scanned${body.unavailable_regions ? ` · ${body.unavailable_regions} unavailable` : ""}`;
    $("#scanTime").textContent = `Scanned ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(body.scanned_at))}`;
    $("#results").hidden = false;
    renderMatches();
    setStatus("Regional chart scan complete.");
  } catch (error) {
    setStatus(error.message || "The regional chart scan failed. Please try again.", "error");
  } finally {
    button.disabled = false;
  }
}

async function initialize() {
  try {
    const response = await fetch("/tracker/auth-config", { headers: { Accept: "application/json" } });
    const config = await response.json();
    if (!response.ok || !config.auth_url) throw new Error("Sign-in is not configured.");
    const { createAuthClient } = await import("https://esm.sh/@neon/auth@0.10.1?bundle");
    authClient = createAuthClient(config.auth_url);
    $("#scanButton").addEventListener("click", runScan);
    document.querySelectorAll(".filter-button").forEach((button) => {
      button.addEventListener("click", () => {
        activeFilter = button.dataset.filter;
        document.querySelectorAll(".filter-button").forEach((filterButton) => {
          filterButton.setAttribute("aria-pressed", String(filterButton === button));
        });
        renderMatches();
      });
    });
    const { data, error } = await authClient.getSession();
    if (!error && data?.session?.token) {
      $("#scanButton").disabled = false;
      setStatus("Ready to scan your tracked music.");
    } else {
      $("#scanButton").disabled = true;
      $("#authNote").hidden = false;
      setStatus("Sign in to scan your tracked music.");
    }
  } catch {
    $("#scanButton").disabled = true;
    setStatus("Sign-in could not be loaded. Return to the tracker and try again.", "error");
    $("#authNote").hidden = false;
  }
}

initialize();
